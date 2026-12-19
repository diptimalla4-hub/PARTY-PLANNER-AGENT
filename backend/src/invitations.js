import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { generateAgentJson } from '../agent.js';
import { findGuestByToken, updateGuestById } from './guests.js';
import { readPosterPng } from './posters.js';

const CONFIRMATION_TTL_MS = 10 * 60 * 1000;
const MAX_DAILY_EMAILS = 300;
const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const eventLocks = new Map();
const FONT_PAIRS = {
  'Playfair Display + Lato': { heading: '"Playfair Display", Georgia, serif', body: 'Lato, Arial, sans-serif' },
  'Lora + Inter': { heading: 'Lora, Georgia, serif', body: 'Inter, Arial, sans-serif' },
  'Cormorant Garamond + Montserrat': { heading: '"Cormorant Garamond", Georgia, serif', body: 'Montserrat, Arial, sans-serif' },
  'DM Serif Display + DM Sans': { heading: '"DM Serif Display", Georgia, serif', body: '"DM Sans", Arial, sans-serif' },
  'Poppins + Open Sans': { heading: 'Poppins, Arial, sans-serif', body: '"Open Sans", Arial, sans-serif' },
};
const DEFAULT_FONT_PAIR = 'Lora + Inter';
const designSchema = z.object({
  palette: z.object({
    bg: z.string().max(32),
    primary: z.string().max(32),
    accent: z.string().max(32),
    text: z.string().max(32),
  }).strict(),
  fontPair: z.string().max(100),
  emoji: z.string().max(24).optional(),
  motif: z.string().max(80).optional(),
  tagline: z.string().trim().min(1).max(160),
  tone: z.string().trim().min(1).max(80),
  headline: z.string().trim().min(1).max(120),
}).strict();

export const invitationCreateSchema = z.object({
  venueId: z.string().uuid().optional(),
  hostName: z.string().trim().min(1).max(120).optional(),
  dressNote: z.string().trim().max(240).optional(),
}).strict();
export const invitationFeedbackSchema = z.object({
  feedback: z.string().trim().min(1).max(500),
}).strict();
export const invitationApprovalSchema = z.object({
  designId: z.string().uuid(),
  approved: z.literal(true),
}).strict();
export const invitationSendSchema = z.object({
  designId: z.string().uuid(),
  confirm: z.literal(true),
  confirmationCode: z.string().min(12).max(128),
  channels: z.array(z.enum(['email', 'whatsapp'])).min(1).default(['email']),
}).strict();

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeColor(value, fallback) {
  return /^#[0-9a-f]{6}$/i.test(value || '') ? value.toUpperCase() : fallback;
}

