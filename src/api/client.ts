const DEFAULT_TIMEOUT_MS = 30_000;
const LONG_TIMEOUT_MS = 90_000;
const MAX_AUTO_RETRY_MS = 60_000;
const inFlightRequests = new Map<string, Promise<unknown>>();

export interface ApiError extends Error {
  status: number;
  details: Array<{ field?: string; message?: string }> | null;
  code?: string;
  source?: 'server' | 'gemini';
  retryAfterSeconds?: number;
}

export interface EventIntake {
  eventType: string;
  date: string;
  startTime: string;
  endTime: string;
  guestCount: number;
  hostName?: string;
  theme: string;
  vibe: string;
  menu: string[];
  budget: { amount: number; currency: string; breakdown?: Record<string, number> };
  location: { city?: string; address?: string; maxDistanceKm: number };
  contactPreferences: { allowEmail: boolean; allowWhatsApp: boolean };
  userContacts: [];
}

export interface Guest {
  id: string;
  name: string;
  email?: string;
  phone?: string;
  group?: string;
  dietary?: string;
  plusOnes?: number;
  rsvp?: { response?: string | null; plusOnes?: number; dietary?: string };
  invitationStatus?: string;
}

export interface VoiceResult {
  replyText: string;
  spokenText: string;
  actions: Array<{
    type: string;
    result?: Record<string, unknown>;
    action?: string;
    preview?: Record<string, unknown>;
  }>;
  needsConfirmation: boolean;
  confirmationCode?: string;
  expiresAt?: string;
}

export interface EventStatus {
  event: {
    eventId: string;
    eventType: string;
    date: string;
    startTime: string;
    endTime: string;
    guestCount: number;
    budget: EventIntake['budget'];
    location: EventIntake['location'];
  };
  stages: Record<'event' | 'venue' | 'guests' | 'invitation' | 'poster' | 'sent' | 'rsvps', 'pending' | 'running' | 'done' | 'failed'>;
  rsvpSummary: Record<string, unknown>;
  budgetSpent: number | null;
  demoMode: boolean;
}

export interface HealthResult {
  status: string;
  features?: Record<string, boolean>;
  geminiConfigured?: boolean;
  brevoConfigured?: boolean;
}

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

