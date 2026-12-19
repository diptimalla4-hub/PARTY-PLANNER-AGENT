import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { z } from 'zod';
import { chatWithPartyPlanner, planParty } from './agent.js';
import { extractEventFromGoal } from './src/eventExtraction.js';
import { createVenueOutreach, approveAndSendOutreach } from './src/outreach.js';
import { eventIntakeSchema, formatZodError } from './src/intake.js';
import { geocodeLocation } from './src/geocode.js';
import { discoverVenues } from './src/venueSearch.js';
import { eventStore } from './src/store.js';
import { addGuests, deleteGuest, listGuests, parseGuestImport, updateGuest } from './src/guests.js';
import {
  approveInvitation,
  createInvitation,
  invitationApprovalSchema,
  invitationCreateSchema,
  invitationFeedbackSchema,
  invitationSendSchema,
  optOutGuest,
  previewInvitation,
  publicInvitation,
  regenerateInvitation,
  renderOptOutPage,
  sendInvitations,
} from './src/invitations.js';
import { getEventRsvpSummary, getRsvp, renderRsvpHtml, submitRsvp } from './src/rsvp.js';
import { createVoiceAssistant } from './src/voice.js';
import {
  createPoster,
  findPoster,
  posterRequestSchema,
  posterSelectionSchema,
  readPosterJpeg,
  readPosterPng,
  selectPosterVariant,
} from './src/posters.js';

const port = Number(process.env.PORT) || 3001;
const demoMode = process.env.DEMO_MODE?.trim().toLowerCase() === 'true';
const hasEnv = (...names) => names.every((name) => Boolean(process.env[name]?.trim()));
function featureFlags(store) {
  return {
    gemini: hasEnv('GEMINI_API_KEY') || demoMode,
    venueSearch: hasEnv('GOOGLE_PLACES_API_KEY') || demoMode,
    invitationEmail: hasEnv('BREVO_API_KEY', 'BREVO_SENDER_EMAIL') && !demoMode,
    whatsapp: hasEnv('TWILIO_ACCOUNT_SID', 'TWILIO_WHATSAPP_FROM')
      && (hasEnv('TWILIO_API_KEY_SID', 'TWILIO_API_KEY_SECRET') || hasEnv('TWILIO_AUTH_TOKEN'))
      && !demoMode,
    posterGeneration: hasEnv('GEMINI_API_KEY') || demoMode,
    stockPosterImages: (hasEnv('PEXELS_API_KEY') || hasEnv('UNSPLASH_ACCESS_KEY')) && !demoMode,
    persistentStore: store.mode === 'supabase' && store.isConfigured === true,
    demoMode,
  };
}
const goalSchema = z.object({
  goal: z.string().trim().min(10, 'Describe your party in at least 10 characters.').max(2000, 'Keep the description under 2,000 characters.').optional(),
  clarification: z.string().trim().min(1).max(500).optional(),
  clarifications: z.array(z.object({
    question: z.string().trim().min(1).max(300),
    answer: z.string().trim().min(1).max(500),
  }).strict()).max(2).optional(),
  eventId: z.string().uuid().optional(),
  venueId: z.string().uuid().optional(),
  contactPreferences: z.object({
    allowEmail: z.boolean().default(false),
    allowWhatsApp: z.boolean().default(false),
  }).strict().optional(),
}).strict().refine(
  ({ goal, eventId, venueId }) => Boolean(goal) || Boolean(eventId && venueId),
  { message: 'Provide a goal or both eventId and venueId.' },
).refine(
  ({ eventId, venueId }) => Boolean(eventId) === Boolean(venueId),
  { message: 'eventId and venueId must be provided together.' },
);
const chatSchema = z.object({
  message: z.string().trim().min(1, 'Enter a message.').max(2000, 'Keep messages under 2,000 characters.'),
  history: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().trim().min(1).max(2000),
  }).strict()).max(20).default([]),
}).strict();
const approvalSchema = z.object({ approved: z.literal(true) }).strict();
const eventIdSchema = z.string().uuid();
const guestIdSchema = z.string().uuid();
const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{20,100}$/);
const voiceSessionSchema = z.object({ eventId: z.string().uuid().optional() }).strict();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!/\.(csv|vcf)$/i.test(file.originalname)) {
      const error = new Error('Only .csv and .vcf guest imports are supported.');
      error.status = 400;
      callback(error);
      return;
    }
    callback(null, true);
  },
});
function isDevLimiterBypass() {
  return process.env.NODE_ENV === 'development' && process.env.RATE_LIMIT_STRICT !== 'true';
}