function luminance(color) {
  const channels = color.slice(1).match(/.{2}/g).map((part) => parseInt(part, 16) / 255)
    .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function contrastRatio(first, second) {
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

function accessibleColor(color, background, fallback) {
  const value = safeColor(color, fallback);
  if (contrastRatio(value, background) >= 4.5) return value;
  const dark = '#111827';
  const light = '#FFFFFF';
  return contrastRatio(dark, background) >= contrastRatio(light, background) ? dark : light;
}

export function normalizeDesign(input) {
  const parsed = designSchema.parse(input);
  const bg = safeColor(parsed.palette.bg, '#FFF9F0');
  const fallbackPalette = { bg, primary: '#315B4B', accent: '#A33B52', text: '#202820' };
  const palette = {
    bg,
    primary: accessibleColor(parsed.palette.primary, bg, fallbackPalette.primary),
    accent: accessibleColor(parsed.palette.accent, bg, fallbackPalette.accent),
    text: accessibleColor(parsed.palette.text, bg, fallbackPalette.text),
  };
  const fontPair = Object.hasOwn(FONT_PAIRS, parsed.fontPair) ? parsed.fontPair : DEFAULT_FONT_PAIR;
  return {
    palette,
    fontPair,
    emoji: parsed.emoji || '✨',
    motif: parsed.motif || parsed.emoji || 'Celebration',
    tagline: parsed.tagline,
    tone: parsed.tone,
    headline: parsed.headline,
  };
}

function baseUrl(value = process.env.PUBLIC_BASE_URL) {
  const candidate = value?.trim() || 'http://localhost:3001';
  try {
    const url = new URL(candidate);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
    return url.toString().replace(/\/$/, '');
  } catch {
    throw httpError(500, 'PUBLIC_BASE_URL must be an HTTP or HTTPS URL.');
  }
}

function selectedVenue(event, venueId) {
  const id = venueId || event.selectedVenueId;
  const venue = (event.venueResults?.all || []).find((item) => item.venueId === id);
  if (!venue) throw httpError(422, 'Discover venues and select one before designing the invitation.');
  const location = event.venueResults?.geocodedLocation;
  const lat = Number.isFinite(venue.lat) ? venue.lat : location?.lat;
  const lng = Number.isFinite(venue.lng) ? venue.lng : location?.lng;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw httpError(422, 'The selected venue is missing OpenStreetMap coordinates; choose a venue with a mapped location.');
  }
  const address = venue.address || event.location.address || event.location.city || 'Address to be confirmed';
  return {
    venueId: id,
    name: venue.name,
    address,
    lat,
    lng,
    mapUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`,
  };
}

function designPrompt(event, venue, feedback) {
  return [
    'Create design tokens for a party invitation. Return a strict JSON object only; never return HTML, CSS, scripts, or markup.',
    `Event type: ${event.eventType}. Theme: ${event.theme || 'not specified'}. Vibe: ${event.vibe || 'not specified'}.`,
    `Date: ${event.date}. Time: ${event.startTime}-${event.endTime}. Venue: ${venue.name}, ${venue.address}.`,
    `Choose palette colors as #RRGGBB hex values. Choose fontPair exactly from: ${Object.keys(FONT_PAIRS).join('; ')}.`,
    'Return exactly {palette:{bg,primary,accent,text},fontPair,emoji,motif,tagline,tone,headline}. All text fields are plain text.',
    feedback ? `Design feedback to incorporate: ${feedback}` : '',
  ].filter(Boolean).join('\n');
}

function buildPreviewModel(event, design) {
  const venue = design.venueSnapshot;
  return {
    event,
    design: { ...design, tokens: normalizeDesign(design.tokens) },
    venue,
  };
}

function linksForGuest(guest, root) {
  const inviteUrl = guest?.inviteToken ? `${root}/invite/${encodeURIComponent(guest.inviteToken)}` : `${root}/invite/preview`;
  const rsvpBase = guest?.rsvpToken ? `${root}/api/rsvp/${encodeURIComponent(guest.rsvpToken)}` : `${root}/api/rsvp/preview`;
  const optOutUrl = guest?.optOutToken ? `${root}/api/optout/${encodeURIComponent(guest.optOutToken)}` : `${root}/api/optout/preview`;
  return { inviteUrl, rsvpBase, optOutUrl };
}

export function renderInvitationHtml({ event, design, guest, publicBaseUrl = baseUrl() }) {
  const root = baseUrl(publicBaseUrl);
  const { tokens, venueSnapshot } = design;
  const palette = tokens.palette;
  const fonts = FONT_PAIRS[tokens.fontPair] || FONT_PAIRS[DEFAULT_FONT_PAIR];
  const values = {
    eventName: escapeHtml(event.eventType),
    theme: escapeHtml(event.theme || event.eventType),
    date: escapeHtml(event.date),
    startTime: escapeHtml(event.startTime),
    endTime: escapeHtml(event.endTime),
    venueName: escapeHtml(venueSnapshot.name),
    venueAddress: escapeHtml(venueSnapshot.address),
    mapUrl: escapeHtml(venueSnapshot.mapUrl),
    dressNote: escapeHtml(design.dressNote || event.vibe || 'Come as you are.'),
    menuNote: escapeHtml(design.menuNote || event.menu.join(', ') || 'Menu to be confirmed.'),
    hostName: escapeHtml(design.hostName || event.hostName || 'Your host'),
    guestName: escapeHtml(guest?.name || 'Guest'),
    headline: escapeHtml(tokens.headline),
    tagline: escapeHtml(tokens.tagline),
    motif: escapeHtml(tokens.motif),
  };
  const { inviteUrl, rsvpBase, optOutUrl } = linksForGuest(guest, root);
  const safeInviteUrl = escapeHtml(inviteUrl);
  const buttons = ['yes', 'no', 'maybe'].map((response) =>
    `<a href="${escapeHtml(`${rsvpBase}?response=${response}`)}" style="display:inline-block;background:${palette.primary};color:${palette.bg};padding:12px 18px;margin:4px;border-radius:6px;text-decoration:none;font-weight:bold;">${response === 'yes' ? 'Yes, I’m in' : response === 'no' ? 'Sorry, can’t make it' : 'Maybe'}</a>`,
  ).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${values.eventName}</title></head>
<body style="margin:0;padding:0;background:${palette.bg};color:${palette.text};font-family:${fonts.body};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${palette.bg};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:${palette.bg};border:1px solid ${palette.accent};border-radius:12px;overflow:hidden;">
<tr><td align="center" style="padding:36px 24px 18px;background:${palette.primary};color:${palette.bg};font-family:${fonts.heading};">
<div style="font-size:30px;line-height:1.2;">${values.motif}</div><h1 style="margin:12px 0;font-size:30px;line-height:1.2;">${values.headline}</h1><p style="margin:0;font-size:16px;">${values.tagline}</p></td></tr>
<tr><td style="padding:24px;font-family:${fonts.body};font-size:16px;line-height:1.6;color:${palette.text};">
<p>Dear ${values.guestName},</p><p>You’re invited to ${values.eventName}: ${values.theme}.</p>
<p><strong>Date:</strong> ${values.date}<br><strong>Time:</strong> ${values.startTime}–${values.endTime}</p>
<p><strong>Venue:</strong> ${values.venueName}<br><strong>Address:</strong> ${values.venueAddress}<br><a href="${values.mapUrl}" style="color:${palette.primary};">Open venue map</a></p>
<p><strong>Dress / vibe:</strong> ${values.dressNote}<br><strong>Menu:</strong> ${values.menuNote}</p>
<p style="text-align:center;padding:8px 0;">${buttons}</p>
<p>Invitation details: <a href="${safeInviteUrl}" style="color:${palette.primary};">view the invitation page</a></p>
<p>Warmly,<br>${values.hostName}</p>
<hr style="border:0;border-top:1px solid ${palette.accent};margin:24px 0;">
<p style="font-size:12px;color:${palette.text};">Don’t want event updates? <a href="${escapeHtml(optOutUrl)}" style="color:${palette.primary};">Manage your invitation preferences</a>.</p>
</td></tr></table></td></tr></table></body></html>`;
}

export function renderInvitationText({ event, design, guest, publicBaseUrl = baseUrl() }) {
  const root = baseUrl(publicBaseUrl);
  const { inviteUrl, rsvpBase, optOutUrl } = linksForGuest(guest, root);
  const venue = design.venueSnapshot;
  return [
    `Dear ${guest?.name || 'Guest'},`,
    '',
    `You’re invited to ${event.eventType}: ${event.theme || event.eventType}.`,
    `Date: ${event.date}`,
    `Time: ${event.startTime}-${event.endTime}`,
    `Venue: ${venue.name}`,
    `Address: ${venue.address}`,
    `Map: ${venue.mapUrl}`,
    `Dress / vibe: ${design.dressNote || event.vibe || 'Come as you are.'}`,
    `Menu: ${design.menuNote || event.menu.join(', ') || 'Menu to be confirmed.'}`,
    `RSVP Yes: ${rsvpBase}?response=yes`,
    `RSVP No: ${rsvpBase}?response=no`,
    `RSVP Maybe: ${rsvpBase}?response=maybe`,
    `Invitation page: ${inviteUrl}`,
    `Host: ${design.hostName || event.hostName || 'Your host'}`,
    `Opt out: ${optOutUrl}`,
  ].join('\n');
}

async function findEvent(eventId, store) {
  const event = await store.getEvent(eventId);
  if (!event) throw httpError(404, 'Event was not found.');
  return event;
}

async function generateDesign(event, input, {
  store,
  designGenerator = generateAgentJson,
  feedback = '',
} = {}) {
  const venueSnapshot = selectedVenue(event, input.venueId);
  const rawTokens = await designGenerator(
    'Writer',
    designPrompt(event, venueSnapshot, feedback),
    designSchema,
  );
  const design = {
    designId: randomUUID(),
    tokens: normalizeDesign(rawTokens),
    venueId: venueSnapshot.venueId,
    venueSnapshot,
    hostName: input.hostName || event.hostName || 'Your host',
    dressNote: input.dressNote || event.vibe || '',
    menuNote: event.menu.join(', '),
    createdAt: new Date().toISOString(),
    previewedAt: new Date().toISOString(),
    approved: false,
    confirmationCodeHash: null,
    confirmationExpiresAt: null,
  };
  await store.updateEvent(event.id, (current) => ({ ...current, invitationDesign: design }));
  return design;
}

function renderPreview(event, design, publicBaseUrl) {
  const guest = event.guests?.[0] || {
    name: 'Guest',
    inviteToken: null,
    rsvpToken: null,
    optOutToken: null,
  };
  const model = buildPreviewModel(event, design);
  return {
    html: renderInvitationHtml({ ...model, guest, publicBaseUrl }),
    text: renderInvitationText({ ...model, guest, publicBaseUrl }),
  };
}

export async function createInvitation(eventId, input, {
  store,
  designGenerator,
  publicBaseUrl,
} = {}) {
  const event = await findEvent(eventId, store);
  const design = await generateDesign(event, input, { store, designGenerator });
  const preview = renderPreview(event, design, publicBaseUrl);
  return { designId: design.designId, approved: false, tokens: design.tokens, preview };
}

export async function regenerateInvitation(eventId, feedback, options = {}) {
  const event = await findEvent(eventId, options.store);
  const current = event.invitationDesign;
  if (!current) throw httpError(404, 'Create an invitation design before regenerating it.');
  const design = await generateDesign(event, {
    venueId: current.venueId,
    hostName: current.hostName,
    dressNote: current.dressNote,
  }, { ...options, feedback });
  return {
    designId: design.designId,
    approved: false,
    tokens: design.tokens,
    preview: renderPreview(event, design, options.publicBaseUrl),
  };
}

export async function previewInvitation(eventId, {
  store,
  publicBaseUrl,
  now = Date.now(),
} = {}) {
  const event = await findEvent(eventId, store);
  const design = event.invitationDesign;
  if (!design) throw httpError(404, 'Create an invitation design before requesting a preview.');
  const previewedAt = new Date(now).toISOString();
  let confirmationCode = null;
  let confirmationCodeHash = null;
  let confirmationExpiresAt = null;
  if (design.approved) {
    confirmationCode = randomBytes(18).toString('base64url');
    confirmationCodeHash = createHash('sha256').update(confirmationCode).digest('hex');
    confirmationExpiresAt = new Date(now + CONFIRMATION_TTL_MS).toISOString();
  }
  const updatedDesign = { ...design, previewedAt, confirmationCodeHash, confirmationExpiresAt };
  await store.updateEvent(eventId, (current) => ({ ...current, invitationDesign: updatedDesign }));
  return {
    designId: design.designId,
    approved: design.approved,
    confirmationCode,
    expiresAt: confirmationExpiresAt,
    preview: renderPreview(event, updatedDesign, publicBaseUrl),
  };
}

export async function approveInvitation(eventId, input, { store } = {}) {
  const event = await findEvent(eventId, store);
  const design = event.invitationDesign;
  if (!design || design.designId !== input.designId) throw httpError(404, 'Invitation design was not found.');
  if (!design.previewedAt) throw httpError(409, 'Preview the design before approving it.');
  const updated = { ...design, approved: true, approvedAt: new Date().toISOString() };
  await store.updateEvent(eventId, (current) => ({ ...current, invitationDesign: updated }));
  return { designId: updated.designId, approved: true };
}

function confirmationMatches(storedHash, providedCode) {
  if (!storedHash || !providedCode) return false;
  const actual = createHash('sha256').update(providedCode).digest();
  const expected = Buffer.from(storedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function eventLock(eventId, action) {
  const previous = eventLocks.get(eventId) || Promise.resolve();
  const current = previous.catch(() => {}).then(action);
  eventLocks.set(eventId, current);
  return current.finally(() => {
    if (eventLocks.get(eventId) === current) eventLocks.delete(eventId);
  });
}

function invitationUrls(guest, root) {
  return {
    inviteUrl: `${root}/invite/${encodeURIComponent(guest.inviteToken)}`,
    rsvpUrl: `${root}/api/rsvp/${encodeURIComponent(guest.rsvpToken)}`,
    optOutUrl: `${root}/api/optout/${encodeURIComponent(guest.optOutToken)}`,
  };
}

function waLink(guest, event, design, root) {
  if (!guest.phone || guest.optedOut) return null;
  const urls = invitationUrls(guest, root);
  const posterUrl = event.poster?.posterId
    ? `${root}/api/posters/${encodeURIComponent(event.poster.posterId)}.png`
    : '';
  const message = `Hi ${guest.name}, you’re invited to ${event.eventType} on ${event.date} at ${design.venueSnapshot.name}. ${posterUrl ? `View the poster: ${posterUrl}. ` : ''}View your invitation and RSVP: ${urls.inviteUrl}`;
  const digits = guest.phone.replace(/\D/g, '');
  return `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
}

function posterEmailHtml(event, root) {
  if (!event.poster?.posterId) return '';
  const src = escapeHtml(`${root}/api/posters/${encodeURIComponent(event.poster.posterId)}.png`);
  const alt = escapeHtml(`${event.eventType || 'Event'} poster`);
  return `<div style="max-width:600px;margin:0 auto 20px;text-align:center"><img src="${src}" alt="${alt}" width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0"></div>`;
}

function invitationEmailHtml({ event, design, guest, root }) {
  return `${posterEmailHtml(event, root)}${renderInvitationHtml({
    event,
    design,
    guest,
    publicBaseUrl: root,
  })}`;
}

function invitationEmailText({ event, design, guest, root }) {
  const posterUrl = event.poster?.posterId
    ? `\nEvent poster: ${root}/api/posters/${encodeURIComponent(event.poster.posterId)}.png`
    : '';
  return `${renderInvitationText({ event, design, guest, publicBaseUrl: root })}${posterUrl}`;
}

async function sendBrevo({ guest, event, design, root, apiKey, senderEmail, fetchImpl, posterPng }) {
  const urls = invitationUrls(guest, root);
  const htmlContent = invitationEmailHtml({ event, design, guest, root });
  const textContent = invitationEmailText({ event, design, guest, root });
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchImpl(BREVO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'api-key': apiKey, Accept: 'application/json' },
        body: JSON.stringify({
          sender: { email: senderEmail },
          to: [{ email: guest.email, name: guest.name }],
          subject: `${design.tokens.headline} — ${event.eventType}`,
          htmlContent,
          textContent,
          ...(posterPng ? { attachment: [{ name: 'event-poster.png', content: posterPng.toString('base64') }] } : {}),
          headers: { 'List-Unsubscribe': `<${urls.optOutUrl}>` },
        }),
        signal: AbortSignal.timeout(15000),
      });
      const payload = await response.json().catch(() => null);
      if (response.ok) return { messageId: payload?.messageId || null };
      lastError = new Error(`Brevo returned ${response.status}: ${payload?.message || response.statusText}.`);
      if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      break;
    } catch (error) {
      lastError = error;
      if (attempt === 0) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
    }
  }
  throw new Error(`Invitation email could not be sent: ${lastError?.message || 'Unknown provider error'}`);
}

