import { z } from 'zod';

const timeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour time such as 17:00.');
function localDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

const dateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date in YYYY-MM-DD format.')
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
  }, 'Enter a real calendar date.')
  .refine((value) => value > localDate(), 'Event date must be in the future.');

const contactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().min(7).max(30).optional(),
  email: z.string().trim().email().optional(),
  note: z.string().trim().max(500).optional(),
}).strict();

export const eventIntakeSchema = z.object({
  eventType: z.string().trim().min(2).max(100),
  date: dateSchema,
  startTime: timeSchema.default('18:00'),
  endTime: timeSchema.default('21:00'),
  guestCount: z.number().int().min(1).max(10000),
  hostName: z.string().trim().min(1).max(120).optional(),
  theme: z.string().trim().max(200).default(''),
  vibe: z.string().trim().max(200).default(''),
  menu: z.array(z.string().trim().min(1).max(200)).max(50).default(['Vegetarian']),
  budget: z.object({
    amount: z.number().positive(),
    currency: z.string().trim().regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter uppercase code.').default('INR'),
    breakdown: z.record(z.string(), z.number().nonnegative()).optional(),
  }).strict(),
  location: z.object({
    city: z.string().trim().min(1).max(150).optional(),
    address: z.string().trim().min(1).max(300).optional(),
    maxDistanceKm: z.number().positive().max(500).default(15),
  }).strict().refine(({ city, address }) => Boolean(city || address), {
    message: 'Provide a city or address.',
    path: ['city'],
  }),
  contactPreferences: z.object({
    allowEmail: z.boolean().default(false),
    allowWhatsApp: z.boolean().default(false),
  }).default({}),
  userContacts: z.array(contactSchema).max(100).default([]),
}).strict().refine(({ startTime, endTime }) => startTime < endTime, {
  message: 'End time must be later than start time.',
  path: ['endTime'],
});

export function formatZodError(error) {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || 'body',
    message: issue.message,
  }));
}
