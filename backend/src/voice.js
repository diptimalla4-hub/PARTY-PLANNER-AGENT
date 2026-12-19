import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { requestAgentFunctionCall } from '../agent.js';
import { eventIntakeSchema } from './intake.js';
import { addGuests, deleteGuest, guestInputSchema, listGuests } from './guests.js';
import {
  approveInvitation,
  createInvitation,
  previewInvitation,
  sendInvitations,
} from './invitations.js';
import { getEventRsvpSummary } from './rsvp.js';
import { createVenueOutreach, approveAndSendOutreach } from './outreach.js';
import { geocodeLocation } from './geocode.js';
import { discoverVenues } from './venueSearch.js';
import { eventStore } from './store.js';
import { createPoster, createProceduralArtwork } from './posters.js';

const SESSION_TTL_MS = 60 * 60 * 1000;
const MAX_HISTORY = 10;
const CLIENT_MESSAGE_TTL_MS = 30 * 1000;
const MAX_SPOKEN_WORDS = 25;
const REQUIRED_SLOT_FIELDS = ['eventType', 'date', 'guestCount', 'budgetAmount', 'city'];

const CANNED_VARIANTS = {
  greeting: [
    'Hi! Share the event type, future date, guest count, budget, and city when you are ready.',
    'Hello! Tell me the occasion, date, headcount, budget, and city to start planning.',
    'Welcome back! Let me know your event details—occasion, date, guests, budget, and city—to get moving.',
  ],
  busy: [
    'Poppy is catching up on requests. Try again in a few seconds.',
    'Things are busy right now—please resend in a moment.',
    'Hold on a second while Poppy clears the queue, then try again.',
  ],
  error: [
    'That request hit a snag. Want to rephrase or try the next step?',
    'Something went wrong processing that. Check the details and try once more.',
    'Poppy could not complete that step just now. Try a shorter prompt or another action.',
  ],
  idle: [
    'What part of the event should we tackle next—venues, guests, invites, or a poster?',
    'Ready for your next step: share missing event details or pick an action like venues or invites.',
    'Tell me what to update next, or tap one of the quick suggestions below.',
  ],
};

export function pickCannedReply(kind, tracker = {}) {
  const choices = CANNED_VARIANTS[kind] || CANNED_VARIANTS.idle;
  const lastIdx = typeof tracker[kind] === 'number' ? tracker[kind] : -1;
  const nextIdx = (lastIdx + 1) % choices.length;
  tracker[kind] = nextIdx;
  return choices[nextIdx];
}

export function tokenOverlapRatio(firstText, secondText) {
  const tokenize = (text) => new Set(
    String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter(Boolean),
  );
  const firstTokens = tokenize(firstText);
  const secondTokens = tokenize(secondText);
  if (!firstTokens.size || !secondTokens.size) return 0;
  let shared = 0;
  for (const token of firstTokens) {
    if (secondTokens.has(token)) shared += 1;
  }
  return shared / Math.max(firstTokens.size, secondTokens.size);
}

const eventArgumentsSchema = z.object({
  eventId: z.string().uuid().optional(),
  eventType: z.string().trim().min(2).max(100).optional(),
  date: z.string().optional(),
  startTime: z.string().default('18:00'),
  endTime: z.string().default('21:00'),
  guestCount: z.number().int().min(1).max(10000).optional(),
  theme: z.string().max(200).default(''),
  vibe: z.string().max(200).default(''),
  menu: z.array(z.string().trim().min(1).max(200)).max(50).default([]),
  budgetAmount: z.number().positive().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  city: z.string().trim().max(150).optional(),
  address: z.string().trim().max(300).optional(),
  maxDistanceKm: z.number().positive().max(500).default(15),
  hostName: z.string().trim().min(1).max(120).optional(),
}).strict();

const budgetArgumentsSchema = z.object({
  eventId: z.string().uuid().optional(),
  budgetAmount: z.number().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
}).strict();

const eventIdArgumentsSchema = z.object({ eventId: z.string().uuid().optional() }).strict();
const posterArgumentsSchema = z.object({
  eventId: z.string().uuid().optional(),
  style: z.enum(['portrait', 'square']).optional(),
  layout: z.enum(['hero', 'split', 'glass-card', 'minimal-frame', 'story']).optional(),
  imageSource: z.enum(['ai', 'stock', 'gradient']).optional(),
  feedback: z.string().trim().min(1).max(500).optional(),
}).strict();
const venueArgumentsSchema = z.object({
  eventId: z.string().uuid().optional(),
  venueId: z.string().uuid(),
}).strict();
const guestActionArgumentsSchema = z.object({ eventId: z.string().uuid().optional() }).strict();
const deleteGuestArgumentsSchema = z.object({
  eventId: z.string().uuid().optional(),
  guestId: z.string().uuid(),
}).strict();
const approvalArgumentsSchema = z.object({
  outreachId: z.string().uuid(),
}).strict();

const objectSchema = (properties, required = []) => ({
  type: 'OBJECT',
  properties,
  required,
});
const idProperty = { type: 'STRING', description: 'Optional current event id.' };
const functionDeclarations = [
  {
    name: 'create_or_update_event',
    description: 'Create or update an event. Required facts are event type, future date, guest count, budget amount, and city. Return known facts only; the server asks for all missing required facts together.',
    parameters: objectSchema({
      eventId: idProperty,
      eventType: { type: 'STRING' },
      date: { type: 'STRING', description: 'YYYY-MM-DD' },
      startTime: { type: 'STRING', description: '24-hour HH:mm' },
      endTime: { type: 'STRING', description: '24-hour HH:mm' },
      guestCount: { type: 'INTEGER' },
      theme: { type: 'STRING' },
      vibe: { type: 'STRING' },
      menu: { type: 'ARRAY', items: { type: 'STRING' } },
      budgetAmount: { type: 'NUMBER' },
      currency: { type: 'STRING' },
      city: { type: 'STRING' },
      address: { type: 'STRING' },
      maxDistanceKm: { type: 'NUMBER' },
      hostName: { type: 'STRING' },
    }, []),
  },
  {
    name: 'set_budget',
    description: 'Set an event budget.',
    parameters: objectSchema({
      eventId: idProperty,
      budgetAmount: { type: 'NUMBER' },
      currency: { type: 'STRING' },
    }, ['budgetAmount']),
  },
  {
    name: 'search_venues',
    description: 'Search for and rank venues for the event.',
    parameters: objectSchema({ eventId: idProperty }, []),
  },
  {
    name: 'pick_venue',
    description: 'Select a venue returned by venue search.',
    parameters: objectSchema({
      eventId: idProperty,
      venueId: { type: 'STRING' },
    }, ['venueId']),
  },
  {
    name: 'draft_outreach',
    description: 'Draft a venue enquiry without sending it.',
    parameters: objectSchema({
      eventId: idProperty,
      venueId: { type: 'STRING' },
    }, ['venueId']),
  },
  {
    name: 'add_guest',
    description: 'Add a guest only when private guestDetails were supplied separately from the transcript.',
    parameters: objectSchema({ eventId: idProperty }, []),
  },
  {
    name: 'list_guests',
    description: 'Return the event guest list without exposing email or phone fields to Gemini.',
    parameters: objectSchema({ eventId: idProperty }, []),
  },
  {
    name: 'design_invitation',
    description: 'Generate an invitation design preview for the selected venue.',
    parameters: objectSchema({
      eventId: idProperty,
      venueId: { type: 'STRING' },
      hostName: { type: 'STRING' },
    }, []),
  },
  {
    name: 'design_poster',
    description: 'Create or regenerate three image-rich event poster options from a saved event. Use feedback such as "make the poster more modern" or "more elegant" when the user requests a style change. Never send invitations.',
    parameters: objectSchema({
      eventId: idProperty,
      style: { type: 'STRING', enum: ['portrait', 'square'] },
      layout: { type: 'STRING', enum: ['hero', 'split', 'glass-card', 'minimal-frame', 'story'] },
      imageSource: { type: 'STRING', enum: ['ai', 'stock', 'gradient'] },
      feedback: { type: 'STRING' },
    }, []),
  },
  {
    name: 'approve_invitation',
    description: 'Explicitly approve the current invitation design.',
    parameters: objectSchema({ eventId: idProperty }, []),
  },
  {
    name: 'preview_invitation',
    description: 'Return the current invitation preview and an expiring confirmation code if approved.',
    parameters: objectSchema({ eventId: idProperty }, []),
  },
  {
    name: 'send_invitations',
    description: 'Request a guarded invitation send. The server requires a preview confirmation code on a second command.',
    parameters: objectSchema({ eventId: idProperty }, []),
  },
  {
    name: 'approve_outreach',
    description: 'Request guarded approval of a saved venue enquiry email.',
    parameters: objectSchema({ outreachId: { type: 'STRING' } }, ['outreachId']),
  },
  {
    name: 'delete_guest',
    description: 'Request guarded deletion of one event guest.',
    parameters: objectSchema({
      eventId: idProperty,
      guestId: { type: 'STRING' },
    }, ['guestId']),
  },
  {
    name: 'get_rsvp_summary',
    description: 'Get RSVP counts, headcount, dietary totals, and budget/capacity alerts.',
    parameters: objectSchema({ eventId: idProperty }, []),
  },
];

