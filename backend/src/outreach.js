import { randomUUID } from 'node:crypto';
import { matchVenueContact } from './contacts.js';
import { draftVenueEnquiry } from '../agent.js';

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const eventLocks = new Map();

function withEventLock(eventId, action) {
  const previous = eventLocks.get(eventId) || Promise.resolve();
  const current = previous.catch(() => {}).then(action);
  eventLocks.set(eventId, current);
  return current.finally(() => {
    if (eventLocks.get(eventId) === current) eventLocks.delete(eventId);
  });
}

function eventSummary(event) {
  return [
    `${event.eventType} on ${event.date}, ${event.startTime}-${event.endTime}`,
    `${event.guestCount} guests`,
    `Budget: ${event.budget.amount} ${event.budget.currency}`,
  ].join(' | ');
}

function digitsOnly(phone) {
  return (phone || '').replace(/\D/g, '');
}

function internationalPhone(phone) {
  if (!/^\s*(?:\+|00)/.test(phone || '')) return null;
  const digits = digitsOnly(phone);
  return phone.trim().startsWith('00') ? digits.slice(2) : digits;
}

function telephoneUrl(phone) {
  const digits = digitsOnly(phone);
  if (!digits) return null;
  const number = phone.trim().startsWith('+')
    ? `+${digits}`
    : phone.trim().startsWith('00')
      ? `+${digits.slice(2)}`
      : digits;
  return `tel:${number}`;
}

export async function createVenueOutreach(event, venue, {
  writeDraft = draftVenueEnquiry,
  store,
} = {}) {
  if (venue.bookingUrl) {
    return {
      action: 'BOOK_ONLINE',
      bookingUrl: venue.bookingUrl,
      prefilledSummary: eventSummary(event),
      matchedContact: matchVenueContact(venue, event.userContacts),
    };
  }

  if (!venue.email && !venue.phone) {
    const error = new Error('No public booking URL, email, or phone is available for this venue.');
    error.status = 404;
    throw error;
  }

  const draft = await writeDraft(event, venue);
  const whatsappNumber = internationalPhone(venue.phone);
  const whatsappUrl = event.contactPreferences.allowWhatsApp && whatsappNumber
    ? `https://wa.me/${whatsappNumber}?text=${encodeURIComponent(draft.body)}`
    : null;
  const request = {
    id: randomUUID(),
    eventId: event.id,
    venueId: venue.venueId,
    status: 'drafted',
    createdAt: new Date().toISOString(),
    draft: { to: venue.email || null, subject: draft.subject, body: draft.body },
    whatsappUrl,
    telUrl: telephoneUrl(venue.phone),
    matchedContact: matchVenueContact(venue, event.userContacts),
  };
  await store.updateEvent(event.id, (current) => ({
    ...current,
    outreachRequests: [...(current.outreachRequests || []), request],
  }));
  return {
    action: 'DRAFT_ENQUIRY',
    outreachId: request.id,
    status: request.status,
    emailDraft: request.draft,
    whatsappUrl: request.whatsappUrl,
    telUrl: request.telUrl,
    matchedContact: request.matchedContact,
  };
}

