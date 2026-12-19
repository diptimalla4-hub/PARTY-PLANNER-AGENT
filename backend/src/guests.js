import { randomBytes, randomUUID } from 'node:crypto';
import { parse as parseCsv } from 'csv-parse/sync';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { z } from 'zod';

const MAX_IMPORT_BYTES = 1024 * 1024;
const guestShape = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.preprocess(
    (value) => typeof value === 'string' && !value.trim() ? undefined : value,
    z.string().trim().email().max(254).transform((value) => value.toLocaleLowerCase()).optional(),
  ),
  phone: z.preprocess(
    (value) => typeof value === 'string' && !value.trim() ? undefined : value,
    z.string().trim().max(40).transform((value, context) => {
      const parsed = parsePhoneNumberFromString(value, 'IN');
      if (!parsed?.isValid()) {
        context.addIssue({ code: 'custom', message: 'Enter a valid phone number; numbers without a country code use India (+91).' });
        return z.NEVER;
      }
      return parsed.number;
    }).optional(),
  ),
  group: z.preprocess(
    (value) => typeof value === 'string' && !value.trim() ? '' : value,
    z.string().trim().max(80).default(''),
  ),
  dietary: z.preprocess(
    (value) => typeof value === 'string' && !value.trim() ? '' : value,
    z.string().trim().max(300).default(''),
  ),
  plusOnes: z.preprocess(
    (value) => value === '' || value == null ? 0 : value,
    z.coerce.number().int().min(0).max(20),
  ),
}).strict();

const guestFields = guestShape.refine((guest) => Boolean(guest.email || guest.phone), {
  message: 'Provide an email address or phone number.',
  path: ['email'],
});

export const guestInputSchema = guestFields;
export const guestPatchSchema = guestShape.partial().refine((value) => Object.keys(value).length > 0, {
  message: 'Provide at least one guest field to update.',
});
export const guestListSchema = z.array(guestFields).min(1).max(500);

function httpError(status, message, details) {
  const error = new Error(message);
  error.status = status;
  if (details) error.details = details;
  return error;
}

function randomToken() {
  return randomBytes(32).toString('base64url');
}

function normalizeHeader(value) {
  const key = value.trim().toLocaleLowerCase().replace(/[^a-z0-9]/g, '');
  const aliases = {
    fullname: 'name',
    guestname: 'name',
    mail: 'email',
    phonenumber: 'phone',
    mobile: 'phone',
    mobilephone: 'phone',
    dietaryrequirements: 'dietary',
    plusones: 'plusOnes',
    additionalguests: 'plusOnes',
  };
  return aliases[key] || key;
}

function pickGuestFields(row) {
  const accepted = new Set(['name', 'email', 'phone', 'group', 'dietary', 'plusOnes']);
  const result = {};
  for (const [key, value] of Object.entries(row)) {
    const field = normalizeHeader(key);
    if (accepted.has(field)) result[field] = value;
  }
  return result;
}

function unescapeVcard(value) {
  return value
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function parseVcard(content) {
  const unfolded = content.replace(/\r?\n[ \t]/g, '');
  const cards = unfolded.split(/BEGIN:VCARD/i).slice(1);
  return cards.map((card) => {
    const fields = {};
    for (const line of card.split(/\r?\n/)) {
      const separator = line.indexOf(':');
      if (separator < 0) continue;
      const header = line.slice(0, separator).split(';')[0].split('.').pop().toLocaleUpperCase();
      const value = unescapeVcard(line.slice(separator + 1));
      if (header === 'FN') fields.name = value;
      else if (header === 'N' && !fields.name) {
        const [family = '', given = ''] = value.split(';');
        fields.name = `${given} ${family}`.trim();
      } else if (header === 'EMAIL') fields.email = value;
      else if (header === 'TEL') fields.phone = value.replace(/^tel:/i, '');
      else if (header === 'ORG') fields.group = value.split(';')[0];
      else if (header === 'CATEGORIES') fields.group = value;
      else if (header === 'NOTE') fields.dietary = value;
      else if (header === 'X-PLUSONES') fields.plusOnes = value;
    }
    return pickGuestFields(fields);
  }).filter((guest) => Object.values(guest).some((value) => value !== ''));
}

export function parseGuestImport(file) {
  if (!file || !Buffer.isBuffer(file.buffer)) throw httpError(400, 'Upload a .csv or .vcf file in the "file" field.');
  if (file.size > MAX_IMPORT_BYTES || file.buffer.length > MAX_IMPORT_BYTES) {
    throw httpError(413, 'Guest import files must be no larger than 1 MB.');
  }
  const extension = file.originalname?.split('.').pop()?.toLocaleLowerCase();
  const content = file.buffer.toString('utf8');
  if (extension === 'csv') {
    try {
      return parseCsv(content, { columns: true, skip_empty_lines: true, trim: true, bom: true })
        .map(pickGuestFields);
    } catch (error) {
      throw httpError(400, `Could not parse CSV: ${error.message}`);
    }
  }
  if (extension === 'vcf') return parseVcard(content);
  throw httpError(400, 'Only .csv and .vcf guest imports are supported.');
}

function normalizeGuestList(input) {
  const parsed = guestListSchema.safeParse(input);
  if (!parsed.success) {
    throw httpError(400, 'Invalid guest list.', parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    })));
  }
  return parsed.data;
}