function stripSensitiveTokens(message: string): string {
  return message
    .replace(/([?&](?:key|token|apiKey|api_key)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[redacted]')
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, (token) =>
      /^[0-9a-f-]{36}$/i.test(token) ? token : '[redacted]',
    );
}

function createApiError(
  message: string,
  status = 0,
  details: ApiError['details'] = null,
  meta: { code?: string; source?: 'server' | 'gemini'; retryAfterSeconds?: number } = {},
): ApiError {
  const error = new Error(stripSensitiveTokens(message)) as ApiError;
  error.name = 'ApiError';
  error.status = status;
  error.details = details;
  if (meta.code) error.code = meta.code;
  if (meta.source) error.source = meta.source;
  if (meta.retryAfterSeconds != null) error.retryAfterSeconds = meta.retryAfterSeconds;
  return error;
}

function parseRetryAfterSeconds(response: Response, payload: unknown): number | undefined {
  const body = payload && typeof payload === 'object'
    ? payload as { retryAfterSeconds?: unknown }
    : {};
  if (typeof body.retryAfterSeconds === 'number' && Number.isFinite(body.retryAfterSeconds) && body.retryAfterSeconds > 0) {
    return Math.ceil(body.retryAfterSeconds);
  }
  const header = response.headers?.get?.('Retry-After');
  if (!header) return undefined;
  const numeric = Number(header);
  if (Number.isFinite(numeric) && numeric > 0) return Math.ceil(numeric);
  const targetMs = Date.parse(header);
  if (!Number.isNaN(targetMs)) {
    const deltaSeconds = Math.ceil((targetMs - Date.now()) / 1000);
    if (deltaSeconds > 0) return deltaSeconds;
  }
  return undefined;
}

function sanitizeRateLimitMessage(message: string, retryAfterSeconds?: number): string {
  const clean = message.trim();
  if (!clean || /too many requests/i.test(clean) || /^rate limit reached/i.test(clean)) {
    return retryAfterSeconds
      ? `Poppy is busy right now. Please try again in ${retryAfterSeconds}s.`
      : 'Poppy is busy right now. Please try again shortly.';
  }
  return clean;
}

function httpErrorMessage(
  status: number,
  payload: unknown,
  fallback: string,
  retryAfterSeconds?: number,
): string {
  const body = payload && typeof payload === 'object'
    ? payload as { error?: unknown; details?: unknown }
    : {};
  const details = Array.isArray(body.details)
    ? body.details
        .map((item) => {
          if (!item || typeof item !== 'object') return '';
          const value = item as { field?: unknown; message?: unknown };
          return `${String(value.field || 'request')}: ${String(value.message || '')}`;
        })
        .filter(Boolean)
        .join('; ')
    : '';
  let message = typeof body.error === 'string' ? body.error : fallback;
  if (status === 400 && details) message += ` (${details})`;
  if (status === 429) {
    message = sanitizeRateLimitMessage(message, retryAfterSeconds);
  }
  if (status >= 500 && typeof body.error !== 'string') {
    message = 'The server encountered an error. Please try again in a moment.';
  }
  return message;
}

function buildErrorFromResponse(response: Response, payload: unknown): ApiError {
  const body = payload && typeof payload === 'object'
    ? payload as { details?: unknown; code?: unknown; source?: unknown }
    : {};
  const retryAfterSeconds = parseRetryAfterSeconds(response, payload);
  const source = body.source === 'gemini' || body.source === 'server' ? body.source : undefined;
  const code = typeof body.code === 'string' ? body.code : response.status === 429 ? 'RATE_LIMIT' : undefined;
  return createApiError(
    httpErrorMessage(response.status, payload, response.statusText, retryAfterSeconds),
    response.status,
    Array.isArray(body.details) ? body.details as ApiError['details'] : null,
    { code, source, retryAfterSeconds },
  );
}

function waitForRetryDelay(seconds: number, signal?: AbortSignal): Promise<void> {
  const ms = Math.min(MAX_AUTO_RETRY_MS, Math.max(100, Math.round(seconds * 1000)));
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      globalThis.clearTimeout(timer);
      reject(signal?.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function withRateLimitRetry<T>(
  run: () => Promise<T>,
  options: {
    retryOn429?: boolean;
    signal?: AbortSignal;
    onRetry?: (retryAfterSeconds: number) => void;
  },
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const apiError = error as ApiError | undefined;
    if (!options.retryOn429 || apiError?.status !== 429) throw error;
    const waitSeconds = apiError.retryAfterSeconds && apiError.retryAfterSeconds > 0
      ? apiError.retryAfterSeconds
      : 2;
    options.onRetry?.(waitSeconds);
    await waitForRetryDelay(waitSeconds, options.signal);
    return run();
  }
}

async function fetchWithTimeout(
  path: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;
  const timer = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const abortFromCaller = () => controller.abort();
  externalSignal?.addEventListener('abort', abortFromCaller, { once: true });

  try {
    return await fetch(path, { ...init, signal: controller.signal });
  } catch (error) {
    if (externalSignal?.aborted) throw error;
    if (timedOut) {
      throw createApiError('The request timed out. Please try again.', 408);
    }
    throw createApiError(
      'Could not reach the server. Check that the backend is running on port 3001.',
    );
  } finally {
    globalThis.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', abortFromCaller);
  }
}

export async function requestJson<T = Record<string, unknown>>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: HeadersInit;
    timeoutMs?: number;
    signal?: AbortSignal;
    dedupeKey?: string | false;
    retryOn429?: boolean;
    onRetry?: (retryAfterSeconds: number) => void;
  } = {},
): Promise<T> {
  const {
    method = 'GET',
    body,
    headers = {},
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal,
    dedupeKey,
    retryOn429 = false,
    onRetry,
  } = options;
  const resolvedDedupeKey = dedupeKey === false
    ? null
    : dedupeKey ?? (method.toUpperCase() === 'GET' && !signal ? `GET:${path}` : null);
  if (resolvedDedupeKey && inFlightRequests.has(resolvedDedupeKey)) {
    return inFlightRequests.get(resolvedDedupeKey) as Promise<T>;
  }

  const execute = () => withRateLimitRetry(async () => {
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    const requestHeaders = new Headers(headers);
    if (body !== undefined && !isFormData && !requestHeaders.has('Content-Type')) {
      requestHeaders.set('Content-Type', 'application/json');
    }

    const response = await fetchWithTimeout(path, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
      signal,
    }, timeoutMs);
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      throw buildErrorFromResponse(response, payload);
    }
    return payload as T;
  }, { retryOn429, signal, onRetry });

  const promise = execute();
  if (!resolvedDedupeKey) return promise;

  inFlightRequests.set(resolvedDedupeKey, promise);
  return promise.finally(() => {
    if (inFlightRequests.get(resolvedDedupeKey) === promise) {
      inFlightRequests.delete(resolvedDedupeKey);
    }
  });
}