async function sendWithBrevo(request, event, venue, {
  apiKey,
  senderEmail,
  fetchImpl = fetch,
}) {
  const response = await fetchImpl(BREVO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'api-key': apiKey, Accept: 'application/json' },
    body: JSON.stringify({
      sender: { email: senderEmail },
      to: [{ email: request.draft.to, name: venue.name }],
      subject: request.draft.subject,
      textContent: request.draft.body,
      headers: { 'X-Event-Id': event.id },
    }),
    signal: AbortSignal.timeout(15000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(`Brevo email failed (${response.status}): ${payload?.message || response.statusText}.`);
  return payload;
}

export async function approveAndSendOutreach(outreachId, {
  approved,
  store,
  apiKey = process.env.BREVO_API_KEY?.trim(),
  senderEmail = process.env.BREVO_SENDER_EMAIL?.trim(),
  fetchImpl = fetch,
} = {}) {
  if (approved !== true) {
    const error = new Error('Explicit approval is required before sending.');
    error.status = 400;
    throw error;
  }
  const matchingEvent = await findEventWithOutreach(store, outreachId);
  if (!matchingEvent) {
    const error = new Error('Outreach draft was not found.');
    error.status = 404;
    throw error;
  }
  const { event } = matchingEvent;

  return withEventLock(event.id, async () => {
    const latest = await findEventWithOutreach(store, outreachId);
    if (!latest) {
      const error = new Error('Outreach draft was not found.');
      error.status = 404;
      throw error;
    }
    if (!latest.event.contactPreferences.allowEmail) {
      const error = new Error('Email sending is disabled for this event. Enable allowEmail in contact preferences first.');
      error.status = 403;
      throw error;
    }
    if (latest.request.status === 'sent') {
      const error = new Error('This outreach email has already been sent.');
      error.status = 409;
      throw error;
    }
    if (!latest.request.draft.to) {
      const error = new Error('This venue has no verified email address.');
      error.status = 422;
      throw error;
    }

    await store.updateEvent(event.id, (current) => ({
      ...current,
      outreachRequests: current.outreachRequests.map((item) =>
        item.id === outreachId ? { ...item, status: 'approved', approvedAt: new Date().toISOString() } : item,
      ),
    }));

    if (!apiKey || !senderEmail) {
      const approvedRequest = (await findEventWithOutreach(store, outreachId)).request;
      return {
        status: 'approved',
        sent: false,
        message: 'Brevo is not configured; no email was sent. The approved draft is available to copy.',
        emailDraft: approvedRequest.draft,
      };
    }

    const existingLog = await store.getOutreachLog();
    const eventAttempts = existingLog.filter((entry) => entry.eventId === event.id).length;
    if (eventAttempts >= 3) {
      const error = new Error('The limit of 3 email attempts per event has been reached.');
      error.status = 429;
      throw error;
    }

    const currentRequest = (await findEventWithOutreach(store, outreachId)).request;
    let receipt;
    try {
      receipt = await sendWithBrevo(currentRequest, event, latest.venue, { apiKey, senderEmail, fetchImpl });
    } catch (sendError) {
      await store.updateEvent(event.id, (current) => ({
        ...current,
        outreachRequests: current.outreachRequests.map((item) =>
          item.id === outreachId ? { ...item, status: 'failed', failedAt: new Date().toISOString() } : item,
        ),
      }));
      await store.appendOutreachLog({
        eventId: event.id,
        outreachId,
        to: currentRequest.draft.to,
        subject: currentRequest.draft.subject,
        time: new Date().toISOString(),
        status: 'failed',
      });
      const error = new Error(`The email was not sent: ${sendError.message}`);
      error.status = 502;
      throw error;
    }
    await store.updateEvent(event.id, (current) => ({
      ...current,
      outreachRequests: current.outreachRequests.map((item) =>
        item.id === outreachId ? { ...item, status: 'sent', sentAt: new Date().toISOString() } : item,
      ),
    }));
    await store.appendOutreachLog({
      eventId: event.id,
      outreachId,
      to: currentRequest.draft.to,
      subject: currentRequest.draft.subject,
      time: new Date().toISOString(),
      status: 'sent',
      providerMessageId: receipt?.messageId || null,
    });
    return { status: 'sent', sent: true, message: 'Booking enquiry sent.', emailDraft: currentRequest.draft };
  });
}

async function findEventWithOutreach(store, outreachId) {
  const event = await store.findEventByOutreachId?.(outreachId);
  if (event) {
    const request = event.outreachRequests.find((item) => item.id === outreachId);
    const venue = (event.venueResults?.all || []).find((item) => item.venueId === request?.venueId);
    return request && venue ? { event, request, venue } : null;
  }
  return null;
}