function createGuestRecord(guest) {
  const timestamp = new Date().toISOString();
  return {
    id: randomUUID(),
    ...guest,
    optedOut: false,
    rsvpToken: randomToken(),
    inviteToken: randomToken(),
    optOutToken: randomToken(),
    rsvp: {
      response: null,
      plusOnes: 0,
      dietary: guest.dietary,
      note: '',
      updatedAt: null,
    },
    invitationStatus: 'queued',
    createdAt: timestamp,
  };
}

function duplicateReason(guest, guests) {
  if (guest.email && guests.some((existing) => existing.email === guest.email)) return 'email';
  if (guest.phone && guests.some((existing) => existing.phone === guest.phone)) return 'phone';
  return null;
}

function publicGuest(guest) {
  const { rsvpToken: _rsvpToken, inviteToken: _inviteToken, optOutToken: _optOutToken, ...visible } = guest;
  return visible;
}

export async function addGuests(eventId, input, { store } = {}) {
  const event = await store.getEvent(eventId);
  if (!event) throw httpError(404, 'Event was not found.');
  const guests = normalizeGuestList(input);
  const added = [];
  const duplicates = [];
  const currentGuests = [...(event.guests || [])];
  for (const guest of guests) {
    const reason = duplicateReason(guest, currentGuests);
    if (reason) {
      duplicates.push({ name: guest.name, reason });
      continue;
    }
    const record = createGuestRecord(guest);
    currentGuests.push(record);
    added.push(record);
  }
  await store.updateEvent(eventId, (current) => ({ ...current, guests: currentGuests }));
  return { added: added.map(publicGuest), duplicates };
}

export async function listGuests(eventId, { store } = {}) {
  const event = await store.getEvent(eventId);
  if (!event) throw httpError(404, 'Event was not found.');
  return (event.guests || []).map(publicGuest);
}

export async function updateGuest(eventId, guestId, input, { store } = {}) {
  const event = await store.getEvent(eventId);
  if (!event) throw httpError(404, 'Event was not found.');
  const parsed = guestPatchSchema.safeParse(input);
  if (!parsed.success) {
    throw httpError(400, 'Invalid guest update.', parsed.error.issues.map((issue) => ({
      field: issue.path.join('.') || 'body',
      message: issue.message,
    })));
  }
  const guests = event.guests || [];
  const index = guests.findIndex((guest) => guest.id === guestId);
  if (index < 0) throw httpError(404, 'Guest was not found.');
  const updated = { ...guests[index], ...parsed.data };
  const conflict = duplicateReason(updated, guests.filter((guest) => guest.id !== guestId));
  if (conflict) throw httpError(409, `Another guest already uses this ${conflict}.`);
  const nextGuests = [...guests];
  nextGuests[index] = updated;
  await store.updateEvent(eventId, (current) => ({ ...current, guests: nextGuests }));
  return publicGuest(updated);
}

export async function deleteGuest(eventId, guestId, { store } = {}) {
  const event = await store.getEvent(eventId);
  if (!event) throw httpError(404, 'Event was not found.');
  const guests = event.guests || [];
  if (!guests.some((guest) => guest.id === guestId)) throw httpError(404, 'Guest was not found.');
  await store.updateEvent(eventId, (current) => ({
    ...current,
    guests: (current.guests || []).filter((guest) => guest.id !== guestId),
  }));
  return { deleted: true, guestId };
}

export async function findGuestByToken(token, { store, field = 'rsvpToken' } = {}) {
  const events = await store.getAllEvents();
  for (const event of events) {
    const guest = (event.guests || []).find((item) => item[field] === token);
    if (guest) return { event, guest };
  }
  return null;
}

export async function updateGuestById(eventId, guestId, update, { store } = {}) {
  let updatedGuest = null;
  const event = await store.updateEvent(eventId, (current) => {
    const guests = current.guests || [];
    updatedGuest = guests.find((guest) => guest.id === guestId) || null;
    if (!updatedGuest) return current;
    const nextGuests = guests.map((guest) => guest.id === guestId ? { ...guest, ...update } : guest);
    updatedGuest = nextGuests.find((guest) => guest.id === guestId);
    return { ...current, guests: nextGuests };
  });
  if (!event || !updatedGuest) throw httpError(404, 'Guest was not found.');
  return updatedGuest;
}