async function sendTwilioWhatsApp({
  guest,
  event,
  design,
  root,
  accountSid,
  apiKeySid,
  apiKeySecret,
  authToken,
  sender,
  contentSid,
  fetchImpl,
  wait,
}) {
  const inviteUrl = `${root}/invite/${encodeURIComponent(guest.inviteToken)}`;
  const posterUrl = event.poster?.posterId
    ? `${root}/api/posters/${encodeURIComponent(event.poster.posterId)}.png`
    : '';
  const to = `whatsapp:${guest.phone.replace(/\s+/g, '')}`;
  const from = sender.startsWith('whatsapp:') ? sender : `whatsapp:${sender}`;
  const params = contentSid
    ? {
        To: to,
        From: from,
        ContentSid: contentSid,
        ContentVariables: JSON.stringify({
          '1': guest.name,
          '2': event.eventType,
          '3': event.date,
          '4': design.venueSnapshot.name,
          '5': posterUrl || inviteUrl,
          '6': inviteUrl,
        }),
      }
    : {
        To: to,
        From: from,
        Body: invitationEmailText({ event, design, guest, root }).slice(0, 1500),
      };
  const body = new URLSearchParams(params);
  const authUser = apiKeySid && apiKeySecret ? apiKeySid : accountSid;
  const authPass = apiKeySid && apiKeySecret ? apiKeySecret : authToken;
  const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${authUser}:${authPass}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body,
        signal: AbortSignal.timeout(15000),
      });
      const payload = await response.json().catch(() => null);
      if (response.ok) return { messageId: payload?.sid || null, status: payload?.status || 'sent' };
      lastError = new Error(`Twilio returned ${response.status}: ${payload?.message || response.statusText}.`);
      if (attempt === 0 && (response.status === 429 || response.status >= 500)) {
        await wait(500);
        continue;
      }
      break;
    } catch (error) {
      lastError = error;
      if (attempt === 0) {
        await wait(500);
        continue;
      }
    }
  }
  throw new Error(`WhatsApp invitation could not be sent: ${lastError?.message || 'Unknown provider error'}`);
}