export async function requestSseOrJson<T = Record<string, unknown>>(
  path: string,
  options: {
    body?: unknown;
    timeoutMs?: number;
    signal?: AbortSignal;
    retryOn429?: boolean;
    onProgress?: (event: string, payload: Record<string, unknown>) => void;
  } = {},
): Promise<T> {
  return withRateLimitRetry(async () => {
    const response = await fetchWithTimeout(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify(options.body ?? {}),
      signal: options.signal,
    }, options.timeoutMs ?? LONG_TIMEOUT_MS);

    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);
      throw buildErrorFromResponse(response, payload);
    }

    if (!(response.headers.get('content-type') || '').includes('text/event-stream')) {
      return response.json() as Promise<T>;
    }
    if (!response.body) throw createApiError('The server did not return a readable stream.', 502);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result: T | null = null;
    const processBlock = (block: string) => {
      const lines = block.split(/\r?\n/);
      const eventName = lines.find((line) => line.startsWith('event:'))?.slice(6).trim();
      const data = lines.filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim()).join('\n');
      if (!eventName || !data) return;
      const payload = JSON.parse(data) as Record<string, unknown>;
      options.onProgress?.(eventName, payload);
      if (eventName === 'complete') result = payload.result as T;
      if (eventName === 'error') {
        throw createApiError(
          String(payload.error || 'The streaming request failed.'),
          typeof payload.status === 'number' ? payload.status : 502,
          null,
          {
            code: typeof payload.code === 'string' ? payload.code : undefined,
            source: payload.source === 'gemini' || payload.source === 'server' ? payload.source : undefined,
            retryAfterSeconds: typeof payload.retryAfterSeconds === 'number' ? payload.retryAfterSeconds : undefined,
          },
        );
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop() || '';
      for (const block of blocks) if (block.trim()) processBlock(block);
      if (done) break;
    }
    if (buffer.trim()) processBlock(buffer);
    if (result === null) {
      throw createApiError('The server closed the stream before completing the request.', 502);
    }
    return result;
  }, {
    retryOn429: options.retryOn429,
    signal: options.signal,
    onRetry: (retryAfterSeconds) => {
      options.onProgress?.('progress', {
        status: 'retrying',
        retryAfterSeconds,
        message: `Poppy is busy, retrying in ${retryAfterSeconds}s`,
      });
    },
  });
}

const storage = {
  eventId: 'poppy.eventId',
  eventData: 'poppy.eventData',
  sessionId: 'poppy.voiceSessionId',
  venuesPrefix: 'poppy.venues.',
};

export function readSessionValue(key: keyof typeof storage): string {
  try {
    return sessionStorage.getItem(storage[key]) || '';
  } catch {
    return '';
  }
}

export function writeSessionValue(key: keyof typeof storage, value: string): void {
  try {
    if (value) sessionStorage.setItem(storage[key], value);
    else sessionStorage.removeItem(storage[key]);
  } catch {
    // Storage can be unavailable in private browsing modes.
  }
}

export function readEventData(): EventIntake | null {
  try {
    const raw = sessionStorage.getItem(storage.eventData);
    return raw ? JSON.parse(raw) as EventIntake : null;
  } catch {
    return null;
  }
}

export function writeEventData(value: EventIntake | null): void {
  try {
    if (value) sessionStorage.setItem(storage.eventData, JSON.stringify(value));
    else sessionStorage.removeItem(storage.eventData);
  } catch {
    // Storage can be unavailable in private browsing modes.
  }
}

export function getHealth() {
  return requestJson<HealthResult>('/api/health');
}

export function sendChatMessage(
  message: string,
  history: ChatTurn[],
  signal?: AbortSignal,
  onRetry?: (retryAfterSeconds: number) => void,
) {
  return requestJson<{ reply: string }>('/api/chat', {
    method: 'POST',
    body: { message, history },
    timeoutMs: LONG_TIMEOUT_MS,
    signal,
    retryOn429: true,
    onRetry,
  });
}

export function createEvent(payload: EventIntake) {
  return requestJson<{ eventId: string }>('/api/events', { method: 'POST', body: payload });
}

export function searchVenues(eventId: string, onProgress?: (payload: Record<string, unknown>) => void) {
  return requestSseOrJson<Record<string, unknown>>(
    `/api/events/${encodeURIComponent(eventId)}/venues`,
    {
      retryOn429: true,
      onProgress: (name, payload) => {
        if (name === 'progress') onProgress?.(payload);
      },
    },
  );
}

export function storeVenueResults(eventId: string, result: Record<string, unknown>) {
  try {
    sessionStorage.setItem(`${storage.venuesPrefix}${eventId}`, JSON.stringify(result));
  } catch {
    // Storage can be unavailable in private browsing modes.
  }
}

