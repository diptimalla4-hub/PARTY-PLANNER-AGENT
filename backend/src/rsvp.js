import { z } from 'zod';
import { findGuestByToken, updateGuestById } from './guests.js';
import { renderRsvpForm } from './invitations.js';

export const rsvpSchema = z.object({
  response: z.enum(['yes', 'no', 'maybe']),
  plusOnes: z.coerce.number().int().min(0).max(20).default(0),
  dietary: z.string().trim().max(300).default(''),
  note: z.string().trim().max(1000).default(''),
}).strict();

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export async function getRsvp(token, { store } = {}) {
  const found = await findGuestByToken(token, { store, field: 'rsvpToken' });
  if (!found) return null;
  return {
    guest: {
      id: found.guest.id,
      name: found.guest.name,
      plusOnes: found.guest.plusOnes || 0,
    },
    event: {
      eventType: found.event.eventType,
      date: found.event.date,
      startTime: found.event.startTime,
      endTime: found.event.endTime,
    },
    rsvp: found.guest.rsvp || null,
  };
}

export async function submitRsvp(token, input, { store } = {}) {
  const found = await findGuestByToken(token, { store, field: 'rsvpToken' });
  if (!found) throw httpError(404, 'RSVP token was not found.');
  const parsed = rsvpSchema.safeParse(input);
  if (!parsed.success) {
    throw httpError(400, 'Invalid RSVP response.', parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    })));
  }
  if (parsed.data.plusOnes > (found.guest.plusOnes || 0)) {
    throw httpError(422, `This invitation allows up to ${found.guest.plusOnes || 0} additional guest(s).`);
  }
  const updatedAt = new Date().toISOString();
  const rsvp = { ...parsed.data, updatedAt };
  await updateGuestById(found.event.id, found.guest.id, { rsvp }, { store });
  return { saved: true, guestName: found.guest.name, rsvp };
}

function selectedVenue(event) {
  return (event.venueResults?.all || []).find((venue) => venue.venueId === event.selectedVenueId)
    || null;
}

export function calculateRsvpSummary(event) {
  const guests = event.guests || [];
  const counts = { yes: 0, no: 0, maybe: 0, unanswered: 0 };
  let headcount = 0;
  const dietaryTotals = new Map();
  for (const guest of guests) {
    const rsvp = guest.rsvp || {};
    const response = rsvp.response;
    if (response in counts) counts[response] += 1;
    else counts.unanswered += 1;
    if (response !== 'yes') continue;
    const partySize = 1 + (rsvp.plusOnes || 0);
    headcount += partySize;
    const dietary = (rsvp.dietary || guest.dietary || '').trim();
    if (dietary) dietaryTotals.set(dietary, (dietaryTotals.get(dietary) || 0) + partySize);
  }
  const venue = selectedVenue(event);
  const estimatedCost = venue?.estimatedTotalCost ?? null;
  const capacity = venue?.capacity ?? null;
  const budgetAmount = event.budget.amount;
  const costPerConfirmedHead = headcount > 0 && estimatedCost != null
    ? Number((estimatedCost / headcount).toFixed(2))
    : null;
  const budgetPerExpectedGuest = event.guestCount > 0
    ? Number((budgetAmount / event.guestCount).toFixed(2))
    : null;
  const alerts = [];
  if (capacity != null && headcount > capacity) {
    alerts.push(`Confirmed headcount (${headcount}) exceeds the selected venue capacity (${capacity}).`);
  }
  if (estimatedCost != null && estimatedCost > budgetAmount) {
    alerts.push(`Selected venue and catering estimate (${estimatedCost} ${event.budget.currency}) exceeds the event budget (${budgetAmount} ${event.budget.currency}).`);
  }
  return {
    counts,
    headcount,
    expectedGuestCount: event.guestCount,
    headcountDifference: headcount - event.guestCount,
    dietaryTotals: Object.fromEntries(dietaryTotals),
    budget: {
      amount: budgetAmount,
      currency: event.budget.currency,
      budgetPerExpectedGuest,
      selectedVenueAndCateringEstimate: estimatedCost,
      selectedVenueCostPerConfirmedHead: costPerConfirmedHead,
    },
    venueCapacity: capacity,
    alerts,
  };
}

export async function getEventRsvpSummary(eventId, { store } = {}) {
  const event = await store.getEvent(eventId);
  if (!event) throw httpError(404, 'Event was not found.');
  return calculateRsvpSummary(event);
}

export function renderRsvpHtml(token, info, response) {
  return renderRsvpForm(token, { name: info.guest.name, response });
}