export async function sendInvitations(eventId, input, {
  store,
  apiKey = process.env.BREVO_API_KEY?.trim(),
  senderEmail = process.env.BREVO_SENDER_EMAIL?.trim(),
  twilioAccountSid = process.env.TWILIO_ACCOUNT_SID?.trim(),
  twilioApiKeySid = process.env.TWILIO_API_KEY_SID?.trim(),
  twilioApiKeySecret = process.env.TWILIO_API_KEY_SECRET?.trim(),
  twilioAuthToken = process.env.TWILIO_AUTH_TOKEN?.trim(),
  twilioWhatsAppFrom = process.env.TWILIO_WHATSAPP_FROM?.trim(),
  twilioWhatsAppContentSid = process.env.TWILIO_WHATSAPP_CONTENT_SID?.trim(),
  publicBaseUrl,
  fetchImpl = fetch,
  now = Date.now,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  batchDelayMs = 250,
  posterReader = readPosterPng,
} = {}) {
  return eventLock(eventId, async () => {
    const event = await findEvent(eventId, store);
    const design = event.invitationDesign;
    if (!design || design.designId !== input.designId) throw httpError(404, 'Invitation design was not found.');
    if (!design.approved) throw httpError(409, 'Approve the invitation design before sending.');
    if (input.confirm !== true) throw httpError(400, 'Explicit confirmation is required.');
    if (!design.previewedAt
      || !confirmationMatches(design.confirmationCodeHash, input.confirmationCode)
      || !design.confirmationExpiresAt
      || Date.parse(design.confirmationExpiresAt) <= now()) {
      throw httpError(403, 'Preview the approved design and use its unexpired confirmation code.');
    }
    if (!event.guests?.length) throw httpError(422, 'Add at least one guest before sending invitations.');

    const root = baseUrl(publicBaseUrl);
    const channels = input.channels || ['email'];
    const emailRequested = channels.includes('email');
    const whatsappRequested = channels.includes('whatsapp');
    const emailEnabled = Boolean(emailRequested && apiKey && senderEmail && event.contactPreferences?.allowEmail);
    const twilioHasAuth = Boolean((twilioApiKeySid && twilioApiKeySecret) || twilioAuthToken);
    const twilioConfigured = Boolean(twilioAccountSid && twilioHasAuth && twilioWhatsAppFrom);
    const whatsappEnabled = Boolean(whatsappRequested && twilioConfigured && event.contactPreferences?.allowWhatsApp);
    const posterPng = emailEnabled && event.poster?.posterId
      ? await posterReader(event.poster.posterId)
      : null;
    await store.updateEvent(eventId, (current) => ({
      ...current,
      invitationDesign: { ...current.invitationDesign, confirmationCodeHash: null, confirmationExpiresAt: null },
    }));

    const log = await store.getInviteLog();
    const today = new Date(now()).toISOString().slice(0, 10);
    const todaysAttempts = log.filter((entry) =>
      (entry.channel || 'email') === 'email'
      && entry.time?.slice(0, 10) === today
      && ['sent', 'failed'].includes(entry.status),
    ).length;
    const emailGuests = event.guests.filter((guest) => guest.email && !guest.optedOut);
    if (emailEnabled && todaysAttempts + emailGuests.length > MAX_DAILY_EMAILS) {
      throw httpError(429, 'Sending these invitations would exceed the 300-email daily limit.');
    }

    const deliveries = [];
    for (let index = 0; index < event.guests.length; index += 1) {
      const guest = event.guests[index];
      const whatsappUrl = waLink(guest, event, design, root);
      if (guest.optedOut) {
        deliveries.push({ guestId: guest.id, name: guest.name, status: 'skipped_opted_out', whatsappUrl: null });
        continue;
      }
      const subject = `${design.tokens.headline} — ${event.eventType}`;
      const draft = guest.email ? {
        to: guest.email,
        subject,
        html: invitationEmailHtml({ event, design, guest, root }),
        text: invitationEmailText({ event, design, guest, root }),
      } : null;
      const channelStatuses = {};
      let sentCount = 0;
      let failedCount = 0;
      let attempted = false;
      const errors = [];

      if (emailRequested) {
        if (!guest.email) {
          channelStatuses.email = 'skipped_no_email';
        } else if (!emailEnabled) {
          channelStatuses.email = 'not_sent';
        } else {
          attempted = true;
          await updateGuestById(eventId, guest.id, { invitationStatus: 'queued' }, { store });
          try {
            const receipt = await sendBrevo({
              guest,
              event,
              design,
              root,
              apiKey,
              senderEmail,
              fetchImpl,
              posterPng,
            });
            const time = new Date(now()).toISOString();
            channelStatuses.email = 'sent';
            sentCount += 1;
            await updateGuestById(eventId, guest.id, { invitationStatus: 'sent' }, { store });
            await store.appendInviteLog({
              eventId,
              guestId: guest.id,
              channel: 'email',
              to: guest.email,
              subject,
              time,
              status: 'sent',
              providerMessageId: receipt.messageId,
            });
          } catch (error) {
            const time = new Date(now()).toISOString();
            channelStatuses.email = 'failed';
            failedCount += 1;
            errors.push(error.message);
            await updateGuestById(eventId, guest.id, { invitationStatus: 'failed' }, { store });
            await store.appendInviteLog({
              eventId,
              guestId: guest.id,
              channel: 'email',
              to: guest.email,
              subject,
              time,
              status: 'failed',
            });
          }
        }
      }

      if (whatsappRequested) {
        if (!guest.phone) {
          channelStatuses.whatsapp = 'skipped_no_phone';
        } else if (!whatsappEnabled) {
          channelStatuses.whatsapp = 'not_sent';
        } else {
          attempted = true;
          await updateGuestById(eventId, guest.id, { whatsappInvitationStatus: 'queued' }, { store });
          try {
            const receipt = await sendTwilioWhatsApp({
              guest,
              event,
              design,
              root,
              accountSid: twilioAccountSid,
              apiKeySid: twilioApiKeySid,
              apiKeySecret: twilioApiKeySecret,
              authToken: twilioAuthToken,
              sender: twilioWhatsAppFrom,
              contentSid: twilioWhatsAppContentSid,
              fetchImpl,
              wait,
            });
            const time = new Date(now()).toISOString();
            channelStatuses.whatsapp = 'sent';
            sentCount += 1;
            await updateGuestById(eventId, guest.id, { whatsappInvitationStatus: 'sent' }, { store });
            await store.appendInviteLog({
              eventId,
              guestId: guest.id,
              channel: 'whatsapp',
              subject,
              time,
              status: 'sent',
              providerMessageId: receipt.messageId,
            });
          } catch (error) {
            const time = new Date(now()).toISOString();
            channelStatuses.whatsapp = 'failed';
            failedCount += 1;
            errors.push(error.message);
            await updateGuestById(eventId, guest.id, { whatsappInvitationStatus: 'failed' }, { store });
            await store.appendInviteLog({
              eventId,
              guestId: guest.id,
              channel: 'whatsapp',
              subject,
              time,
              status: 'failed',
            });
          }
        }
      }

      const emailBlocked = emailRequested && guest.email && !emailEnabled;
      const whatsappBlocked = whatsappRequested && guest.phone && !whatsappEnabled;
      const status = sentCount && failedCount ? 'partial'
        : sentCount ? 'sent'
          : attempted ? 'failed'
            : emailBlocked || whatsappBlocked ? 'not_sent'
              : emailRequested && !guest.email && !whatsappRequested ? 'skipped_no_email'
                : whatsappRequested && !guest.phone && !emailRequested ? 'skipped_no_phone'
                  : 'not_sent';
      deliveries.push({
        guestId: guest.id,
        name: guest.name,
        status,
        ...(Object.keys(channelStatuses).length ? { channels: channelStatuses } : {}),
        ...(status === 'not_sent' && emailRequested && guest.email && !emailEnabled
          ? {
            reason: !event.contactPreferences?.allowEmail
              ? 'Email consent is disabled for this event.'
              : 'Brevo is not configured; this is a dry run.',
          }
          : {}),
        ...(status === 'not_sent' && whatsappRequested && guest.phone && !whatsappEnabled
          ? {
            reason: !event.contactPreferences?.allowWhatsApp
              ? 'WhatsApp consent is disabled for this event.'
              : 'Twilio WhatsApp is not configured; this is a dry run.',
          }
          : {}),
        ...(draft ? { draft } : {}),
        ...(errors.length ? { errors } : {}),
        whatsappUrl,
      });
      if (attempted && index < event.guests.length - 1) await wait(batchDelayMs);
    }

    return {
      dryRun: !emailEnabled && !whatsappEnabled,
      designId: design.designId,
      deliveries,
      whatsappLinks: event.guests.map((guest) => ({
        guestId: guest.id,
        url: waLink(guest, event, design, root),
      })).filter((item) => item.url),
    };
  });
}