export function getVenues(eventId: string): Record<string, unknown> | null {
  try {
    const raw = sessionStorage.getItem(`${storage.venuesPrefix}${eventId}`);
    return raw ? JSON.parse(raw) as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function selectVenue(eventId: string, venueId: string) {
  return requestJson<{ selectedVenueId: string; venue: Record<string, unknown> }>(
    `/api/events/${encodeURIComponent(eventId)}/venues/${encodeURIComponent(venueId)}/select`,
    { method: 'POST', body: {} },
  );
}

export function createOutreach(eventId: string, venueId: string) {
  return requestSseOrJson<Record<string, unknown>>(
    `/api/events/${encodeURIComponent(eventId)}/venues/${encodeURIComponent(venueId)}/outreach`,
  );
}

export function approveOutreach(outreachId: string) {
  return requestJson<Record<string, unknown>>(`/api/outreach/${encodeURIComponent(outreachId)}/approve`, {
    method: 'POST',
    body: { approved: true },
  });
}

export function listGuests(eventId: string) {
  return requestJson<{ guests: Guest[] }>(`/api/events/${encodeURIComponent(eventId)}/guests`);
}

export function addGuests(eventId: string, guests: Array<Record<string, unknown>>) {
  return requestJson<{ added: Guest[]; duplicates: Array<{ name: string; reason: string }> }>(
    `/api/events/${encodeURIComponent(eventId)}/guests`,
    { method: 'POST', body: guests },
  );
}

export function importGuests(eventId: string, file: File) {
  const formData = new FormData();
  formData.append('file', file);
  return requestJson<{ added: Guest[]; duplicates: Array<{ name: string; reason: string }> }>(
    `/api/events/${encodeURIComponent(eventId)}/guests`,
    { method: 'POST', body: formData },
  );
}

export function updateGuest(eventId: string, guestId: string, patch: Record<string, unknown>) {
  return requestJson<{ guest: Guest }>(
    `/api/events/${encodeURIComponent(eventId)}/guests/${encodeURIComponent(guestId)}`,
    { method: 'PATCH', body: patch },
  );
}

export function deleteGuest(eventId: string, guestId: string) {
  return requestJson<{ deleted: boolean }>(
    `/api/events/${encodeURIComponent(eventId)}/guests/${encodeURIComponent(guestId)}`,
    { method: 'DELETE' },
  );
}

export function createInvitation(eventId: string, body: Record<string, string>) {
  return requestJson<Record<string, unknown>>(`/api/events/${encodeURIComponent(eventId)}/invitation`, {
    method: 'POST',
    body,
    timeoutMs: LONG_TIMEOUT_MS,
  });
}

export function regenerateInvitation(eventId: string, feedback: string) {
  return requestJson<Record<string, unknown>>(
    `/api/events/${encodeURIComponent(eventId)}/invitation/regenerate`,
    { method: 'POST', body: { feedback }, timeoutMs: LONG_TIMEOUT_MS },
  );
}

export function approveInvitation(eventId: string, designId: string) {
  return requestJson<Record<string, unknown>>(
    `/api/events/${encodeURIComponent(eventId)}/invitations/approve`,
    { method: 'POST', body: { designId, approved: true } },
  );
}

export function previewInvitation(eventId: string) {
  return requestJson<Record<string, unknown>>(
    `/api/events/${encodeURIComponent(eventId)}/invitations/preview`,
  );
}

export function sendInvitations(eventId: string, body: Record<string, unknown>) {
  return requestJson<Record<string, unknown>>(
    `/api/events/${encodeURIComponent(eventId)}/invitations/send`,
    { method: 'POST', body, timeoutMs: LONG_TIMEOUT_MS },
  );
}

export function getRsvpSummary(eventId: string) {
  return requestJson<Record<string, unknown>>(`/api/events/${encodeURIComponent(eventId)}/rsvps`);
}

export function getEventStatus(eventId: string) {
  return requestJson<EventStatus>(`/api/events/${encodeURIComponent(eventId)}/status`);
}

export function createVoiceSession(eventId: string) {
  return requestJson<{ sessionId: string }>('/api/voice/session', {
    method: 'POST',
    body: eventId ? { eventId } : {},
    dedupeKey: `POST:/api/voice/session:${eventId || ''}`,
  });
}

export function voiceCommand(body: {
  sessionId: string;
  transcript: string;
  eventId?: string;
  confirmationCode?: string;
  clientMessageId?: string;
}, onProgress?: (payload: Record<string, unknown>) => void) {
  return requestSseOrJson<VoiceResult>('/api/voice/command', {
    body,
    timeoutMs: LONG_TIMEOUT_MS,
    retryOn429: true,
    onProgress: (name, payload) => {
      if (name === 'progress') onProgress?.(payload);
    },
  });
}