function isReadOnlyExempt(req) {
  if (req.method !== 'GET') return false;
  const path = req.path || '';
  return path === '/health'
    || /^\/events\/[^/]+\/(?:status|guests|rsvps|invitations\/preview)$/.test(path)
    || /^\/posters\/[^/]+\.(?:png|jpe?g)$/.test(path);
}

function eventScopedKey(req) {
  const ip = ipKeyGenerator(req.ip || '127.0.0.1');
  const eventId = req.params?.id || req.body?.eventId || 'global';
  return `${ip}:${eventId}`;
}

function makeLimiter({
  name,
  windowMs,
  limit,
  keyGenerator,
  skip = () => isDevLimiterBypass(),
  message,
}) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    ...(keyGenerator ? { keyGenerator } : {}),
    skip,
    handler: (req, res) => {
      const resetMs = req.rateLimit?.resetTime instanceof Date
        ? req.rateLimit.resetTime.getTime()
        : Date.now() + windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((resetMs - Date.now()) / 1000));
      const count = req.rateLimit?.used ?? req.rateLimit?.totalHits ?? 'unknown';
      console.warn(`[rate-limit] limiter=${name} route=${req.method} ${req.originalUrl} count=${count} retryAfter=${retryAfterSeconds}s`);
      res.set('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        code: 'RATE_LIMIT',
        source: 'server',
        retryAfterSeconds,
        error: message,
      });
    },
  });
}

function createLimiters() {
  return {
    generalApiLimit: makeLimiter({
      name: 'general-api',
      windowMs: 60 * 1000,
      limit: 300,
      skip: (req) => isDevLimiterBypass() || isReadOnlyExempt(req),
      message: 'Poppy is receiving too many requests right now. Please wait a moment.',
    }),
    expensiveRateLimit: makeLimiter({
      name: 'expensive-ai',
      windowMs: 60 * 1000,
      limit: 30,
      keyGenerator: eventScopedKey,
      message: 'Poppy is busy handling planning requests for this event. Please wait a moment.',
    }),
    sendRateLimit: makeLimiter({
      name: 'email-send',
      windowMs: 15 * 60 * 1000,
      limit: 5,
      keyGenerator: eventScopedKey,
      message: 'Email sending is limited to 5 requests per 15 minutes for this event.',
    }),
    rsvpRateLimit: makeLimiter({
      name: 'rsvp-public',
      windowMs: 15 * 60 * 1000,
      limit: 30,
      message: 'Too many RSVP requests from this connection. Please wait a moment.',
    }),
    posterRateLimit: makeLimiter({
      name: 'poster-generation',
      windowMs: 60 * 60 * 1000,
      limit: 10,
      keyGenerator: eventScopedKey,
      message: 'Poster generation is limited to 10 requests per event per hour.',
    }),
  };
}

function isStreamingRequest(req) {
  return req.get('accept')
    ?.split(',')
    .some((type) => type.trim().toLowerCase().startsWith('text/event-stream')) || false;
}

function beginEventStream(res) {
  res.status(200);
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
}