export async function publicInvitation(token, { store, publicBaseUrl } = {}) {
  const found = await findGuestByToken(token, { store, field: 'inviteToken' });
  if (!found?.event.invitationDesign?.approved || found.guest.optedOut) return null;
  return renderInvitationHtml({
    event: found.event,
    design: found.event.invitationDesign,
    guest: found.guest,
    publicBaseUrl,
  });
}

export async function optOutGuest(token, { store } = {}) {
  const found = await findGuestByToken(token, { store, field: 'optOutToken' });
  if (!found) throw httpError(404, 'Opt-out token was not found.');
  await updateGuestById(found.event.id, found.guest.id, {
    optedOut: true,
    invitationStatus: 'opted_out',
  }, { store });
  return { optedOut: true };
}

export function renderOptOutPage(token, publicBaseUrl = baseUrl()) {
  const action = escapeHtml(`${baseUrl(publicBaseUrl)}/api/optout/${encodeURIComponent(token)}`);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Invitation preferences</title><body><main><h1>Invitation preferences</h1><p>Confirm that you no longer want event invitation emails.</p><form method="post" action="${action}"><button type="submit">Confirm opt out</button></form></main></body></html>`;
}

export function renderRsvpForm(token, { name = 'Guest', response = 'maybe' } = {}) {
  const action = escapeHtml(`/api/rsvp/${encodeURIComponent(token)}`);
  const safeName = escapeHtml(name);
  const options = ['yes', 'no', 'maybe'].map((value) =>
    `<label><input type="radio" name="response" value="${value}"${response === value ? ' checked' : ''}> ${value}</label>`,
  ).join(' ');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RSVP</title><body><main><h1>RSVP for ${safeName}</h1><form method="post" action="${action}"><fieldset><legend>Your response</legend>${options}</fieldset><label>Additional guests <input name="plusOnes" type="number" min="0" max="20" value="0"></label><label>Dietary needs <input name="dietary" maxlength="300"></label><label>Note <textarea name="note" maxlength="1000"></textarea></label><button type="submit">Save RSVP</button></form></main></body></html>`;
}