const voiceCommandSchema = z.object({
  sessionId: z.string().uuid(),
  transcript: z.string().trim().min(1).max(2000),
  eventId: z.string().uuid().optional(),
  confirmationCode: z.string().min(12).max(128).optional(),
  clientMessageId: z.string().trim().min(1).max(120).optional(),
  guestDetails: guestInputSchema.optional(),
}).strict();

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function replaceLiteral(source, value, replacement) {
  if (!value || value.length < 2) return source;
  return source.replace(new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), replacement);
}

export function redactVoiceTranscript(transcript, guestDetails) {
  let safe = transcript;
  if (guestDetails) {
    for (const field of ['name', 'email', 'phone']) {
      safe = replaceLiteral(safe, guestDetails[field], `[${field} redacted]`);
    }
  }
  return safe
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email redacted]')
    .replace(/(\b(?:phone|mobile|telephone|call)\b\s*(?:is|:)?\s*)(?:\+?\d[\d\s().-]{7,}\d)/gi, '$1[phone redacted]')
    .replace(/\b(?!\d{4}-\d{2}-\d{2}\b)\+?\d[\d\s().-]{5,}\d\b/g, '[phone redacted]')
    .replace(/(\badd(?:\s+a)?\s+guest)\s+([^,;.!?]+?)(?=\s+(?:with|email|e-mail|phone|mobile|in|to)\b|[,;.!?]|$)/i, '$1 [private guest details redacted]');
}