function sendEvent(res, name, data) {
  if (!res.destroyed && !res.writableEnded) {
    res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

function eventGoal(event) {
  return [
    `${event.eventType} on ${event.date} from ${event.startTime} to ${event.endTime}`,
    `${event.guestCount} guests in ${event.location.city || event.location.address}`,
    `Theme: ${event.theme || 'not specified'}; vibe: ${event.vibe || 'not specified'}`,
    `Menu: ${event.menu.join(', ') || 'not specified'}`,
    `Budget: ${event.budget.amount} ${event.budget.currency}`,
  ].join('. ');
}

function notFound(message) {
  const error = new Error(message);
  error.status = 404;
  return error;
}

export function createApp({
  store = eventStore,
  geocode = geocodeLocation,
  venueDiscovery = discoverVenues,
  planner = planParty,
  chat = chatWithPartyPlanner,
  draftOutreach = createVenueOutreach,
  approveOutreach = approveAndSendOutreach,
  invitationOptions = {},
  voiceAssistant,
  eventExtractor = extractEventFromGoal,
  posterCreator = createPoster,
  posterReader = readPosterPng,
  posterJpegReader = readPosterJpeg,
  posterOptions = {},
} = {}) {
  const app = express();
  app.use(helmet());
  app.use(cors({ origin: ['http://localhost:5173', 'http://127.0.0.1:5173'] }));
  app.use(express.json({ limit: '64kb' }));
  app.use(express.urlencoded({ extended: false, limit: '8kb' }));
  const {
    generalApiLimit,
    expensiveRateLimit,
    sendRateLimit,
    rsvpRateLimit,
    posterRateLimit,
  } = createLimiters();
  app.use('/api', generalApiLimit);
  const voice = voiceAssistant || createVoiceAssistant({
    store,
    geocode,
    venueDiscovery,
    draftOutreach,
    approveOutreach,
    invitationOptions,
    posterCreator,
    posterOptions,
  });

  app.get('/api/health', (_req, res) => {
    const features = featureFlags(store);
    res.json({
      status: 'ok',
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      placesConfigured: Boolean(process.env.GOOGLE_PLACES_API_KEY?.trim()),
      brevoConfigured: Boolean(process.env.BREVO_API_KEY?.trim() && process.env.BREVO_SENDER_EMAIL?.trim()),
      unsplashConfigured: Boolean(process.env.UNSPLASH_ACCESS_KEY?.trim()),
      dataStore: store.mode || 'custom',
      supabaseConfigured: store.mode === 'supabase' && store.isConfigured === true,
      twilioWhatsAppConfigured: Boolean(
        process.env.TWILIO_ACCOUNT_SID?.trim()
        && process.env.TWILIO_WHATSAPP_FROM?.trim()
        && (
          (process.env.TWILIO_API_KEY_SID?.trim() && process.env.TWILIO_API_KEY_SECRET?.trim())
          || process.env.TWILIO_AUTH_TOKEN?.trim()
        ),
      ),
      features,
    });
  });

  app.post('/api/chat', expensiveRateLimit, async (req, res, next) => {
    const parsed = chatSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid chat request.',
        details: formatZodError(parsed.error),
      });
    }

    try {
      const reply = await chat(parsed.data.message, parsed.data.history);
      if (typeof reply !== 'string' || !reply.trim()) {
        const error = new Error('Gemini returned an empty chat reply.');
        error.status = 502;
        throw error;
      }
      return res.json({ reply: reply.trim() });
    } catch (error) {
      return next(error);
    }
  });

  app.post('/api/events', async (req, res, next) => {
    const parsed = eventIntakeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid event intake.',
        details: formatZodError(parsed.error),
      });
    }

    try {
      const event = {
        id: randomUUID(),
        ...parsed.data,
        createdAt: new Date().toISOString(),
        venueResults: null,
        outreachRequests: [],
        guests: [],
        selectedVenueId: null,
        invitationDesign: null,
        workflow: { stages: { event: 'done', venue: 'pending' } },
      };
      await store.createEvent(event);
      res.status(201).json({ eventId: event.id });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/poster', posterRateLimit, async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    const parsed = posterRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid poster request.',
        details: formatZodError(parsed.error),
      });
    }
    try {
      const { pngBuffer: _pngBuffer, ...poster } = await posterCreator(req.params.id, parsed.data, {
        store,
        ...posterOptions,
      });
      res.status(201).json(poster);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/poster/regenerate', posterRateLimit, async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    const parsed = posterRequestSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid poster request.',
        details: formatZodError(parsed.error),
      });
    }
    try {
      const { pngBuffer: _pngBuffer, ...poster } = await posterCreator(req.params.id, parsed.data, {
        store,
        ...posterOptions,
      });
      res.json(poster);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/poster/select', async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    const parsed = posterSelectionSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid poster selection.',
        details: formatZodError(parsed.error),
      });
    }
    try {
      res.json(await selectPosterVariant(req.params.id, parsed.data.variantId, { store }));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/posters/:posterId.png', async (req, res, next) => {
    try {
      if (!await findPoster(req.params.posterId, { store })) {
        return res.status(404).json({ error: 'Poster was not found.' });
      }
      const png = await posterReader(req.params.posterId, posterOptions);
      res.set({
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.send(png);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/posters/:posterId.jpg', async (req, res, next) => {
    try {
      if (!await findPoster(req.params.posterId, { store })) {
        return res.status(404).json({ error: 'Poster was not found.' });
      }
      const jpeg = await posterJpegReader(req.params.posterId, posterOptions);
      res.set({
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.send(jpeg);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/venues', expensiveRateLimit, async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    let event;
    try {
      event = await store.getEvent(req.params.id);
    } catch (error) {
      return next(error);
    }
    if (!event) return res.status(404).json({ error: 'Event was not found.' });
    const streaming = isStreamingRequest(req);
    if (streaming) beginEventStream(res);

    const progress = (value) => {
      if (streaming) sendEvent(res, 'progress', value);
    };
    try {
      progress({ step: 'geocoding', status: 'running' });
      const location = await geocode(event.location);
      progress({ step: 'geocoding', status: 'done', location: { lat: location.lat, lng: location.lng } });
      const result = await venueDiscovery(event, location, { onProgress: progress });
      const all = [...result.recommended, ...result.overBudget, ...result.budgetUnknown];
      const storedResult = { ...result, all, geocodedLocation: location };
      await store.updateEvent(event.id, (current) => ({ ...current, venueResults: storedResult }));
      const { all: _all, geocodedLocation: _location, ...publicResult } = storedResult;
      if (streaming) {
        sendEvent(res, 'complete', { result: publicResult });
        res.end();
      } else {
        res.json(publicResult);
      }
    } catch (error) {
      if (streaming) {
        sendEvent(res, 'error', { error: error.message || 'Venue discovery failed.' });
        res.end();
      } else {
        next(error);
      }
    }
  });

  app.post('/api/events/:id/venues/:venueId/outreach', async (req, res, next) => {
    try {
      if (!eventIdSchema.safeParse(req.params.id).success || !eventIdSchema.safeParse(req.params.venueId).success) {
        return res.status(400).json({ error: 'Invalid event or venue id.' });
      }
      const event = await store.getEvent(req.params.id);
      if (!event) throw notFound('Event was not found.');
      const venue = (event.venueResults?.all || []).find((item) => item.venueId === req.params.venueId);
      if (!venue) throw notFound('Venue was not found for this event.');
      const streaming = isStreamingRequest(req);
      if (streaming) beginEventStream(res);
      if (streaming && !venue.bookingUrl) sendEvent(res, 'progress', { step: 'drafting', status: 'running' });
      const result = await draftOutreach(event, venue, { store });
      if (streaming) {
        if (!venue.bookingUrl) sendEvent(res, 'progress', { step: 'drafting', status: 'done' });
        sendEvent(res, 'complete', { result });
        res.end();
      } else {
        res.json(result);
      }
    } catch (error) {
      if (res.headersSent) {
        sendEvent(res, 'error', { error: error.message || 'Could not create the outreach draft.' });
        res.end();
      } else {
        next(error);
      }
    }
  });

  app.post('/api/outreach/:id/approve', sendRateLimit, async (req, res, next) => {
    const parsed = approvalSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Explicit approval is required before sending.',
        details: formatZodError(parsed.error),
      });
    }
    try {
      const result = await approveOutreach(req.params.id, {
        approved: parsed.data.approved,
        store,
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/events/:id/guests', async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    try {
      res.json({ guests: await listGuests(req.params.id, { store }) });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/guests', upload.single('file'), async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    try {
      const guests = req.file ? parseGuestImport(req.file) : req.body;
      const result = await addGuests(req.params.id, guests, { store });
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  });

  app.patch('/api/events/:id/guests/:guestId', async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success || !guestIdSchema.safeParse(req.params.guestId).success) {
      return res.status(400).json({ error: 'Invalid event or guest id.' });
    }
    try {
      const guest = await updateGuest(req.params.id, req.params.guestId, req.body, { store });
      res.json({ guest });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/api/events/:id/guests/:guestId', async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success || !guestIdSchema.safeParse(req.params.guestId).success) {
      return res.status(400).json({ error: 'Invalid event or guest id.' });
    }
    try {
      res.json(await deleteGuest(req.params.id, req.params.guestId, { store }));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/venues/:venueId/select', async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success || !eventIdSchema.safeParse(req.params.venueId).success) {
      return res.status(400).json({ error: 'Invalid event or venue id.' });
    }
    const body = z.object({}).strict().safeParse(req.body || {});
    if (!body.success) return res.status(400).json({ error: 'This endpoint does not accept a request body.' });
    try {
      const event = await store.getEvent(req.params.id);
      if (!event) throw notFound('Event was not found.');
      const venue = (event.venueResults?.all || []).find((item) => item.venueId === req.params.venueId);
      if (!venue) throw notFound('Venue was not found for this event.');
      await store.updateEvent(event.id, (current) => ({ ...current, selectedVenueId: venue.venueId }));
      res.json({ selectedVenueId: venue.venueId, venue });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/invitation', expensiveRateLimit, async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    const parsed = invitationCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid invitation details.', details: formatZodError(parsed.error) });
    }
    try {
      res.status(201).json(await createInvitation(req.params.id, parsed.data, { store, ...invitationOptions }));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/invitation/regenerate', expensiveRateLimit, async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    const parsed = invitationFeedbackSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Provide invitation feedback.', details: formatZodError(parsed.error) });
    }
    try {
      res.json(await regenerateInvitation(req.params.id, parsed.data.feedback, { store, ...invitationOptions }));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/invitations/approve', async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    const parsed = invitationApprovalSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Explicit design approval is required.', details: formatZodError(parsed.error) });
    }
    try {
      res.json(await approveInvitation(req.params.id, parsed.data, { store }));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/events/:id/invitations/preview', async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    try {
      res.json(await previewInvitation(req.params.id, { store, ...invitationOptions }));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/events/:id/invitations/send', sendRateLimit, async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    const parsed = invitationSendSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'An approved design and explicit confirmation code are required.', details: formatZodError(parsed.error) });
    }
    try {
      res.json(await sendInvitations(req.params.id, parsed.data, { store, ...invitationOptions }));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/events/:id/rsvps', async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    try {
      res.json(await getEventRsvpSummary(req.params.id, { store }));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/events/:id/status', async (req, res, next) => {
    if (!eventIdSchema.safeParse(req.params.id).success) return res.status(400).json({ error: 'Invalid event id.' });
    try {
      const event = await store.getEvent(req.params.id);
      if (!event) throw notFound('Event was not found.');
      const rsvpSummary = await getEventRsvpSummary(event.id, { store });
      const invitationStatuses = (event.guests || []).map((guest) => guest.invitationStatus);
      const stages = {
        event: 'done',
        venue: event.workflow?.stages?.venue
          || (event.venueResults ? 'done' : 'pending'),
        guests: (event.guests || []).length ? 'done' : 'pending',
        invitation: event.invitationDesign ? 'done' : 'pending',
        poster: event.poster || event.posterHistory?.length ? 'done' : 'pending',
        sent: invitationStatuses.some((status) => status === 'sent')
          ? 'done'
          : invitationStatuses.some((status) => status === 'failed') ? 'failed' : 'pending',
        rsvps: rsvpSummary.counts.yes + rsvpSummary.counts.no + rsvpSummary.counts.maybe
          ? 'done'
          : 'pending',
      };
      res.json({
        event: {
          eventId: event.id,
          eventType: event.eventType,
          date: event.date,
          startTime: event.startTime,
          endTime: event.endTime,
          guestCount: event.guestCount,
          budget: event.budget,
          location: event.location,
        },
        stages,
        rsvpSummary,
        budgetSpent: rsvpSummary.budget.selectedVenueAndCateringEstimate ?? null,
        demoMode,
      });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/rsvp/:token', rsvpRateLimit, async (req, res, next) => {
    if (!tokenSchema.safeParse(req.params.token).success) return res.status(404).json({ error: 'RSVP token was not found.' });
    try {
      const info = await getRsvp(req.params.token, { store });
      if (!info) return res.status(404).json({ error: 'RSVP token was not found.' });
      const acceptsHtml = req.get('accept')?.toLocaleLowerCase().includes('text/html');
      if (acceptsHtml) {
        const choice = z.enum(['yes', 'no', 'maybe']).safeParse(req.query.response);
        return res.type('html').send(renderRsvpHtml(req.params.token, info, choice.success ? choice.data : 'maybe'));
      }
      res.json(info);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/rsvp/:token', rsvpRateLimit, async (req, res, next) => {
    if (!tokenSchema.safeParse(req.params.token).success) return res.status(404).json({ error: 'RSVP token was not found.' });
    try {
      const result = await submitRsvp(req.params.token, req.body, { store });
      if (req.is('application/x-www-form-urlencoded')) {
        return res.type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><title>RSVP saved</title><body><main><h1>Thank you</h1><p>Your RSVP has been saved.</p></main></body></html>');
      }
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  app.get('/invite/:token', async (req, res, next) => {
    if (!tokenSchema.safeParse(req.params.token).success) return res.status(404).type('text').send('Invitation was not found.');
    try {
      const html = await publicInvitation(req.params.token, { store, ...invitationOptions });
      if (!html) return res.status(404).type('text').send('Invitation was not found.');
      res.type('html').send(html);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/optout/:token', rsvpRateLimit, (req, res) => {
    if (!tokenSchema.safeParse(req.params.token).success) return res.status(404).type('text').send('Invitation preference link was not found.');
    res.type('html').send(renderOptOutPage(req.params.token, invitationOptions.publicBaseUrl));
  });

  app.post('/api/optout/:token', rsvpRateLimit, async (req, res, next) => {
    if (!tokenSchema.safeParse(req.params.token).success) return res.status(404).json({ error: 'Invitation preference link was not found.' });
    const body = z.object({}).strict().safeParse(req.body || {});
    if (!body.success) return res.status(400).json({ error: 'This endpoint does not accept a request body.' });
    try {
      const result = await optOutGuest(req.params.token, { store });
      if (req.is('application/x-www-form-urlencoded')) {
        return res.type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><title>Unsubscribed</title><body><main><h1>You are unsubscribed</h1><p>No further event invitation emails will be sent.</p></main></body></html>');
      }
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/voice/session', (req, res, next) => {
    const parsed = voiceSessionSchema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid voice session request.', details: formatZodError(parsed.error) });
    }
    try {
      res.status(201).json(voice.createSession(parsed.data));
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/voice/command', expensiveRateLimit, async (req, res, next) => {
    const streaming = isStreamingRequest(req);
    if (streaming) beginEventStream(res);
    try {
      const result = await voice.handleCommand(req.body, {
        onProgress: (progress) => {
          if (streaming) sendEvent(res, 'progress', progress);
        },
      });
      if (streaming) {
        sendEvent(res, 'complete', { result });
        res.end();
      } else {
        res.json(result);
      }
    } catch (error) {
      if (streaming) {
        sendEvent(res, 'error', {
          error: error.message || 'Voice command failed.',
          status: Number.isInteger(error.status) ? error.status : 500,
        });
        res.end();
      } else {
        next(error);
      }
    }
  });

  app.post('/api/plan-party', expensiveRateLimit, async (req, res, next) => {
    const parsed = goalSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid party planning request.',
        details: formatZodError(parsed.error),
      });
    }

    let planningGoal = parsed.data.goal;
    const extractionGoal = [
      parsed.data.goal,
      parsed.data.clarification ? `User clarification: ${parsed.data.clarification}` : '',
      ...(parsed.data.clarifications || []).map(({ question, answer }) =>
        `Question: ${question}\nUser answer: ${answer}`),
    ].filter(Boolean).join('\n');
    let planningContext = {};
    let eventId = parsed.data.eventId;
    if (parsed.data.eventId) {
      try {
        const event = await store.getEvent(parsed.data.eventId);
        if (!event) throw notFound('Event was not found.');
        const venue = (event.venueResults?.all || []).find((item) => item.venueId === parsed.data.venueId);
        if (!venue) throw notFound('Venue was not found for this event.');
        if (venue.budgetStatus !== 'within' || venue.estimatedTotalCost == null) {
          const error = new Error('Choose a venue with verified costs within budget before generating the final plan.');
          error.status = 422;
          throw error;
        }
        planningGoal = planningGoal || eventGoal(event);
        planningContext = {
          chosenVenue: venue,
          budgetAmount: event.budget.amount,
          budgetRemaining: Math.max(0, event.budget.amount - venue.estimatedTotalCost),
          currency: event.budget.currency,
        };
      } catch (error) {
        return next(error);
      }
    } else {
      try {
        const extracted = await eventExtractor(extractionGoal);
        if (extracted.needsClarification) {
          return res.status(200).json({
            needsClarification: true,
            field: extracted.field,
            question: extracted.question,
          });
        }
        const event = {
          id: randomUUID(),
          ...extracted.intake,
          contactPreferences: parsed.data.contactPreferences || extracted.intake.contactPreferences,
          sourceGoal: extractionGoal,
          createdAt: new Date().toISOString(),
          venueResults: null,
          outreachRequests: [],
          guests: [],
          selectedVenueId: null,
          invitationDesign: null,
          workflow: { stages: { event: 'done', venue: 'pending' } },
        };
        await store.createEvent(event);
        eventId = event.id;
        planningGoal = `${eventGoal(event)}. Original request details: ${extractionGoal}`;
        planningContext = {
          budgetAmount: event.budget.amount,
          currency: event.budget.currency,
        };
      } catch (error) {
        return next(error);
      }
    }

    const streaming = isStreamingRequest(req);
    if (streaming) {
      beginEventStream(res);
      if (eventId && !parsed.data.eventId) sendEvent(res, 'event_saved', { eventId });
    }
    try {
      const plannedResult = await planner(planningGoal, (taskPlan) => {
        if (streaming) sendEvent(res, 'progress', { taskPlan: taskPlan.map((task) => ({ ...task })) });
      }, planningContext);
      const result = eventId
        ? { ...plannedResult, eventId }
        : plannedResult;
      if (streaming) {
        sendEvent(res, 'complete', { result });
        res.end();
      } else {
        res.json(result);
      }
    } catch (error) {
      if (streaming) {
        sendEvent(res, 'error', { error: error.message || 'The planning run failed.' });
        res.end();
      } else {
        next(error);
      }
    }
  });

  app.use((error, _req, res, _next) => {
    const status = error instanceof multer.MulterError
      ? error.code === 'LIMIT_FILE_SIZE' ? 413 : 400
      : error.type === 'entity.too.large'
        ? 413
        : error.type === 'entity.parse.failed'
          ? 400
          : Number.isInteger(error.status) && error.status >= 400 && error.status < 600
            ? error.status
            : 500;
    if (status === 500) console.error('Request failed:', error.message);
    if (res.headersSent) return res.end();
    if (status === 429) {
      const retryAfterSeconds = Number.isInteger(error.retryAfterSeconds) && error.retryAfterSeconds > 0
        ? error.retryAfterSeconds
        : 5;
      res.set('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        code: 'RATE_LIMIT',
        source: error.source || 'server',
        retryAfterSeconds,
        error: error.message || 'Poppy is busy right now. Please try again shortly.',
      });
    }
    res.status(status).json({
      error: status === 500 ? 'The server could not complete the request.' : status === 413 && error instanceof multer.MulterError
        ? 'Guest import files must be no larger than 1 MB.'
        : error.message,
      ...(Array.isArray(error.details) ? { details: error.details } : {}),
    });
  });
  return app;
}

export const app = createApp();

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = app.listen(port, () => {
    console.log(`Party planner API listening on http://localhost:${port}`);
    const features = featureFlags(eventStore);
    const labels = {
      gemini: ['Gemini planning', ['GEMINI_API_KEY']],
      venueSearch: ['Live venue search', ['GOOGLE_PLACES_API_KEY']],
      invitationEmail: ['Invitation email', ['BREVO_API_KEY', 'BREVO_SENDER_EMAIL']],
      whatsapp: ['WhatsApp delivery', [
        'TWILIO_ACCOUNT_SID',
        'TWILIO_API_KEY_SID',
        'TWILIO_API_KEY_SECRET',
        'TWILIO_WHATSAPP_FROM',
        'TWILIO_WHATSAPP_CONTENT_SID',
      ]],
      stockPosterImages: ['Stock poster images', ['PEXELS_API_KEY or UNSPLASH_ACCESS_KEY']],
      persistentStore: ['Supabase persistence', ['SUPABASE_URL', 'SUPABASE_SECRET_KEY']],
    };
    const enabled = Object.entries(labels).filter(([key]) => features[key]).map(([, [label]]) => label);
    const disabled = Object.entries(labels).filter(([key]) => !features[key]).map(([key, [label, variables]]) => {
      if (key === 'stockPosterImages') {
        return `${label} (missing PEXELS_API_KEY / UNSPLASH_ACCESS_KEY)`;
      }
      if (key === 'persistentStore' && /^sb_/i.test(process.env.SUPABASE_URL?.trim() || '')) {
        return `${label} (SUPABASE_URL looks like a key; use https://<project>.supabase.co and set DATA_STORE=supabase)`;
      }
      if (key === 'persistentStore' && process.env.DATA_STORE?.trim().toLowerCase() !== 'supabase') {
        return `${label} (DATA_STORE is not set to supabase)`;
      }
      const missingVars = variables.filter((name) => !process.env[name]?.trim());
      return `${label} (missing ${missingVars.join(', ')})`;
    });
    console.log(`Features enabled: ${enabled.join(', ') || 'none'}`);
    console.log(`Features disabled: ${disabled.join('; ') || 'none'}`);
    if (features.demoMode) console.log('DEMO_MODE is enabled; email and WhatsApp delivery are disabled.');
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 35000;
  server.timeout = 120000;
}
