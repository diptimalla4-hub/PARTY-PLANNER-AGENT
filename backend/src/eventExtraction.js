import { z } from 'zod';
import { generateAgentJson } from '../agent.js';
import { eventIntakeSchema } from './intake.js';

const nullableText = z.string().trim().min(1).nullable().default(null);
function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null) ?? null;
}

function numberValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return null;
  const parsed = Number(value.replace(/,/g, '').match(/\d+(?:\.\d+)?/)?.[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeClock(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(text);
  if (!match) return text || null;

  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  const meridiem = match[3]?.toUpperCase();
  if (minute > 59 || hour > (meridiem ? 12 : 23) || (meridiem && hour === 0)) return text;
  if (meridiem) hour = (hour % 12) + (meridiem === 'PM' ? 12 : 0);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function normalizeEventTime(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return {
      startTime: normalizeClock(firstValue(value.startTime, value.start, value.from)),
      endTime: normalizeClock(firstValue(value.endTime, value.end, value.to)),
    };
  }
  if (typeof value !== 'string') return { startTime: null, endTime: null };
  const range = /^(.+?)\s*(?:\bto\b|\buntil\b|[-–—])\s*(.+)$/i.exec(value.trim());
  if (!range) return { startTime: normalizeClock(value), endTime: null };
  return {
    startTime: normalizeClock(range[1].replace(/^from\s+/i, '')),
    endTime: normalizeClock(range[2]),
  };
}

function normalizeEventExtraction(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const raw = value;
  const budget = raw.budget && typeof raw.budget === 'object' && !Array.isArray(raw.budget)
    ? raw.budget
    : {};
  const location = raw.location && typeof raw.location === 'object' && !Array.isArray(raw.location)
    ? raw.location
    : {};
  const time = normalizeEventTime(firstValue(raw.event_time, raw.eventTime, raw.time));
  const rawMenu = firstValue(raw.menu, raw.menu_items, raw.food_preferences);

  return {
    eventType: firstValue(raw.eventType, raw.event_type, raw.event_name, raw.type),
    date: firstValue(raw.date, raw.event_date),
    startTime: normalizeClock(firstValue(raw.startTime, raw.start_time, time.startTime)),
    endTime: normalizeClock(firstValue(raw.endTime, raw.end_time, time.endTime)),
    guestCount: numberValue(firstValue(raw.guestCount, raw.guest_count, raw.attendee_count)),
    hostName: firstValue(raw.hostName, raw.host_name),
    theme: firstValue(raw.theme) || '',
    vibe: firstValue(raw.vibe, raw.mood) || '',
    menu: Array.isArray(rawMenu)
      ? rawMenu
      : typeof rawMenu === 'string' && rawMenu.trim()
        ? rawMenu.split(/\s*,\s*/).filter(Boolean)
        : [],
    budget: {
      amount: numberValue(firstValue(budget.amount, budget.total, raw.budget_amount, raw.total_budget)),
      currency: firstValue(budget.currency, raw.budget_currency, raw.currency),
    },
    location: {
      city: firstValue(location.city, location.town, raw.location_city, raw.city),
      address: firstValue(location.address, raw.location_address, raw.address),
      maxDistanceKm: numberValue(firstValue(
        location.maxDistanceKm,
        location.max_distance_km,
        raw.maxDistanceKm,
        raw.max_distance_km,
      )),
    },
  };
}

const eventExtractionSchema = z.preprocess(normalizeEventExtraction, z.object({
  eventType: nullableText,
  date: nullableText,
  startTime: nullableText,
  endTime: nullableText,
  guestCount: z.number().int().positive().nullable().default(null),
  hostName: nullableText,
  theme: z.string().trim().default(''),
  vibe: z.string().trim().default(''),
  menu: z.array(z.string().trim().min(1)).default([]),
  budget: z.object({
    amount: z.number().positive().nullable().default(null),
    currency: nullableText,
  }).strict(),
  location: z.object({
    city: nullableText,
    address: nullableText,
    maxDistanceKm: z.number().positive().nullable().default(null),
  }).strict(),
}).strict());

function localDate(now) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function clarificationFor(field) {
  const labels = {
    'budget.amount': 'total budget and currency',
    date: 'a future date',
    guestCount: 'guest count',
    'location.city': 'city',
    eventType: 'event type',
  };
  const fields = (Array.isArray(field) ? field : [field]).map((item) => labels[item]).filter(Boolean);
  const missing = fields.length > 1
    ? `${fields.slice(0, -1).join(', ')}, and ${fields[fields.length - 1]}`
    : fields[0] || 'event details';
  return `Could you share ${missing}?`;
}

function budgetFromGoal(goal) {
  const match = /(?:₹\s*|(?:INR|Rs\.?|rupees?)\s*)([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*(?:rs\.?|INR|rupees?)/i.exec(goal);
  const amount = numberValue(match?.[1] || match?.[2]);
  return amount > 0 ? { amount, currency: 'INR' } : null;
}

function guestCountFromGoal(goal) {
  const match = /\b(\d{1,4})\s+(?:guests?|people|friends|attendees|persons?)\b/i.exec(goal);
  return match ? Number(match[1]) : null;
}

export async function extractEventFromGoal(goal, {
  generateJson = generateAgentJson,
  now = new Date(),
} = {}) {
  const prompt = [
    'Extract event details from the user request. Return exactly one JSON object using these camelCase keys: eventType, date, startTime, endTime, guestCount, hostName, theme, vibe, menu, budget { amount, currency }, location { city, address, maxDistanceKm }.',
    'Use only facts the user supplied. Do not invent dates, times, guest counts, budget amounts, venue names, contact details, or locations.',
    'Set unknown required values to null. Do not ask for times, menu, theme, vibe, or distance; those have defaults.',
    'Resolve relative dates such as "next Saturday" from today in Asia/Kolkata, which is:',
    localDate(now),
    'Convert 12-hour times to 24-hour HH:mm. Default the currency to INR only when the user gave a budget amount but omitted currency. Keep the event date in the local date at its location.',
    'Do not return snake_case keys, planning steps, agent assignments, or a venue search.',
    `User request:\n${goal}`,
  ].join('\n');
  const extracted = await generateJson('EventIntake', prompt, eventExtractionSchema);
  const budgetFallback = budgetFromGoal(goal);
  const facts = {
    ...extracted,
    guestCount: extracted.guestCount ?? guestCountFromGoal(goal),
    budget: {
      amount: extracted.budget.amount ?? budgetFallback?.amount ?? null,
      currency: extracted.budget.currency || budgetFallback?.currency || null,
    },
  };
  const missingFields = [
    !facts.eventType && 'eventType',
    !facts.date && 'date',
    !facts.guestCount && 'guestCount',
    !facts.budget.amount && 'budget.amount',
    !facts.location.city && 'location.city',
  ].filter(Boolean);

  if (missingFields.length) {
    return {
      needsClarification: true,
      field: missingFields.join(','),
      question: clarificationFor(missingFields),
    };
  }

  const parsed = eventIntakeSchema.safeParse({
    ...facts,
    hostName: facts.hostName || undefined,
    budget: {
      amount: facts.budget.amount,
      currency: facts.budget.currency || 'INR',
    },
    location: {
      city: facts.location.city || undefined,
      address: facts.location.address || undefined,
      maxDistanceKm: facts.location.maxDistanceKm || 15,
    },
    menu: facts.menu.length ? facts.menu : ['Vegetarian'],
    startTime: facts.startTime || undefined,
    endTime: facts.endTime || undefined,
    contactPreferences: { allowEmail: false, allowWhatsApp: false },
    userContacts: [],
  });
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const field = firstIssue.path.join('.');
    return {
      needsClarification: true,
      field,
      question: clarificationFor(field),
    };
  }

  return { intake: parsed.data };
}