function sanitizeSpokenText(value) {
  const safe = String(value || '')
    .replace(/https?:\/\/\S+/gi, 'link')
    .replace(/[<>{}\[\]#*_`]/g, ' ')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, 'email address')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, 'phone number')
    .replace(/\s+/g, ' ')
    .trim();
  return safe.split(' ').slice(0, MAX_SPOKEN_WORDS).join(' ');
}

function safeEventContext(event) {
  if (!event) return null;
  const venue = (event.venueResults?.all || []).find((item) => item.venueId === event.selectedVenueId);
  return {
    eventId: event.id,
    eventType: event.eventType,
    date: event.date,
    startTime: event.startTime,
    endTime: event.endTime,
    guestCount: event.guestCount,
    theme: event.theme,
    vibe: event.vibe,
    menu: event.menu,
    budget: event.budget,
    location: event.location,
    selectedVenue: venue ? { venueId: venue.venueId, name: venue.name, address: venue.address } : null,
    venues: (event.venueResults?.all || []).map((item) => ({
      venueId: item.venueId,
      name: item.name,
      address: item.address,
      budgetStatus: item.budgetStatus,
    })),
    guestCountInList: event.guests?.length || 0,
    invitationDesignApproved: Boolean(event.invitationDesign?.approved),
  };
}

function questionForMissing(fields) {
  const labels = {
    eventType: 'event type',
    date: 'a future date',
    guestCount: 'guest count',
    budgetAmount: 'total budget and currency',
    city: 'city',
  };
  const missing = fields.map((field) => labels[field]).filter(Boolean);
  const joined = missing.length > 1
    ? `${missing.slice(0, -1).join(', ')}, and ${missing[missing.length - 1]}`
    : missing[0] || 'the missing event details';
  return `Could you share ${joined}?`;
}

function todayIso(nowMs = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(nowMs));
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function isFutureDate(dateValue, nowMs = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateValue || '')) return false;
  const parsed = new Date(`${dateValue}T00:00:00.000Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== dateValue) return false;
  return dateValue >= todayIso(nowMs);
}

function extractSlotsFromText(transcript, nowMs = Date.now(), existingSlots = {}) {
  const extracted = demoEventArguments(transcript, new Date(nowMs));
  if (!extracted.budgetAmount) {
    const bareBudget = /\b(\d{3,7})\b/.exec(transcript);
    if (bareBudget) {
      const value = Number(bareBudget[1]);
      if (value >= 500 || (existingSlots.guestCount && value > 0)) {
        extracted.budgetAmount = value;
        extracted.currency = extracted.currency || (/\bUSD\b|\$/i.test(transcript) ? 'USD' : 'INR');
      }
    }
  }
  if (!extracted.guestCount) {
    const peopleMatch = /\b(\d{1,4})\s*(?:pax|ppl)\b/i.exec(transcript);
    if (peopleMatch) extracted.guestCount = Number(peopleMatch[1]);
    else if (!existingSlots.guestCount && !extracted.budgetAmount) {
      const soloSmall = /^\s*(\d{1,3})\s*$/.exec(transcript);
      if (soloSmall && Number(soloSmall[1]) > 0) extracted.guestCount = Number(soloSmall[1]);
    }
  }
  if (/\b(?:non[- ]?veg|non vegetarian)\b/i.test(transcript)) extracted.menu = ['Non-vegetarian'];
  else if (/\b(?:veg|vegetarian|vegan)\b/i.test(transcript)) extracted.menu = ['Vegetarian'];
  if (/\b(outdoor|indoor|rooftop|garden|casual|formal|cozy|modern|beach)\b/i.test(transcript)) {
    const match = /\b(outdoor|indoor|rooftop|garden|casual|formal|cozy|modern|beach)\b/i.exec(transcript);
    if (match) extracted.theme = match[1].toLowerCase();
  }
  return extracted;
}

function mergeDefinedSlots(...sources) {
  const merged = {};
  for (const source of sources) {
    if (!source || typeof source !== 'object') continue;
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined || value === null || value === '') continue;
      if (Array.isArray(value) && value.length === 0) continue;
      merged[key] = value;
    }
  }
  return merged;
}

function eventToSlots(event) {
  if (!event) return {};
  return mergeDefinedSlots({
    eventId: event.id,
    eventType: event.eventType,
    date: event.date,
    startTime: event.startTime,
    endTime: event.endTime,
    guestCount: event.guestCount,
    hostName: event.hostName,
    theme: event.theme,
    vibe: event.vibe,
    menu: event.menu,
    budgetAmount: event.budget?.amount,
    currency: event.budget?.currency,
    city: event.location?.city,
    address: event.location?.address,
    maxDistanceKm: event.location?.maxDistanceKm,
  });
}

function missingFieldsForSlots(args, nowMs = Date.now()) {
  return [
    !args.eventType && 'eventType',
    (!args.date || !isFutureDate(args.date, nowMs)) && 'date',
    !args.guestCount && 'guestCount',
    !args.budgetAmount && 'budgetAmount',
    !args.city && 'city',
  ].filter(Boolean);
}

function missingEventQuestion(args, nowMs = Date.now(), session = null) {
  const missing = missingFieldsForSlots(args, nowMs);
  if (!missing.length) return null;
  if (session) {
    const recentAsked = new Set(
      (session.askedFields || [])
        .filter((entry) => session.turnCount - entry.turn <= 2)
        .map((entry) => entry.field),
    );
    if (missing.length < REQUIRED_SLOT_FIELDS.length && missing.includes('eventType') && recentAsked.has('eventType')) {
      args.eventType = 'Party';
      if (!session.assumptions.includes('Party (default occasion)')) {
        session.assumptions.push('Party (default occasion)');
      }
      const remaining = missing.filter((field) => field !== 'eventType');
      if (!remaining.length) return null;
      return { question: questionForMissing(remaining), asked: remaining };
    }
    const unasked = missing.filter((field) => !recentAsked.has(field));
    if (unasked.length > 0 && unasked.length < missing.length) {
      return { question: questionForMissing(unasked), asked: unasked };
    }
  }
  return { question: questionForMissing(missing), asked: missing };
}

function recordAskedFields(session, fields) {
  for (const field of fields) {
    const existing = session.askedFields.find((entry) => entry.field === field);
    if (existing) {
      existing.turn = session.turnCount;
      existing.count = (existing.count || 1) + 1;
    } else {
      session.askedFields.push({ field, turn: session.turnCount, count: 1 });
    }
  }
}

function computeNextStepFromState(event, session) {
  if (!event) {
    const missing = missingFieldsForSlots(session.slots || {}, Date.now());
    if (missing.length) return `${questionForMissing(missing)} Add them together to save your event.`;
    return 'Say "find venues" or "save my event" to search matching venues now.';
  }
  if (!event.venueResults?.recommended?.length) {
    return `Ready to search venues in ${event.location.city || 'your area'}—say "find venues" next.`;
  }
  if (!event.selectedVenueId) {
    const top = event.venueResults.recommended[0];
    return `Pick a venue like ${top.name} next, or ask to draft a venue enquiry.`;
  }
  if (!event.guests?.length) {
    return 'Add your guests next so you can prepare invitations and track RSVPs.';
  }
  if (!event.invitationDesign) {
    return 'Next up: say "write an invite" or "make a poster" for your selected venue.';
  }
  if (!event.invitationDesign.approved) {
    return 'Approve your invitation preview next so you are ready to share with guests.';
  }
  return 'Preview and send your invitations, or check the RSVP summary next.';
}

function questionResult(question) {
  return {
    replyText: question,
    spokenText: sanitizeSpokenText(question),
    actions: [],
    needsConfirmation: false,
  };
}

function confirmationHash(code) {
  return createHash('sha256').update(code).digest();
}

function codeMatches(expectedHash, providedCode) {
  if (!expectedHash || !providedCode) return false;
  const actual = confirmationHash(providedCode);
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function confirmationCode() {
  return randomBytes(9).toString('base64url');
}

function parseFunctionArguments(args) {
  if (typeof args === 'string') {
    try {
      return JSON.parse(args);
    } catch {
      throw httpError(502, 'Gemini returned invalid function-call arguments.');
    }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    throw httpError(502, 'Gemini returned invalid function-call arguments.');
  }
  return args;
}

function dateForDemo(transcript, now = new Date()) {
  const explicit = /\b(\d{4}-\d{2}-\d{2})\b/.exec(transcript)?.[1];
  if (explicit) return explicit;
  const weekday = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i.exec(transcript)?.[1];
  if (!weekday) return undefined;
  const target = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
    .indexOf(weekday.toLowerCase());
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
  const date = new Date(Date.UTC(values.year, values.month - 1, values.day));
  const days = (target - date.getUTCDay() + 7) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function demoEventArguments(transcript, referenceDate = new Date()) {
  const budgetMatch = /(?:₹\s*|(?:INR|Rs\.?|rupees?)\s*)([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:rs\.?|INR|rupees?)/i.exec(transcript)
    || /\bbudget(?:\s+(?:of|to))?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+(?:\.\d+)?)/i.exec(transcript);
  const guestMatch = /\b(?:for|with)\s+(\d{1,4})\b|\b(\d{1,4})\s+(?:guests?|people|friends|attendees)\b/i.exec(transcript);
  const namedCity = /\b(?:in|at)\s+([A-Z][A-Za-z-]*(?:\s+[A-Z][A-Za-z-]*){0,2})/i.exec(transcript)?.[1]
    ?.split(/\s+(?:for|on|with|budget)\b/i)[0];
  const weekdays = /^(sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/i;
  const commaCity = transcript.split(',').map((part) => part.trim()).find((part) =>
    /^[A-Za-z][A-Za-z -]{1,40}$/.test(part)
    && !weekdays.test(part)
    && !/\b(birthday|wedding|housewarming|anniversary|baby shower|graduation|engagement)\b/i.test(part));
  const city = namedCity || commaCity;
  const type = /\b(birthday|wedding|housewarming|anniversary|baby shower|graduation|engagement)\b/i.exec(transcript)?.[1];
  const budgetAmount = Number((budgetMatch?.[1] || budgetMatch?.[2] || '').replace(/,/g, ''));
  const guestCount = Number(guestMatch?.[1] || guestMatch?.[2]);
  const parsedDate = dateForDemo(transcript, referenceDate);
  return {
    ...(type ? { eventType: type } : {}),
    ...(parsedDate ? { date: parsedDate } : {}),
    ...(Number.isInteger(guestCount) && guestCount > 0 ? { guestCount } : {}),
    ...(budgetAmount > 0 ? { budgetAmount, currency: /\bUSD\b|\$/i.test(transcript) ? 'USD' : 'INR' } : {}),
    ...(city ? { city: city.trim().replace(/[,.]+$/, '') } : {}),
  };
}

function demoFunctionCallGenerator(_prompt, _declarations, { transcript = '', event } = {}) {
  const eventId = event?.id;
  let name;
  let args = eventId ? { eventId } : {};
  if (!event || /\b(plan|create|start|birthday|party|celebrat)\b/i.test(transcript) && !eventId) {
    name = 'create_or_update_event';
    args = { ...args, ...demoEventArguments(transcript) };
  } else if (/\b(send|email)\b.*\binvitations?\b/i.test(transcript)) {
    name = 'send_invitations';
  } else if (/\bapprove\b.*\binvitation\b/i.test(transcript)) {
    name = 'approve_invitation';
  } else if (/\b(preview|show)\b.*\binvitation\b/i.test(transcript)) {
    name = 'preview_invitation';
  } else if (/\b(poster|flyer)\b/i.test(transcript)) {
    name = 'design_poster';
  } else if (/\b(invitation|invite)\b/i.test(transcript)) {
    name = 'design_invitation';
  } else if (/\b(rsvp|attendee|headcount)\b/i.test(transcript)) {
    name = 'get_rsvp_summary';
  } else if (/\b(guest|guests|guest list)\b/i.test(transcript) && !/\b(add|import|remove|delete)\b/i.test(transcript)) {
    name = 'list_guests';
  } else if (/\b(draft|enquiry|inquiry)\b/i.test(transcript)) {
    const venue = (event?.venueResults?.all || [])[0];
    if (!venue) name = 'search_venues';
    else {
      name = 'draft_outreach';
      args.venueId = venue.venueId;
    }
  } else if (/\bapprove\b.*\b(enquiry|outreach)\b/i.test(transcript)) {
    const request = (event?.outreachRequests || []).slice(-1)[0];
    if (request) {
      name = 'approve_outreach';
      args = { outreachId: request.id };
    }
  } else if (/\b(venue|venues|search|find)\b/i.test(transcript)) {
    name = 'search_venues';
  } else if (/\b(add|import)\b.*\bguest/i.test(transcript)) {
    name = 'add_guest';
  } else if (/\bbudget\b/i.test(transcript)) {
    const budget = /(?:₹\s*|(?:INR|Rs\.?|rupees?)\s*)([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:rs\.?|INR|rupees?)/i.exec(transcript)
      || /\bbudget(?:\s+(?:of|to))?\s*(?:₹|INR|Rs\.?)?\s*([\d,]+(?:\.\d+)?)/i.exec(transcript);
    const amount = Number((budget?.[1] || budget?.[2] || '').replace(/,/g, ''));
    if (amount > 0) {
      name = 'set_budget';
      args.budgetAmount = amount;
      args.currency = /\bUSD\b|\$/i.test(transcript) ? 'USD' : 'INR';
    } else {
      name = 'create_or_update_event';
      args = { ...args, ...demoEventArguments(transcript) };
    }
  }
  if (!name) {
    return {
      functionCalls: [],
      text: 'I can help plan the event, find venues, prepare an invitation or poster, and check RSVPs.',
    };
  }
  return { functionCalls: [{ name, args }], text: '' };
}

function demoVenueDiscovery(event, location) {
  const venueOptions = [
    { name: 'Sample Garden Hall', distanceKm: 3.2, multiplier: 0.42, confidence: 0.82 },
    { name: 'Demo Riverside Banquet', distanceKm: 7.5, multiplier: 0.58, confidence: 0.74 },
    { name: 'Sample Community Studio', distanceKm: 12, multiplier: 0.68, confidence: 0.69 },
  ];
  const recommended = venueOptions.map((option, index) => {
    const estimatedTotalCost = Math.round(event.budget.amount * option.multiplier);
    return {
      venueId: randomUUID(),
      name: option.name,
      type: 'Event venue (demo)',
      address: `${index + 1} Sample Road, ${event.location.city || 'City'}`,
      distanceKm: option.distanceKm,
      estimatedTotalCost,
      currency: event.budget.currency,
      budgetStatus: 'within',
      budgetFitPercent: Math.round((1 - estimatedTotalCost / event.budget.amount) * 100),
      reason: `Demo estimate leaves room in the ${event.budget.currency} budget for other event costs.`,
      confidence: option.confidence,
      sourceUrls: [],
      priceSourceUrls: [],
      bookingUrl: null,
    };
  });
  const overBudget = [{
    venueId: randomUUID(),
    name: 'Sample Premium Hall',
    type: 'Event venue (demo)',
    address: `4 Sample Road, ${event.location.city || 'City'}`,
    distanceKm: 5.4,
    estimatedTotalCost: Math.round(event.budget.amount * 1.18),
    currency: event.budget.currency,
    budgetStatus: 'over',
    budgetFitPercent: -18,
    reason: 'Demo estimate exceeds the event budget.',
    confidence: 0.62,
    sourceUrls: [],
    priceSourceUrls: [],
    bookingUrl: null,
  }];
  return {
    recommended,
    overBudget,
    budgetUnknown: [],
    filteredOut: 0,
    totalCandidates: 4,
    summary: `Sample venue results near ${location.displayName || event.location.city}.`,
    sourcesUsed: ['Demo data'],
    warnings: ['DEMO_MODE is enabled; venue names, distances, and prices are sample data.'],
  };
}

async function demoDraftOutreach(event, venue, { store } = {}) {
  const outreachId = randomUUID();
  const draft = {
    subject: `Availability enquiry for ${event.eventType}`,
    body: `Hello ${venue.name},\n\nCould you share availability and a quotation for a ${event.eventType.toLowerCase()} on ${event.date} for ${event.guestCount} guests?\n\nOur budget is ${event.budget.amount} ${event.budget.currency}. Please include venue, food, and any additional charges.\n\nThank you.`,
  };
  await store.updateEvent(event.id, (current) => ({
    ...current,
    outreachRequests: [
      ...(current.outreachRequests || []),
      { id: outreachId, venueId: venue.venueId, status: 'draft', draft, createdAt: new Date().toISOString() },
    ],
  }));
  return { action: 'DRAFT_ENQUIRY', outreachId, status: 'draft', draft, emailDraft: draft };
}

async function demoApproveOutreach(outreachId, { store } = {}) {
  for (const event of await store.getAllEvents()) {
    if (!(event.outreachRequests || []).some((request) => request.id === outreachId)) continue;
    await store.updateEvent(event.id, (current) => ({
      ...current,
      outreachRequests: current.outreachRequests.map((request) =>
        request.id === outreachId ? { ...request, status: 'approved' } : request),
    }));
    return { status: 'approved', sent: false, message: 'Demo mode: no email was sent.' };
  }
  throw httpError(404, 'The saved enquiry was not found.');
}

function eventIdFor(args, input, session) {
  return args.eventId || input.eventId || session.eventId;
}

async function getEvent(eventId, store) {
  if (!eventId) throw httpError(422, 'Start or select an event first.');
  const event = await store.getEvent(eventId);
  if (!event) throw httpError(404, 'Event was not found.');
  return event;
}

function formatBestVenueNote(recommended = []) {
  const best = recommended[0];
  if (!best?.name) return '';
  const distance = best.distanceKm != null ? `, ${best.distanceKm} km away` : '';
  return `, best is ${best.name}${distance}`;
}

function resultReply(toolName, result) {
  if (toolName === 'create_or_update_event') {
    const recommended = result.venueResults?.recommended || [];
    const count = recommended.length;
    const venueNote = count > 0
      ? `Found ${count} venue${count === 1 ? '' : 's'} under budget${formatBestVenueNote(recommended)}. Pick a venue next.`
      : 'Saved your event, though no matching venues fit yet. Adjust the budget or search again.';
    return `Event saved. ${venueNote}`;
  }
  if (toolName === 'set_budget') return 'Budget updated. Search venues again or review the new split next.';
  if (toolName === 'search_venues') {
    const recommended = result.recommended || [];
    const count = recommended.length;
    if (!count) return 'No venues matched within budget. Try widening the distance or raising the budget.';
    return `Found ${count} venue${count === 1 ? '' : 's'} under budget${formatBestVenueNote(recommended)}. Pick a venue or draft an enquiry next.`;
  }
  if (toolName === 'pick_venue') return `Selected ${result.venue.name}. Draft a venue enquiry or design your invite next.`;
  if (toolName === 'draft_outreach') return 'Enquiry draft ready (not sent). Approve sending or add guests next.';
  if (toolName === 'add_guest') {
    return `Added ${result.added.length} guest${result.added.length === 1 ? '' : 's'}. Design your invitation next.`;
  }
  if (toolName === 'list_guests') {
    const count = result.guests?.length || 0;
    return `${count} guest${count === 1 ? '' : 's'} saved. Import more contacts or build your invite next.`;
  }
  if (toolName === 'design_invitation') return 'Invitation preview is ready. Approve it to unlock sending.';
  if (toolName === 'design_poster') return 'Generated 3 poster variants. Pick one to download or share.';
  if (toolName === 'approve_invitation') {
    return 'Invitation approved. Preview it to get your confirmation code.';
  }
  if (toolName === 'preview_invitation') {
    return result.confirmationCode
      ? 'Approved preview ready. Enter the displayed confirmation code to send.'
      : 'Preview ready. Approve the invitation design before sending.';
  }
  if (toolName === 'get_rsvp_summary') {
    return `${result.headcount} confirmed so far. Send reminders or finalize your headcount next.`;
  }
  return 'Done. Let me know what you want to tackle next.';
}

function summarizeActionResult(toolName, result) {
  if (toolName === 'search_venues') {
    const count = result.recommended?.length || 0;
    const best = result.recommended?.[0];
    return best ? `${count} venues found; best ${best.name}` : `${count} venues found`;
  }
  if (toolName === 'create_or_update_event') {
    return `Saved event ${result.eventData?.eventType || ''} (${result.venueResults?.recommended?.length || 0} venues)`.trim();
  }
  if (toolName === 'pick_venue') return `Selected ${result.venue?.name || 'venue'}`;
  if (toolName === 'design_poster') return 'Generated 3 poster variants';
  if (toolName === 'design_invitation') return 'Created invitation preview';
  if (toolName === 'approve_invitation') return 'Approved invitation';
  if (toolName === 'get_rsvp_summary') return `RSVP headcount ${result.headcount ?? 0}`;
  return toolName;
}

function clarificationForSchema(error) {
  const missing = error.issues?.find((issue) => issue.code === 'invalid_type' && issue.input === undefined);
  if (missing?.path?.[0] === 'budgetAmount') return questionForMissing(['budgetAmount']);
  if (missing?.path?.[0] === 'currency') return 'Which currency should I use for that budget?';
  return null;
}

function defaultBudgetBreakdown(amount) {
  const categories = [
    ['Venue', 0.4],
    ['Food and drinks', 0.3],
    ['Decor', 0.1],
    ['Entertainment', 0.1],
    ['Contingency', 0.1],
  ];
  let allocated = 0;
  return Object.fromEntries(categories.map(([label, proportion], index) => {
    const value = index === categories.length - 1
      ? amount - allocated
      : Math.round(amount * proportion);
    allocated += value;
    return [label, value];
  }));
}

async function setWorkflowStage(store, eventId, stage, status) {
  await store.updateEvent(eventId, (event) => ({
    ...event,
    workflow: {
      ...(event.workflow || {}),
      stages: { ...(event.workflow?.stages || {}), [stage]: status },
    },
  }));
}

async function runVenueSearch(event, context) {
  const { store, geocode, venueDiscovery, onProgress = () => {} } = context;
  await setWorkflowStage(store, event.id, 'venue', 'running');
  onProgress({ step: 'venues', phase: 'geocoding', status: 'running' });
  try {
    const location = await geocode(event.location);
    onProgress({ step: 'venues', phase: 'geocoding', status: 'done' });
    const result = await venueDiscovery(event, location, {
      onProgress: (progress) => onProgress({ step: 'venues', ...progress }),
    });
    const all = [...result.recommended, ...result.overBudget, ...result.budgetUnknown];
    await store.updateEvent(event.id, (current) => ({
      ...current,
      venueResults: { ...result, all, geocodedLocation: location },
    }));
    await setWorkflowStage(store, event.id, 'venue', 'done');
    onProgress({ step: 'venues', phase: 'complete', status: 'done' });
    return result;
  } catch {
    await setWorkflowStage(store, event.id, 'venue', 'failed');
    onProgress({ step: 'venues', phase: 'complete', status: 'failed' });
    return {
      recommended: [],
      overBudget: [],
      budgetUnknown: [],
      warnings: ['Venue search is temporarily unavailable. You can retry it from chat.'],
      summary: 'Venue search could not be completed.',
    };
  }
}

async function executeRegularTool(name, args, context) {
  const {
    eventId,
    input,
    session,
    store,
    geocode,
    venueDiscovery,
    draftOutreach,
    invitationOptions,
    posterCreator,
    posterOptions,
    onProgress,
  } = context;
  if (name === 'create_or_update_event') {
    const currentId = args.eventId || eventId || session.eventId;
    const current = currentId ? await getEvent(currentId, store) : null;
    const currentArgs = current ? {
      eventId: current.id,
      eventType: current.eventType,
      date: current.date,
      startTime: current.startTime,
      endTime: current.endTime,
      guestCount: current.guestCount,
      hostName: current.hostName,
      theme: current.theme,
      vibe: current.vibe,
      menu: current.menu,
      budgetAmount: current.budget.amount,
      currency: current.budget.currency,
      city: current.location.city,
      address: current.location.address,
      maxDistanceKm: current.location.maxDistanceKm,
    } : {};
    const combinedArgs = mergeDefinedSlots(session.slots, session.draftArgs, currentArgs, args);
    const currentTime = context.now ? context.now() : Date.now();
    const missingCheck = missingEventQuestion(combinedArgs, currentTime, session);
    if (missingCheck) {
      session.draftArgs = combinedArgs;
      session.slots = mergeDefinedSlots(session.slots, combinedArgs);
      recordAskedFields(session, missingCheck.asked);
      return { clarification: missingCheck.question, clarificationKind: 'event' };
    }
    const parsed = eventArgumentsSchema.safeParse(combinedArgs);
    if (!parsed.success) {
      const question = clarificationForSchema(parsed.error);
      if (question) return { clarification: question };
      throw httpError(400, 'The event details are incomplete or invalid.');
    }
    const value = parsed.data;
    const defaultsUsed = [];
    if (!args.startTime && !args.endTime && !current) defaultsUsed.push('6-9 PM');
    if ((!args.menu || args.menu.length === 0) && !current) defaultsUsed.push('veg-friendly');
    if (args.maxDistanceKm == null && !current) defaultsUsed.push('15 km');
    const resolvedMenu = value.menu.length > 0 ? value.menu : (!current ? ['Vegetarian'] : value.menu);
    const assumptionsText = defaultsUsed.length
      ? `Assumed ${defaultsUsed.join(', ')}. Say "change" to edit.`
      : '';
    const intake = eventIntakeSchema.parse({
      eventType: value.eventType,
      date: value.date,
      startTime: value.startTime,
      endTime: value.endTime,
      guestCount: value.guestCount,
      hostName: value.hostName,
      theme: value.theme,
      vibe: value.vibe,
      menu: resolvedMenu,
      budget: {
        amount: value.budgetAmount,
        currency: value.currency,
        breakdown: current?.budget.amount === value.budgetAmount && current.budget.breakdown
          ? current.budget.breakdown
          : defaultBudgetBreakdown(value.budgetAmount),
      },
      location: { city: value.city, address: value.address, maxDistanceKm: value.maxDistanceKm },
      contactPreferences: { allowEmail: false, allowWhatsApp: false },
      userContacts: [],
    });
    let event;
    if (currentId) {
      await store.updateEvent(currentId, (event) => ({
        ...event,
        ...intake,
        budget: { ...event.budget, ...intake.budget },
        userContacts: event.userContacts || [],
      }));
      event = await getEvent(currentId, store);
    } else {
      event = {
        id: randomUUID(),
        ...intake,
        createdAt: new Date().toISOString(),
        venueResults: null,
        outreachRequests: [],
        guests: [],
        selectedVenueId: null,
        invitationDesign: null,
        workflow: { stages: { event: 'done', venue: 'pending' } },
      };
      await store.createEvent(event);
    }
    session.eventId = event.id;
    session.draftArgs = null;
    session.clarificationTurns = 0;
    session.assumptions = defaultsUsed;
    const venueResults = await runVenueSearch(event, { ...context, onProgress });
    const savedEvent = await getEvent(event.id, store);
    session.slots = eventToSlots(savedEvent);
    return {
      eventId: event.id,
      eventData: intake,
      budgetSplit: intake.budget.breakdown,
      assumptionsText,
      venueResults,
      eventStatus: savedEvent.workflow?.stages || {},
    };
  }

  if (name === 'set_budget') {
    const parsed = budgetArgumentsSchema.safeParse(args);
    if (!parsed.success) {
      const question = clarificationForSchema(parsed.error);
      if (question) return { clarification: question };
      throw httpError(400, 'Provide a positive budget amount and 3-letter currency code.');
    }
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    await store.updateEvent(current.id, (event) => ({
      ...event,
      budget: {
        ...event.budget,
        amount: parsed.data.budgetAmount,
        currency: parsed.data.currency,
        breakdown: defaultBudgetBreakdown(parsed.data.budgetAmount),
      },
    }));
    return { eventId: current.id, budget: { amount: parsed.data.budgetAmount, currency: parsed.data.currency } };
  }

  if (name === 'search_venues') {
    const parsed = eventIdArgumentsSchema.safeParse(args);
    if (!parsed.success) throw httpError(400, 'Invalid venue-search arguments.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    const result = await runVenueSearch(current, { ...context, onProgress });
    return { eventId: current.id, ...result };
  }

  if (name === 'pick_venue') {
    const parsed = venueArgumentsSchema.safeParse(args);
    if (!parsed.success) throw httpError(400, 'Choose a venue from the search results.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    const venue = (current.venueResults?.all || []).find((item) => item.venueId === parsed.data.venueId);
    if (!venue) throw httpError(404, 'That venue is not in this event’s search results.');
    await store.updateEvent(current.id, (event) => ({ ...event, selectedVenueId: venue.venueId }));
    session.eventId = current.id;
    return { eventId: current.id, venue: { venueId: venue.venueId, name: venue.name, address: venue.address } };
  }

  if (name === 'draft_outreach') {
    const parsed = venueArgumentsSchema.safeParse(args);
    if (!parsed.success) throw httpError(400, 'Select a venue before drafting outreach.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    const venue = (current.venueResults?.all || []).find((item) => item.venueId === parsed.data.venueId);
    if (!venue) throw httpError(404, 'Venue was not found for this event.');
    return draftOutreach(current, venue, { store });
  }

  if (name === 'add_guest') {
    const parsed = guestActionArgumentsSchema.safeParse(args);
    if (!parsed.success) throw httpError(400, 'Invalid guest-add arguments.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    if (!input.guestDetails) return { clarification: 'Provide the guest details in the private guestDetails field; contact details are never sent to Gemini.' };
    return addGuests(current.id, [input.guestDetails], { store });
  }

  if (name === 'list_guests') {
    const parsed = guestActionArgumentsSchema.safeParse(args);
    if (!parsed.success) throw httpError(400, 'Invalid guest-list arguments.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    const guests = await listGuests(current.id, { store });
    return {
      eventId: current.id,
      guests: guests.map(({ id, name, group, dietary, plusOnes, rsvp, invitationStatus }) => ({
        id,
        name,
        group: group || '',
        dietary: dietary || '',
        plusOnes: plusOnes || 0,
        rsvp: rsvp ? { response: rsvp.response, plusOnes: rsvp.plusOnes } : null,
        invitationStatus: invitationStatus || 'pending',
      })),
    };
  }

  if (name === 'design_invitation') {
    const parsed = z.object({
      eventId: z.string().uuid().optional(),
      venueId: z.string().uuid().optional(),
      hostName: z.string().trim().min(1).max(120).optional(),
    }).strict().safeParse(args);
    if (!parsed.success) throw httpError(400, 'Invalid invitation-design arguments.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    return createInvitation(current.id, parsed.data, { store, ...invitationOptions });
  }

  if (name === 'design_poster') {
    const parsed = posterArgumentsSchema.safeParse(args);
    if (!parsed.success) throw httpError(400, 'Invalid poster-design arguments.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    const { pngBuffer: _pngBuffer, ...poster } = await posterCreator(current.id, parsed.data, {
      store,
      ...posterOptions,
    });
    return poster;
  }

  if (name === 'approve_invitation') {
    const parsed = eventIdArgumentsSchema.safeParse(args);
    if (!parsed.success) throw httpError(400, 'Invalid invitation-approval arguments.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    const design = current.invitationDesign;
    if (!design) throw httpError(404, 'Create an invitation design first.');
    return approveInvitation(current.id, { designId: design.designId, approved: true }, { store });
  }

  if (name === 'preview_invitation') {
    const parsed = eventIdArgumentsSchema.safeParse(args);
    if (!parsed.success) throw httpError(400, 'Invalid invitation-preview arguments.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    return previewInvitation(current.id, { store, ...invitationOptions });
  }

  if (name === 'get_rsvp_summary') {
    const parsed = eventIdArgumentsSchema.safeParse(args);
    if (!parsed.success) throw httpError(400, 'Invalid RSVP-summary arguments.');
    const current = await getEvent(eventIdFor(parsed.data, input, session), store);
    return getEventRsvpSummary(current.id, { store });
  }

  throw httpError(400, `The requested voice action "${name}" is not supported.`);
}

export function createVoiceAssistant({
  store = eventStore,
  functionCallGenerator,
  geocode = geocodeLocation,
  venueDiscovery = discoverVenues,
  draftOutreach = createVenueOutreach,
  approveOutreach = approveAndSendOutreach,
  invitationOptions = {},
  posterCreator = createPoster,
  posterOptions = {},
  sendInvite = sendInvitations,
  demoMode = process.env.DEMO_MODE?.trim().toLowerCase() === 'true',
  now = Date.now,
} = {}) {
  const activeFunctionCallGenerator = functionCallGenerator
    || (demoMode ? demoFunctionCallGenerator : requestAgentFunctionCall);
  const activeGeocode = demoMode
    ? async (location) => ({ lat: 20.4625, lng: 85.8825, displayName: location.city || 'Sample City' })
    : geocode;
  const activeVenueDiscovery = demoMode ? demoVenueDiscovery : venueDiscovery;
  const activeDraftOutreach = demoMode ? demoDraftOutreach : draftOutreach;
  const activeApproveOutreach = demoMode ? demoApproveOutreach : approveOutreach;
  const activeInvitationOptions = demoMode
    ? {
        ...invitationOptions,
        designGenerator: invitationOptions.designGenerator || (async () => ({
          palette: { bg: '#FFF7FB', primary: '#F6DCEB', accent: '#D5B8E8', text: '#3D284A' },
          fontPair: 'Playfair Display + DM Sans',
          emoji: '🎉',
          motif: 'Soft confetti',
          tagline: 'A little celebration',
          tone: 'warm',
          headline: 'Join us for a celebration',
        })),
      }
    : invitationOptions;
  const activePosterOptions = demoMode
    ? {
        ...posterOptions,
        designGenerator: posterOptions.designGenerator || (async (_agent, _prompt, schema) => schema.parse({
          palette: { bg: '#FFF7FB', primary: '#F6DCEB', accent: '#D5B8E8', text: '#3D284A' },
          fontPair: 'Playfair Display + DM Sans',
          imagePrompt: 'Soft pastel paper decorations and gentle evening light',
          layout: 'hero',
          tagline: 'A little celebration',
          motif: 'Confetti',
        })),
        stockImageGenerator: posterOptions.stockImageGenerator || (async (_event, design) => createProceduralArtwork(design)),
      }
    : posterOptions;
  const activeSendInvite = demoMode
    ? async (eventId, { designId }, { store: activeStore }) => {
        const event = await activeStore.getEvent(eventId);
        return {
          dryRun: true,
          designId,
          deliveries: (event?.guests || []).map((guest) => ({
            guestId: guest.id,
            name: guest.name,
            status: 'skipped',
            reason: 'Demo mode: no invitation was sent.',
          })),
        };
      }
    : sendInvite;
  const sessions = new Map();

  function createSession({ eventId = null } = {}) {
    for (const [id, session] of sessions) {
      if (session.expiresAt <= now()) sessions.delete(id);
    }
    const sessionId = randomUUID();
    const expiresAt = now() + SESSION_TTL_MS;
    sessions.set(sessionId, {
      id: sessionId,
      expiresAt,
      eventId,
      history: [],
      pending: null,
      draftArgs: null,
      slots: {},
      askedFields: [],
      assumptions: [],
      lastActions: [],
      usedMessageIds: new Map(),
      lastVariantIndex: {},
      turnCount: 0,
      clarificationTurns: 0,
    });
    return { sessionId, expiresAt: new Date(expiresAt).toISOString() };
  }

  function getSession(sessionId) {
    const session = sessions.get(sessionId);
    if (!session || session.expiresAt <= now()) {
      sessions.delete(sessionId);
      throw httpError(404, 'Voice session expired or was not found. Start a new session.');
    }
    return session;
  }

  async function completePendingAction(session, input) {
    const pending = session.pending;
    if (!pending) return null;
    if (Date.parse(pending.expiresAt) <= now()) {
      session.pending = null;
      return questionResult('That confirmation expired. Preview the action again to get a new code.');
    }
    if (!codeMatches(pending.confirmationCodeHash, input.confirmationCode)) {
      return {
        replyText: 'This action is still waiting for the exact confirmation code shown in the preview.',
        spokenText: 'This action is still waiting for the confirmation code shown on screen.',
        actions: [],
        needsConfirmation: true,
        confirmationCode: pending.confirmationCode,
      };
    }
    session.pending = null;
    let result;
    if (pending.action === 'send_invitations') {
      result = await activeSendInvite(pending.eventId, {
        designId: pending.designId,
        confirm: true,
        confirmationCode: pending.previewCode,
      }, { store, ...activeInvitationOptions });
    } else if (pending.action === 'approve_outreach') {
      result = await activeApproveOutreach(pending.outreachId, { approved: true, store });
    } else if (pending.action === 'delete_guest') {
      result = await deleteGuest(pending.eventId, pending.guestId, { store });
    }
    const message = pending.action === 'send_invitations'
      ? result.dryRun
        ? 'Dry run complete. No email was sent; the invitation drafts are ready.'
        : 'The approved invitations were processed.'
      : pending.action === 'delete_guest'
        ? 'The guest was deleted.'
        : 'The approved venue enquiry was processed.';
    return {
      replyText: message,
      spokenText: sanitizeSpokenText(message),
      actions: [{ type: pending.action, result }],
      needsConfirmation: false,
    };
  }

  async function requestConfirmation(session, action, details) {
    let code;
    let preview = null;
    let expiresAt;
    if (action === 'send_invitations') {
      const event = await getEvent(details.eventId, store);
      if (!event.invitationDesign?.approved) {
        return questionResult('Approve the invitation design first, then preview it before requesting a send confirmation.');
      }
      preview = await previewInvitation(details.eventId, { store, ...activeInvitationOptions, now: now() });
      if (!preview.confirmationCode) {
        return questionResult('Preview and explicitly approve the invitation design before sending.');
      }
      code = preview.confirmationCode;
      expiresAt = preview.expiresAt;
      details.designId = preview.designId;
    } else {
      code = confirmationCode();
      expiresAt = new Date(now() + SESSION_TTL_MS).toISOString();
    }
    session.pending = {
      action,
      ...details,
      confirmationCodeHash: confirmationHash(code).toString('hex'),
      confirmationCode: code,
      previewCode: action === 'send_invitations' ? code : null,
      expiresAt,
    };
    const text = action === 'send_invitations'
      ? 'The approved invitation preview is ready. Enter the confirmation code shown on screen in a second command to send.'
      : 'This action needs confirmation. Enter the code shown on screen in a second command to continue.';
    return {
      replyText: text,
      spokenText: sanitizeSpokenText(text),
      actions: [{ type: 'confirmation_required', action, preview }],
      needsConfirmation: true,
      confirmationCode: code,
      expiresAt,
    };
  }

  async function handleCommand(command, { onProgress = () => {} } = {}) {
    const parsed = voiceCommandSchema.safeParse(command);
    if (!parsed.success) {
      throw httpError(400, 'Invalid voice command.', parsed.error.issues.map((issue) => ({
        field: issue.path.join('.') || 'body',
        message: issue.message,
      })));
    }
    const input = parsed.data;
    const session = getSession(input.sessionId);
    const currentTime = now();
    if (input.eventId) session.eventId = input.eventId;
    session.expiresAt = currentTime + SESSION_TTL_MS;

    for (const [msgId, entry] of session.usedMessageIds) {
      if (entry.expiresAt <= currentTime) session.usedMessageIds.delete(msgId);
    }
    if (input.clientMessageId && session.usedMessageIds.has(input.clientMessageId)) {
      return session.usedMessageIds.get(input.clientMessageId).response;
    }

    const rememberResult = (response) => {
      if (input.clientMessageId) {
        session.usedMessageIds.set(input.clientMessageId, {
          expiresAt: currentTime + CLIENT_MESSAGE_TTL_MS,
          response,
        });
      }
      return response;
    };

    if (session.pending) {
      if (!input.confirmationCode) {
        return rememberResult({
          replyText: 'This action is waiting for its confirmation code.',
          spokenText: 'This action is waiting for the confirmation code shown on screen.',
          actions: [],
          needsConfirmation: true,
          confirmationCode: session.pending.confirmationCode,
          expiresAt: session.pending.expiresAt,
        });
      }
      const completed = await completePendingAction(session, input);
      session.history.push({
        transcript: redactVoiceTranscript(input.transcript, input.guestDetails),
        replyText: completed.replyText,
      });
      if (session.history.length > MAX_HISTORY) session.history.splice(0, session.history.length - MAX_HISTORY);
      return rememberResult(completed);
    }
    if (input.confirmationCode) {
      return rememberResult(questionResult('There is no pending action for that confirmation code.'));
    }

    session.turnCount += 1;
    const eventId = input.eventId || session.eventId;
    const event = eventId ? await store.getEvent(eventId) : null;
    const redactedTranscript = redactVoiceTranscript(input.transcript, input.guestDetails);

    if (/^(hi|hello|hey|good (?:morning|afternoon|evening))(?:\s+poppy)?[!. ]*$/i.test(redactedTranscript)) {
      const greeting = pickCannedReply('greeting', session.lastVariantIndex);
      const output = {
        replyText: greeting,
        spokenText: sanitizeSpokenText(greeting),
        actions: [],
        needsConfirmation: false,
      };
      session.history.push({ transcript: redactedTranscript, replyText: output.replyText });
      if (session.history.length > MAX_HISTORY) session.history.splice(0, session.history.length - MAX_HISTORY);
      return rememberResult(output);
    }

    onProgress({ step: 'thinking', status: 'running' });
    const extractedSlots = extractSlotsFromText(redactedTranscript, currentTime, session.slots);
    session.slots = mergeDefinedSlots(eventToSlots(event), session.slots, extractedSlots);
    const history = session.history.slice(-MAX_HISTORY).map((item) => ({
      user: redactVoiceTranscript(item.transcript),
      assistant: item.replyText,
    }));
    const lastUserTurn = history.slice(-1)[0]?.user;
    const userRepeated = /\bagain\b/i.test(redactedTranscript)
      || (lastUserTurn && tokenOverlapRatio(redactedTranscript, lastUserTurn) > 0.8);
    const recentAssistantReplies = history.slice(-3).map((item) => item.assistant).filter(Boolean);

    const prompt = [
      `Event slots (no guest contacts): ${JSON.stringify(session.slots)}`,
      `Current event context (no guest contacts): ${JSON.stringify(safeEventContext(event))}`,
      `Asked fields: ${JSON.stringify(session.askedFields)}`,
      `Assumptions: ${JSON.stringify(session.assumptions)}`,
      `Last actions: ${JSON.stringify(session.lastActions.slice(-5))}`,
      `Recent conversation (last 10 turns): ${JSON.stringify(history)}`,
      `Private guest details were supplied separately: ${Boolean(input.guestDetails)}. Never ask the model to repeat or infer them.`,
      `User transcript with contact details redacted: ${redactedTranscript}`,
      userRepeated
        ? 'The user repeated their request or said "again". Your last reply did not solve it; take a different approach and give a concrete next step.'
        : '',
      'Read Event slots, Asked fields, and Recent conversation first. Never re-ask known slots or fields asked in the last 2 turns. Ask at most ONE question per turn bundling missing required fields (event type, future date, guest count, budget, city). Defaults: 6-9 PM, 15 km, veg-friendly, INR. Act immediately when required fields exist; never repeat the user or prior assistant replies; end with one concrete next step.',
    ].filter(Boolean).join('\n');

    const callModel = async (instructions) => {
      try {
        return await activeFunctionCallGenerator(instructions, functionDeclarations, {
          transcript: redactedTranscript,
          event,
          slots: session.slots,
          onRetry: () => onProgress({ step: 'thinking', status: 'retrying', message: 'Poppy is busy, retrying…' }),
        });
      } catch (error) {
        onProgress({ step: 'thinking', status: 'failed' });
        throw error;
      }
    };

    let modelResult = await callModel(prompt);
    onProgress({ step: 'thinking', status: 'done' });

    const executeToolCall = async (call) => {
      const args = parseFunctionArguments(call.args);
      const targetEventId = args.eventId || eventId || session.eventId;
      if (call.name === 'send_invitations') {
        if (!targetEventId) return questionResult('Which event should I send the invitations for?');
        return requestConfirmation(session, 'send_invitations', { eventId: targetEventId });
      }
      if (call.name === 'approve_outreach') {
        return requestConfirmation(session, 'approve_outreach', { outreachId: args.outreachId });
      }
      if (call.name === 'delete_guest') {
        const valid = deleteGuestArgumentsSchema.safeParse(args);
        if (!valid.success || !targetEventId) return questionResult('Which guest should I remove from which event?');
        return requestConfirmation(session, 'delete_guest', {
          eventId: targetEventId,
          guestId: valid.data.guestId,
        });
      }
      const result = await executeRegularTool(call.name, args, {
        eventId,
        input,
        session,
        store,
        geocode: activeGeocode,
        venueDiscovery: activeVenueDiscovery,
        draftOutreach: activeDraftOutreach,
        invitationOptions: activeInvitationOptions,
        posterCreator,
        posterOptions: activePosterOptions,
        now,
        onProgress,
      });
      if (result.clarification) {
        if (result.clarificationKind === 'event') {
          session.clarificationTurns += 1;
          return session.clarificationTurns <= 2
            ? questionResult(result.clarification)
            : questionResult('I still need the remaining event details to save a plan. Start a new plan when you have them; I will not keep repeating the question.');
        }
        return questionResult(result.clarification);
      }
      const replyText = resultReply(call.name, result);
      session.lastActions = [
        ...session.lastActions,
        { type: call.name, summary: summarizeActionResult(call.name, result) },
      ].slice(-5);
      return {
        replyText,
        spokenText: sanitizeSpokenText(replyText),
        actions: [
          { type: call.name, result },
          ...(call.name === 'create_or_update_event' && result.venueResults
            ? [{ type: 'search_venues', result: { eventId: result.eventId, ...result.venueResults } }]
            : []),
        ],
        needsConfirmation: false,
      };
    };

    const repeatsRecent = (text) =>
      recentAssistantReplies.some((prev) => tokenOverlapRatio(text, prev) > 0.8);

    let output;
    let functionCall = modelResult.functionCalls?.[0];
    if (!functionCall && !event && missingFieldsForSlots(session.slots, currentTime).length === 0) {
      functionCall = { name: 'create_or_update_event', args: session.slots };
    }
    if (!functionCall) {
      let replyText = modelResult.text?.trim() || pickCannedReply('idle', session.lastVariantIndex);
      if (repeatsRecent(replyText)) {
        const retryPrompt = `${prompt}\nDo not repeat: ${JSON.stringify(recentAssistantReplies)}. Move the plan forward.`;
        const regenResult = await callModel(retryPrompt);
        if (regenResult.functionCalls?.[0]) {
          output = await executeToolCall(regenResult.functionCalls[0]);
        } else {
          const regenText = regenResult.text?.trim() || '';
          replyText = (!regenText || repeatsRecent(regenText))
            ? computeNextStepFromState(event, session)
            : regenText;
        }
      }
      if (!output) {
        const questionEnd = replyText.indexOf('?');
        if (questionEnd >= 0) {
          if (session.clarificationTurns >= 2) {
            replyText = 'I still need the remaining event details to save a plan. Start a new plan when you have them; I will not keep repeating the question.';
          } else {
            session.clarificationTurns += 1;
            replyText = replyText.slice(0, questionEnd + 1).trim();
          }
        }
        output = {
          replyText,
          spokenText: sanitizeSpokenText(replyText),
          actions: [],
          needsConfirmation: false,
        };
      }
    } else {
      output = await executeToolCall(functionCall);
    }

    session.history.push({ transcript: redactedTranscript, replyText: output.replyText });
    if (session.history.length > MAX_HISTORY) session.history.splice(0, session.history.length - MAX_HISTORY);
    return rememberResult(output);
  }

  return { createSession, handleCommand };
}
