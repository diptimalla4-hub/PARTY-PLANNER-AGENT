const DEFAULT_TIMEOUT_MS = 30000;
const LONG_TIMEOUT_MS = 90000;

const STORAGE_KEYS = {
  eventId: 'gatherwell.eventId',
  eventData: 'gatherwell.eventData',
  sessionId: 'gatherwell.voiceSessionId',
  venuesPrefix: 'gatherwell.venues.',
  selectedVenuePrefix: 'gatherwell.selectedVenue.',
};

export function stripSensitiveTokens(message) {
  return String(message || '')
    .replace(/([?&](?:key|token|apiKey|api_key)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[redacted]')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, (token) => (/^[0-9a-f-]{36}$/i.test(token) ? token : '[redacted]'));
}

function readableHttpError(status, payload, fallbackMessage) {
  const details = Array.isArray(payload?.details)
    ? payload.details.map((item) => `${item.field}: ${item.message}`).join('; ')
    : '';
  let base = payload?.error || fallbackMessage || `Request failed (${status}).`;
  if (status === 400 && details) {
    base = `${base} (${details})`;
  } else if (status === 429 && !/limit|rate|quota/i.test(base)) {
    base = `Rate limit reached: ${base}`;
  } else if (status >= 500 && !payload?.error) {
    base = 'The server encountered an error. Please try again in a moment.';
  }
  return stripSensitiveTokens(base);
}

export class ApiError extends Error {
  constructor(message, { status = 0, details = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

function timeoutSignal(timeoutMs, externalSignal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  if (!externalSignal) return timeout;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([timeout, externalSignal]);
  return timeout;
}

export async function requestJson(path, {
  method = 'GET',
  body,
  headers = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  signal,
} = {}) {
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  const requestHeaders = { ...headers };
  if (body !== undefined && !isFormData && !requestHeaders['Content-Type']) {
    requestHeaders['Content-Type'] = 'application/json';
  }

  let response;
  try {
    response = await fetch(path, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
      signal: timeoutSignal(timeoutMs, signal),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') {
      throw new ApiError('The request timed out. Please try again.', { status: 408 });
    }
    if (error?.name === 'AbortError') {
      throw error;
    }
    throw new ApiError('Could not reach the server. Check that the backend is running on port 3001.');
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(readableHttpError(response.status, payload, response.statusText), {
      status: response.status,
      details: Array.isArray(payload?.details) ? payload.details : null,
    });
  }
  return payload;
}

export async function requestSseOrJson(path, {
  method = 'POST',
  body,
  headers = {},
  timeoutMs = LONG_TIMEOUT_MS,
  signal,
  onEvent = () => {},
} = {}) {
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeoutSignal(timeoutMs, signal),
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') {
      throw new ApiError('The request timed out while waiting for progress updates.', { status: 408 });
    }
    if (error?.name === 'AbortError') throw error;
    throw new ApiError('Could not reach the server. Check that the backend is running on port 3001.');
  }

  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new ApiError(readableHttpError(response.status, payload, response.statusText), {
      status: response.status,
      details: Array.isArray(payload?.details) ? payload.details : null,
    });
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    return response.json();
  }
  if (!response.body) {
    throw new ApiError('The server did not return a readable stream.', { status: 502 });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult = null;

  const processBlock = (block) => {
    const lines = block.split(/\r?\n/);
    const eventName = lines.find((line) => line.startsWith('event:'))?.slice(6).trim();
    const dataText = lines
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n');
    if (!eventName || !dataText) return;
    const payload = JSON.parse(dataText);
    onEvent(eventName, payload);
    if (eventName === 'complete') finalResult = payload.result;
    if (eventName === 'error') {
      throw new ApiError(stripSensitiveTokens(payload.error || 'The streaming request failed.'), { status: 502 });
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() || '';
    for (const block of blocks) {
      if (block.trim()) processBlock(block);
    }
    if (done) break;
  }
  if (buffer.trim()) processBlock(buffer);
  if (finalResult === null) {
    throw new ApiError('The server closed the stream before completing the request.', { status: 502 });
  }
  return finalResult;
}

export function getStoredEventId() {
  try {
    return sessionStorage.getItem(STORAGE_KEYS.eventId) || '';
  } catch {
    return '';
  }
}

export function setStoredEventId(eventId) {
  try {
    if (eventId) sessionStorage.setItem(STORAGE_KEYS.eventId, eventId);
    else sessionStorage.removeItem(STORAGE_KEYS.eventId);
  } catch {
    // Ignore storage quota/privacy mode failures.
  }
}

export function getStoredEventData() {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEYS.eventData);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

export function setStoredEventData(eventData) {
  try {
    if (eventData) sessionStorage.setItem(STORAGE_KEYS.eventData, JSON.stringify(eventData));
    else sessionStorage.removeItem(STORAGE_KEYS.eventData);
  } catch {
    // Ignore storage quota/privacy mode failures.
  }
}

export function getStoredSessionId() {
  try {
    return sessionStorage.getItem(STORAGE_KEYS.sessionId) || '';
  } catch {
    return '';
  }
}

export function setStoredSessionId(sessionId) {
  try {
    if (sessionId) sessionStorage.setItem(STORAGE_KEYS.sessionId, sessionId);
    else sessionStorage.removeItem(STORAGE_KEYS.sessionId);
  } catch {
    // Ignore storage quota/privacy mode failures.
  }
}

export function getStoredSelectedVenueId(eventId) {
  if (!eventId) return '';
  try {
    return sessionStorage.getItem(`${STORAGE_KEYS.selectedVenuePrefix}${eventId}`) || '';
  } catch {
    return '';
  }
}

export function setStoredSelectedVenueId(eventId, venueId) {
  if (!eventId) return;
  try {
    if (venueId) sessionStorage.setItem(`${STORAGE_KEYS.selectedVenuePrefix}${eventId}`, venueId);
    else sessionStorage.removeItem(`${STORAGE_KEYS.selectedVenuePrefix}${eventId}`);
  } catch {
    // Ignore storage failures.
  }
}

export function getHealth() {
  return requestJson('/api/health');
}

export function createEvent(payload) {
  return requestJson('/api/events', { method: 'POST', body: payload });
}

export async function searchVenues(eventId, onProgress = () => {}) {
  const result = await requestSseOrJson(`/api/events/${encodeURIComponent(eventId)}/venues`, {
    method: 'POST',
    timeoutMs: LONG_TIMEOUT_MS,
    onEvent: (eventName, payload) => {
      if (eventName === 'progress') onProgress(payload);
    },
  });
  try {
    sessionStorage.setItem(`${STORAGE_KEYS.venuesPrefix}${eventId}`, JSON.stringify(result));
  } catch {
    // Ignore storage failures.
  }
  return result;
}

// Backend does not provide GET /api/events/:id/venues; return session-cached results for the current event.
export async function getVenues(eventId) {
  if (!eventId) return null;
  try {
    const raw = sessionStorage.getItem(`${STORAGE_KEYS.venuesPrefix}${eventId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function selectVenue(eventId, venueId) {
  return requestJson(
    `/api/events/${encodeURIComponent(eventId)}/venues/${encodeURIComponent(venueId)}/select`,
    { method: 'POST', body: {} },
  );
}

export function createOutreach(eventId, venueId, onProgress = () => {}) {
  return requestSseOrJson(
    `/api/events/${encodeURIComponent(eventId)}/venues/${encodeURIComponent(venueId)}/outreach`,
    {
      method: 'POST',
      timeoutMs: LONG_TIMEOUT_MS,
      onEvent: (eventName, payload) => {
        if (eventName === 'progress') onProgress(payload);
      },
    },
  );
}

export function approveOutreach(outreachId) {
  return requestJson(`/api/outreach/${encodeURIComponent(outreachId)}/approve`, {
    method: 'POST',
    body: { approved: true },
  });
}

export function listGuests(eventId) {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/guests`);
}

export function addGuests(eventId, guests) {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/guests`, {
    method: 'POST',
    body: guests,
  });
}

export function importGuests(eventId, file) {
  const formData = new FormData();
  formData.append('file', file);
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/guests`, {
    method: 'POST',
    body: formData,
  });
}

export function updateGuest(eventId, guestId, patch) {
  return requestJson(
    `/api/events/${encodeURIComponent(eventId)}/guests/${encodeURIComponent(guestId)}`,
    { method: 'PATCH', body: patch },
  );
}

export function deleteGuest(eventId, guestId) {
  return requestJson(
    `/api/events/${encodeURIComponent(eventId)}/guests/${encodeURIComponent(guestId)}`,
    { method: 'DELETE' },
  );
}

export function createInvitation(eventId, payload = {}) {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/invitation`, {
    method: 'POST',
    body: payload,
    timeoutMs: LONG_TIMEOUT_MS,
  });
}

export function regenerateInvitation(eventId, feedback) {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/invitation/regenerate`, {
    method: 'POST',
    body: { feedback },
    timeoutMs: LONG_TIMEOUT_MS,
  });
}

export function approveInvitation(eventId, designId) {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/invitations/approve`, {
    method: 'POST',
    body: { designId, approved: true },
  });
}

export function previewInvitation(eventId) {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/invitations/preview`);
}

export function sendInvitations(eventId, payload) {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/invitations/send`, {
    method: 'POST',
    body: payload,
    timeoutMs: LONG_TIMEOUT_MS,
  });
}

export function getRsvpSummary(eventId) {
  return requestJson(`/api/events/${encodeURIComponent(eventId)}/rsvps`);
}

export function voiceSession(eventId) {
  return requestJson('/api/voice/session', {
    method: 'POST',
    body: eventId ? { eventId } : {},
  });
}

export function voiceCommand(payload, onProgress = () => {}) {
  return requestSseOrJson('/api/voice/command', {
    method: 'POST',
    body: payload,
    timeoutMs: LONG_TIMEOUT_MS,
    onEvent: (eventName, data) => {
      if (eventName === 'progress') onProgress(data);
    },
  });
}

export function planPartyRequest(payload, onEvent = () => {}) {
  return requestSseOrJson('/api/plan-party', {
    method: 'POST',
    body: payload,
    timeoutMs: LONG_TIMEOUT_MS,
    onEvent,
  });
}
