import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { requestAgentFunctionCall } from './agent.js';
import { addGuests, listGuests, parseGuestImport } from './src/guests.js';
import {
  approveInvitation,
  createInvitation,
  normalizeDesign,
  optOutGuest,
  previewInvitation,
  sendInvitations,
} from './src/invitations.js';
import { calculateRsvpSummary, getRsvp, submitRsvp } from './src/rsvp.js';
import { createEventStore } from './src/store.js';
import { createVoiceAssistant } from './src/voice.js';

const originalFetch = globalThis.fetch;
const originalApiKey = process.env.GEMINI_API_KEY;
const originalDemoMode = process.env.DEMO_MODE;
const originalGeminiModel = process.env.GEMINI_MODEL;
const originalFallbackModels = process.env.GEMINI_FALLBACK_MODELS;

function eventRecord(overrides = {}) {
  const venueId = randomUUID();
  return {
    id: randomUUID(),
    eventType: 'Birthday',
    date: '2027-01-16',
    startTime: '17:00',
    endTime: '21:00',
    guestCount: 12,
    hostName: 'Host',
    theme: 'Garden',
    vibe: 'Casual',
    menu: ['Vegetarian'],
    budget: { amount: 15000, currency: 'INR' },
    location: { city: 'Bhubaneswar', maxDistanceKm: 30 },
    contactPreferences: { allowEmail: true, allowWhatsApp: true },
    userContacts: [{ name: 'Private venue contact', email: 'private@example.com', phone: '+919876543210' }],
    venueResults: {
      all: [{
        venueId,
        name: 'Garden Hall',
        address: '12 Green Road, Bhubaneswar',
        lat: 20.2961,
        lng: 85.8245,
        capacity: 2,
        estimatedTotalCost: 16000,
        budgetStatus: 'over',
      }],
      geocodedLocation: { lat: 20.2961, lng: 85.8245, displayName: 'Bhubaneswar' },
    },
    selectedVenueId: venueId,
    outreachRequests: [],
    guests: [],
    invitationDesign: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

async function temporaryStore(event = eventRecord()) {
  const directory = await mkdtemp(join(tmpdir(), 'party-features-'));
  const store = createEventStore({ directory });
  await store.createEvent(event);
  return {
    directory,
    store,
    event,
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

function mockDesign(overrides = {}) {
  return {
    palette: { bg: '#FFFFFF', primary: '#FFFFFF', accent: '#FFFFFF', text: '#FFFFFF' },
    fontPair: 'Untrusted Font; display=swap',
    emoji: '🌿',
    motif: '<img src=x onerror=alert(1)>',
    tagline: 'A garden gathering',
    tone: 'warm',
    headline: '<script>alert(1)</script>Join us',
    ...overrides,
  };
}

function designOptions() {
  return { designGenerator: async () => mockDesign(), publicBaseUrl: 'https://party.example' };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = originalApiKey;
  if (originalDemoMode === undefined) delete process.env.DEMO_MODE;
  else process.env.DEMO_MODE = originalDemoMode;
  if (originalGeminiModel === undefined) delete process.env.GEMINI_MODEL;
  else process.env.GEMINI_MODEL = originalGeminiModel;
  if (originalFallbackModels === undefined) delete process.env.GEMINI_FALLBACK_MODELS;
  else process.env.GEMINI_FALLBACK_MODELS = originalFallbackModels;
});

test('CSV import normalizes Indian phones and deduplicates guests by email and phone', async () => {
  const context = await temporaryStore();
  try {
    const file = {
      originalname: 'guests.csv',
      size: 200,
      buffer: Buffer.from([
        'Name,Email,Phone,Group,Dietary,Plus Ones',
        'Asha,asha@example.com,9876543210,Family,Vegan,1',
        'Asha Duplicate,ASHA@example.com,9123456780,Family,,0',
        'Other,other@example.com,9876543210,Friends,,0',
      ].join('\n')),
    };
    const parsed = parseGuestImport(file);
    const result = await addGuests(context.event.id, parsed, { store: context.store });
    const saved = await context.store.getEvent(context.event.id);
    const publicList = await listGuests(context.event.id, { store: context.store });

    assert.equal(result.added.length, 1);
    assert.equal(result.duplicates.length, 2);
    assert.equal(saved.guests[0].phone, '+919876543210');
    assert.equal(saved.guests[0].plusOnes, 1);
    assert.equal(publicList[0].email, 'asha@example.com');
    assert.equal('rsvpToken' in publicList[0], false);
  } finally {
    await context.cleanup();
  }
});

test('vCard import reads name, email, phone, group, and dietary note', () => {
  const file = {
    originalname: 'friends.vcf',
    size: 100,
    buffer: Buffer.from([
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Meera Rao',
      'EMAIL:meera@example.com',
      'TEL;TYPE=CELL:+91 98765 43210',
      'ORG:Friends',
      'NOTE:Vegetarian',
      'END:VCARD',
    ].join('\r\n')),
  };

  const [guest] = parseGuestImport(file);

  assert.equal(guest.name, 'Meera Rao');
  assert.equal(guest.phone, '+91 98765 43210');
  assert.equal(guest.group, 'Friends');
  assert.equal(guest.dietary, 'Vegetarian');
});

test('invalid fonts and low-contrast palette are fixed and HTML user text is escaped', async () => {
  const context = await temporaryStore(eventRecord({ theme: '<script>alert(2)</script>' }));
  try {
    await addGuests(context.event.id, [{
      name: '<svg onload=alert(3)>',
      email: 'guest@example.com',
    }], { store: context.store });
    const result = await createInvitation(
      context.event.id,
      { venueId: context.event.selectedVenueId },
      { store: context.store, ...designOptions() },
    );
    const tokens = result.tokens;
    const normalized = normalizeDesign(mockDesign());
    const background = normalized.palette.bg;

    assert.equal(tokens.fontPair, 'Lora + Inter');
    for (const color of [tokens.palette.primary, tokens.palette.accent, tokens.palette.text]) {
      assert.ok(contrastRatioForTest(color, background) >= 4.5);
    }
    assert.ok(result.preview.html.includes('&lt;script&gt;alert(2)&lt;/script&gt;'));
    assert.ok(result.preview.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
    assert.ok(result.preview.html.includes('&lt;svg onload=alert(3)&gt;'));
    assert.equal(result.preview.html.includes('<script>alert(2)</script>'), false);
    assert.equal(result.preview.html.includes('<img src=x onerror=alert(1)>'), false);
    assert.equal(result.preview.html.includes('<svg onload=alert(3)>'), false);
  } finally {
    await context.cleanup();
  }
});

function contrastRatioForTest(first, second) {
  function luminance(color) {
    const values = color.slice(1).match(/.{2}/g).map((part) => parseInt(part, 16) / 255)
      .map((channel) => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
  }
  const ratios = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (ratios[0] + 0.05) / (ratios[1] + 0.05);
}

test('invitation sending requires an approved design and valid unexpired preview code', async () => {
  const context = await temporaryStore();
  try {
    const created = await createInvitation(
      context.event.id,
      { venueId: context.event.selectedVenueId },
      { store: context.store, ...designOptions() },
    );
    await assert.rejects(
      sendInvitations(context.event.id, {
        designId: created.designId,
        confirm: true,
        confirmationCode: 'a-valid-looking-confirmation-code',
      }, { store: context.store }),
      (error) => error.status === 409,
    );
    await approveInvitation(context.event.id, { designId: created.designId, approved: true }, { store: context.store });
    const preview = await previewInvitation(context.event.id, { store: context.store, publicBaseUrl: 'https://party.example' });
    let sendCount = 0;
    const options = {
      store: context.store,
      apiKey: 'mock-key',
      senderEmail: 'host@example.com',
      fetchImpl: async () => {
        sendCount += 1;
        return { ok: true, json: async () => ({ messageId: 'message-id' }) };
      },
      wait: async () => {},
    };
    await assert.rejects(
      sendInvitations(context.event.id, {
        designId: created.designId,
        confirm: true,
        confirmationCode: 'wrong-confirmation-code',
      }, options),
      (error) => error.status === 403,
    );
    assert.equal(sendCount, 0);

    const expiring = await previewInvitation(context.event.id, { store: context.store, now: 1000 });
    await assert.rejects(
      sendInvitations(context.event.id, {
        designId: created.designId,
        confirm: true,
        confirmationCode: expiring.confirmationCode,
      }, { ...options, now: () => 1000 + 10 * 60 * 1000 + 1 }),
      (error) => error.status === 403,
    );
    assert.ok(preview.confirmationCode);
    assert.equal(sendCount, 0);
  } finally {
    await context.cleanup();
  }
});

test('opted-out guests are skipped and unconfigured email remains a dry run', async () => {
  const context = await temporaryStore();
  try {
    await addGuests(context.event.id, [{
      name: 'Asha',
      email: 'asha@example.com',
      phone: '+919876543210',
    }], { store: context.store });
    const eventWithGuest = await context.store.getEvent(context.event.id);
    await optOutGuest(eventWithGuest.guests[0].optOutToken, { store: context.store });
    const created = await createInvitation(
      context.event.id,
      { venueId: context.event.selectedVenueId },
      { store: context.store, ...designOptions() },
    );
    await approveInvitation(context.event.id, { designId: created.designId, approved: true }, { store: context.store });
    const preview = await previewInvitation(context.event.id, { store: context.store });
    const result = await sendInvitations(context.event.id, {
      designId: created.designId,
      confirm: true,
      confirmationCode: preview.confirmationCode,
    }, { store: context.store, apiKey: '', senderEmail: '' });

    assert.equal(result.dryRun, true);
    assert.equal(result.deliveries[0].status, 'skipped_opted_out');
    assert.equal(result.whatsappLinks.length, 0);
  } finally {
    await context.cleanup();
  }
});

test('Twilio WhatsApp sends only after approved preview confirmation and explicit event consent', async () => {
  const context = await temporaryStore(eventRecord({ poster: { posterId: 'poster-public-id' } }));
  try {
    await addGuests(context.event.id, [{ name: 'Asha', phone: '+919876543210' }], { store: context.store });
    const created = await createInvitation(
      context.event.id,
      { venueId: context.event.selectedVenueId },
      { store: context.store, ...designOptions() },
    );
    let sendCount = 0;
    const options = {
      store: context.store,
      twilioAccountSid: 'ACmock',
      twilioApiKeySid: 'SKmock',
      twilioApiKeySecret: 'mock-secret',
      twilioWhatsAppFrom: 'whatsapp:+14155238886',
      twilioWhatsAppContentSid: 'HXmock',
      publicBaseUrl: 'https://party.example',
      wait: async () => {},
      fetchImpl: async (url, request) => {
        sendCount += 1;
        assert.match(url, /Accounts\/ACmock\/Messages\.json$/);
        assert.equal(
          Buffer.from(request.headers.Authorization.slice('Basic '.length), 'base64').toString(),
          'SKmock:mock-secret',
        );
        const body = new URLSearchParams(request.body);
        assert.equal(body.get('To'), 'whatsapp:+919876543210');
        assert.equal(body.get('From'), 'whatsapp:+14155238886');
        assert.equal(body.get('ContentSid'), 'HXmock');
        const variables = JSON.parse(body.get('ContentVariables'));
        assert.equal(variables['5'], 'https://party.example/api/posters/poster-public-id.png');
        assert.match(variables['6'], /^https:\/\/party\.example\/invite\/.+/);
        return { ok: true, json: async () => ({ sid: 'SMmock', status: 'queued' }) };
      },
    };

    await assert.rejects(
      sendInvitations(context.event.id, {
        designId: created.designId,
        confirm: true,
        confirmationCode: 'not-yet-issued',
        channels: ['whatsapp'],
      }, options),
      (error) => error.status === 409,
    );
    assert.equal(sendCount, 0);

    await approveInvitation(context.event.id, { designId: created.designId, approved: true }, { store: context.store });
    const preview = await previewInvitation(context.event.id, { store: context.store, publicBaseUrl: 'https://party.example' });
    const sent = await sendInvitations(context.event.id, {
      designId: created.designId,
      confirm: true,
      confirmationCode: preview.confirmationCode,
      channels: ['whatsapp'],
    }, options);
    const log = await context.store.getInviteLog();

    assert.equal(sent.deliveries[0].status, 'sent');
    assert.equal(sent.deliveries[0].channels.whatsapp, 'sent');
    assert.equal(sendCount, 1);
    assert.equal(log[0].channel, 'whatsapp');
    assert.equal(JSON.stringify(log).includes('+919876543210'), false);
  } finally {
    await context.cleanup();
  }
});

test('Twilio WhatsApp supports freeform Body fallback when contentSid is omitted', async () => {
  const context = await temporaryStore(eventRecord({
    contactPreferences: { allowEmail: false, allowWhatsApp: true },
  }));
  try {
    await addGuests(context.event.id, [{ name: 'Asha', phone: '+919876543210' }], { store: context.store });
    const created = await createInvitation(
      context.event.id,
      { venueId: context.event.selectedVenueId },
      { store: context.store, ...designOptions() },
    );
    await approveInvitation(context.event.id, { designId: created.designId, approved: true }, { store: context.store });
    const preview = await previewInvitation(context.event.id, { store: context.store, publicBaseUrl: 'https://party.example' });
    let capturedBody;
    const sent = await sendInvitations(context.event.id, {
      designId: created.designId,
      confirm: true,
      confirmationCode: preview.confirmationCode,
      channels: ['whatsapp'],
    }, {
      store: context.store,
      twilioAccountSid: 'ACmock',
      twilioApiKeySid: 'SKmock',
      twilioApiKeySecret: 'mock-secret',
      twilioWhatsAppFrom: 'whatsapp:+14155238886',
      twilioWhatsAppContentSid: '',
      publicBaseUrl: 'https://party.example',
      fetchImpl: async (_url, request) => {
        capturedBody = new URLSearchParams(request.body);
        return { ok: true, json: async () => ({ sid: 'SMbody', status: 'queued' }) };
      },
    });
    assert.equal(sent.deliveries[0].status, 'sent');
    assert.equal(capturedBody.get('ContentSid'), null);
    assert.match(capturedBody.get('Body'), /Asha/);
  } finally {
    await context.cleanup();
  }
});

test('Twilio WhatsApp remains a dry run when event consent is disabled', async () => {
  const context = await temporaryStore(eventRecord({
    contactPreferences: { allowEmail: false, allowWhatsApp: false },
  }));
  try {
    await addGuests(context.event.id, [{ name: 'Asha', phone: '+919876543210' }], { store: context.store });
    const created = await createInvitation(
      context.event.id,
      { venueId: context.event.selectedVenueId },
      { store: context.store, ...designOptions() },
    );
    await approveInvitation(context.event.id, { designId: created.designId, approved: true }, { store: context.store });
    const preview = await previewInvitation(context.event.id, { store: context.store });
    let sendCount = 0;
    const result = await sendInvitations(context.event.id, {
      designId: created.designId,
      confirm: true,
      confirmationCode: preview.confirmationCode,
      channels: ['whatsapp'],
    }, {
      store: context.store,
      twilioAccountSid: 'ACmock',
      twilioApiKeySid: 'SKmock',
      twilioApiKeySecret: 'mock-secret',
      twilioWhatsAppFrom: 'whatsapp:+14155238886',
      twilioWhatsAppContentSid: 'HXmock',
      fetchImpl: async () => { sendCount += 1; throw new Error('Must not send'); },
    });

    assert.equal(result.dryRun, true);
    assert.equal(result.deliveries[0].status, 'not_sent');
    assert.match(result.deliveries[0].reason, /consent is disabled/i);
    assert.equal(sendCount, 0);
  } finally {
    await context.cleanup();
  }
});

test('RSVP tokens are validated and summary includes plus-ones, dietary totals, capacity, and budget alerts', async () => {
  const context = await temporaryStore();
  try {
    await addGuests(context.event.id, [
      { name: 'Asha', email: 'asha@example.com', plusOnes: 2, dietary: 'Vegan' },
      { name: 'Ravi', email: 'ravi@example.com' },
    ], { store: context.store });
    const saved = await context.store.getEvent(context.event.id);
    const guest = saved.guests[0];
    assert.equal(await getRsvp('invalid-token', { store: context.store }), null);

    await submitRsvp(guest.rsvpToken, { response: 'yes', plusOnes: 2 }, { store: context.store });
    const updated = await context.store.getEvent(context.event.id);
    const summary = calculateRsvpSummary(updated);

    assert.equal(summary.counts.yes, 1);
    assert.equal(summary.headcount, 3);
    assert.equal(summary.dietaryTotals.Vegan, 3);
    assert.equal(summary.budget.budgetPerExpectedGuest, 1250);
    assert.ok(summary.alerts.some((alert) => /capacity/i.test(alert)));
    assert.ok(summary.alerts.some((alert) => /exceeds the event budget/i.test(alert)));
  } finally {
    await context.cleanup();
  }
});

test('voice routes budget changes through the correct tool and asks one budget question first', async () => {
  const context = await temporaryStore();
  try {
    let prompt = '';
    const assistant = createVoiceAssistant({
      store: context.store,
      functionCallGenerator: async (value) => {
        prompt = value;
        return { functionCalls: [{ name: 'set_budget', args: { budgetAmount: 10000, currency: 'INR' } }], text: '' };
      },
    });
    const { sessionId } = assistant.createSession({ eventId: context.event.id });
    const result = await assistant.handleCommand({
      sessionId,
      eventId: context.event.id,
      transcript: 'Set my budget to 10000 INR.',
    });
    const saved = await context.store.getEvent(context.event.id);

    assert.equal(saved.budget.amount, 10000);
    assert.match(result.actions[0].type, /set_budget/);
    assert.equal(prompt.includes('private@example.com'), false);

    const missingBudgetAssistant = createVoiceAssistant({
      store: context.store,
      functionCallGenerator: async () => ({
        functionCalls: [{
          name: 'create_or_update_event',
          args: {
            eventType: 'Birthday',
            date: '2027-01-16',
            startTime: '17:00',
            endTime: '21:00',
            guestCount: 12,
            city: 'Bhubaneswar',
          },
        }],
        text: '',
      }),
    });
    const missingSession = missingBudgetAssistant.createSession();
    const question = await missingBudgetAssistant.handleCommand({
      sessionId: missingSession.sessionId,
      transcript: 'Create a birthday party for 12 in Bhubaneswar.',
    });

    assert.equal(question.replyText, 'Could you share total budget and currency?');
    assert.equal(question.replyText.split('?').length - 1, 1);
  } finally {
    await context.cleanup();
  }
});

test('voice asks all missing required facts together and stops after two clarification turns', async () => {
  const context = await temporaryStore();
  try {
    const assistant = createVoiceAssistant({
      store: context.store,
      functionCallGenerator: async () => ({
        functionCalls: [{ name: 'create_or_update_event', args: {} }],
        text: '',
      }),
    });
    const { sessionId } = assistant.createSession();
    const command = { sessionId, transcript: 'Plan an event.' };
    const first = await assistant.handleCommand(command);
    const second = await assistant.handleCommand(command);
    const third = await assistant.handleCommand(command);

    assert.match(first.replyText, /event type.*future date.*guest count.*budget.*city/i);
    assert.equal(first.replyText.split('?').length - 1, 1);
    assert.equal(second.replyText.split('?').length - 1, 1);
    assert.equal(third.replyText.split('?').length - 1, 0);
    assert.match(third.replyText, /will not keep repeating/i);
  } finally {
    await context.cleanup();
  }
});

test('voice applies practical defaults and immediately searches venues after event creation', async () => {
  const context = await temporaryStore();
  try {
    let searchedEvent;
    const assistant = createVoiceAssistant({
      store: context.store,
      functionCallGenerator: async () => ({
        functionCalls: [{
          name: 'create_or_update_event',
          args: {
            eventType: 'Birthday',
            date: '2027-01-16',
            guestCount: 7,
            budgetAmount: 5000,
            currency: 'INR',
            city: 'Cuttack',
          },
        }],
        text: '',
      }),
      geocode: async () => ({ lat: 20.4625, lng: 85.8825, displayName: 'Cuttack' }),
      venueDiscovery: async (event) => {
        searchedEvent = event;
        return {
          recommended: [{ venueId: randomUUID(), name: 'Sample Hall', estimatedTotalCost: 2000, budgetStatus: 'within' }],
          overBudget: [],
          budgetUnknown: [],
          filteredOut: 0,
          totalCandidates: 1,
          summary: 'Mock results',
          sourcesUsed: ['test'],
          warnings: [],
        };
      },
    });
    const { sessionId } = assistant.createSession();
    const result = await assistant.handleCommand({
      sessionId,
      transcript: 'Birthday for 7, Saturday, Cuttack, 5000 INR.',
    });
    const eventAction = result.actions.find((action) => action.type === 'create_or_update_event');
    const venueAction = result.actions.find((action) => action.type === 'search_venues');
    const saved = await context.store.getEvent(eventAction.result.eventId);

    assert.equal(searchedEvent.location.maxDistanceKm, 15);
    assert.equal(saved.startTime, '18:00');
    assert.equal(saved.endTime, '21:00');
    assert.deepEqual(saved.menu, ['Vegetarian']);
    assert.equal(Object.values(saved.budget.breakdown).reduce((sum, amount) => sum + amount, 0), 5000);
    assert.equal(saved.workflow.stages.venue, 'done');
    assert.equal(venueAction.result.recommended.length, 1);
    assert.match(eventAction.result.assumptionsText, /6-9 PM.*veg-friendly.*15 km/);
  } finally {
    await context.cleanup();
  }
});

test('DEMO_MODE uses sample tool results without calling Gemini', async () => {
  const context = await temporaryStore();
  try {
    process.env.DEMO_MODE = 'true';
    const assistant = createVoiceAssistant({ store: context.store });
    const { sessionId } = assistant.createSession();
    const result = await assistant.handleCommand({
      sessionId,
      transcript: 'Birthday for 7, Saturday, Cuttack, 5000 INR',
    });
    const saved = await context.store.getEvent(result.actions[0].result.eventId);

    assert.deepEqual(result.actions.map((action) => action.type), ['create_or_update_event', 'search_venues']);
    assert.equal(saved.location.city, 'Cuttack');
    assert.equal(result.actions[1].result.sourcesUsed[0], 'Demo data');
    assert.equal(result.actions[1].result.recommended.length, 3);
  } finally {
    await context.cleanup();
  }
});

test('voice never sends guest contact details from transcripts or retained history to Gemini', async () => {
  const context = await temporaryStore();
  try {
    const prompts = [];
    let callNumber = 0;
    const assistant = createVoiceAssistant({
      store: context.store,
      functionCallGenerator: async (prompt) => {
        prompts.push(prompt);
        callNumber += 1;
        return {
          functionCalls: [{
            name: callNumber === 1 ? 'add_guest' : 'get_rsvp_summary',
            args: {},
          }],
          text: '',
        };
      },
    });
    const { sessionId } = assistant.createSession({ eventId: context.event.id });
    const guestDetails = {
      name: 'Mira Rao',
      email: 'mira.private@example.com',
      phone: '+919876543210',
    };

    await assistant.handleCommand({
      sessionId,
      eventId: context.event.id,
      transcript: 'Add guest Mira Rao, mira.private@example.com, +919876543210.',
      guestDetails,
    });
    await assistant.handleCommand({
      sessionId,
      transcript: 'Show the RSVP summary.',
    });

    for (const prompt of prompts) {
      assert.equal(prompt.includes(guestDetails.email), false);
      assert.equal(prompt.includes(guestDetails.phone), false);
    }
    assert.equal(prompts[1].includes('Mira Rao'), false);
  } finally {
    await context.cleanup();
  }
});

test('voice send action requires the preview confirmation code on a second command', async () => {
  const context = await temporaryStore();
  try {
    const created = await createInvitation(
      context.event.id,
      { venueId: context.event.selectedVenueId },
      { store: context.store, ...designOptions() },
    );
    await approveInvitation(context.event.id, { designId: created.designId, approved: true }, { store: context.store });
    let sendCount = 0;
    const assistant = createVoiceAssistant({
      store: context.store,
      functionCallGenerator: async () => ({
        functionCalls: [{ name: 'send_invitations', args: { eventId: context.event.id } }],
        text: '',
      }),
      sendInvite: async (_eventId, body) => {
        sendCount += 1;
        assert.equal(body.confirm, true);
        return { dryRun: true, deliveries: [] };
      },
      invitationOptions: { publicBaseUrl: 'https://party.example' },
    });
    const { sessionId } = assistant.createSession({ eventId: context.event.id });
    const first = await assistant.handleCommand({
      sessionId,
      eventId: context.event.id,
      transcript: 'Send the invitations.',
    });
    const withoutCode = await assistant.handleCommand({
      sessionId,
      transcript: 'Yes, send them.',
    });
    assert.equal(sendCount, 0);
    const confirmed = await assistant.handleCommand({
      sessionId,
      transcript: 'Confirm send.',
      confirmationCode: first.confirmationCode,
    });

    assert.equal(first.needsConfirmation, true);
    assert.equal(withoutCode.needsConfirmation, true);
    assert.equal(confirmed.needsConfirmation, false);
    assert.equal(sendCount, 1);
    assert.ok(confirmed.spokenText.split(' ').length < 40);
  } finally {
    await context.cleanup();
  }
});

test('Gemini function calling retries one 429 response', async () => {
  process.env.GEMINI_API_KEY = 'mock-key';
  process.env.GEMINI_MODEL = 'test-primary-model';
  process.env.GEMINI_FALLBACK_MODELS = 'test-fallback-model';
  let callCount = 0;
  const requestUrls = [];
  globalThis.fetch = async (url) => {
    callCount += 1;
    requestUrls.push(String(url));
    if (callCount === 1) {
      return {
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        json: async () => ({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } }),
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({
        candidates: [{ content: { parts: [{ functionCall: { name: 'get_rsvp_summary', args: {} } }] } }],
      }),
    };
  };

  const result = await requestAgentFunctionCall('Get the RSVP summary.', []);

  assert.equal(callCount, 2);
  assert.match(requestUrls[0], /test-primary-model/);
  assert.match(requestUrls[1], /test-fallback-model/);
  assert.equal(result.functionCalls[0].name, 'get_rsvp_summary');
});

test('create_or_update_event applies 6-9 PM, 15 km, veg defaults and rejects past dates', async () => {
  const context = await temporaryStore();
  try {
    let turn = 0;
    const assistant = createVoiceAssistant({
      store: context.store,
      now: () => Date.parse('2026-12-18T12:00:00Z'),
      geocode: async () => ({ lat: 20.4625, lng: 85.8825, displayName: 'Cuttack' }),
      venueDiscovery: async () => ({
        recommended: [],
        overBudget: [],
        budgetUnknown: [],
        warnings: [],
        summary: 'None',
      }),
      functionCallGenerator: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            functionCalls: [{
              name: 'create_or_update_event',
              args: { eventType: 'Birthday', date: '2020-01-01', guestCount: 7, budgetAmount: 5000, city: 'Cuttack' },
            }],
            text: '',
          };
        }
        return {
          functionCalls: [{
            name: 'create_or_update_event',
            args: { eventType: 'Birthday', date: '2027-01-16', guestCount: 7, budgetAmount: 5000, city: 'Cuttack' },
          }],
          text: '',
        };
      },
    });
    const { sessionId } = assistant.createSession();
    const pastResult = await assistant.handleCommand({ sessionId, transcript: 'Birthday on 2020-01-01 for 7 in Cuttack 5000 INR' });
    assert.equal(pastResult.actions.length, 0);
    assert.match(pastResult.replyText, /future date/i);

    const savedResult = await assistant.handleCommand({ sessionId, transcript: 'Use 2027-01-16' });
    const saved = await context.store.getEvent(savedResult.actions[0].result.eventId);
    assert.equal(saved.startTime, '18:00');
    assert.equal(saved.endTime, '21:00');
    assert.equal(saved.location.maxDistanceKm, 15);
    assert.deepEqual(saved.menu, ['Vegetarian']);
    assert.match(savedResult.actions[0].result.assumptionsText, /Assumed 6-9 PM, veg-friendly, 15 km/);
  } finally {
    await context.cleanup();
  }
});

test('DEMO_MODE retains eventType across multi-turn clarification', async () => {
  const context = await temporaryStore();
  try {
    process.env.DEMO_MODE = 'true';
    const assistant = createVoiceAssistant({ store: context.store });
    const { sessionId } = assistant.createSession();
    const first = await assistant.handleCommand({ sessionId, transcript: 'Plan a birthday' });
    assert.equal(first.actions.length, 0);
    assert.match(first.replyText, /future date/i);

    const second = await assistant.handleCommand({ sessionId, transcript: 'Saturday, 7 guests, 5000 INR, Cuttack' });
    assert.equal(second.actions[0].type, 'create_or_update_event');
    assert.equal(second.actions[1].type, 'search_venues');
    const saved = await context.store.getEvent(second.actions[0].result.eventId);
    assert.equal(saved.eventType, 'birthday');
    assert.equal(saved.guestCount, 7);
    assert.equal(saved.location.city, 'Cuttack');
  } finally {
    await context.cleanup();
  }
});

test('known slots are merged across turns, never re-asked, and spokenText stays under 25 words', async () => {
  const context = await temporaryStore();
  try {
    const prompts = [];
    const assistant = createVoiceAssistant({
      store: context.store,
      geocode: async () => ({ lat: 20.4625, lng: 85.8825, displayName: 'Cuttack' }),
      venueDiscovery: async () => ({
        recommended: [{ venueId: randomUUID(), name: 'River Terrace', distanceKm: 4.1, estimatedTotalCost: 3500, budgetStatus: 'within' }],
        overBudget: [],
        budgetUnknown: [],
        filteredOut: 0,
        totalCandidates: 1,
        summary: 'Found 1 venue',
        sourcesUsed: ['test'],
        warnings: [],
      }),
      functionCallGenerator: async (prompt, _decls, { slots }) => {
        prompts.push(prompt);
        return {
          functionCalls: [{ name: 'create_or_update_event', args: { ...slots } }],
          text: '',
        };
      },
    });
    const { sessionId } = assistant.createSession();

    const first = await assistant.handleCommand({ sessionId, transcript: 'Birthday for 7 guests in Cuttack' });
    assert.equal(first.actions.length, 0);
    assert.equal(first.replyText.split('?').length - 1, 1);
    assert.doesNotMatch(first.replyText, /event type|guest count|city/i);
    assert.match(first.replyText, /future date.*total budget/i);
    assert.ok(first.spokenText.split(/\s+/).filter(Boolean).length <= 25);

    const second = await assistant.handleCommand({ sessionId, transcript: 'Saturday, 5000' });
    assert.equal(second.actions[0].type, 'create_or_update_event');
    assert.equal(second.actions[1].type, 'search_venues');
    assert.match(second.replyText, /River Terrace/);
    assert.ok(second.spokenText.split(/\s+/).filter(Boolean).length <= 25);
    assert.match(prompts[1], /"guestCount":7/);
    assert.match(prompts[1], /"city":"Cuttack"/);
  } finally {
    await context.cleanup();
  }
});

test('repeated assistant reply triggers one regeneration and duplicate clientMessageId is ignored', async () => {
  const context = await temporaryStore();
  try {
    let modelCalls = 0;
    const seenPrompts = [];
    const assistant = createVoiceAssistant({
      store: context.store,
      functionCallGenerator: async (prompt) => {
        modelCalls += 1;
        seenPrompts.push(prompt);
        if (modelCalls === 1 || modelCalls === 2) {
          return {
            functionCalls: [],
            text: 'I can help pick a theme and color scheme for your party.',
          };
        }
        return {
          functionCalls: [],
          text: 'Try picking an outdoor garden theme and tell me your guest count and budget.',
        };
      },
    });
    const { sessionId } = assistant.createSession();

    const first = await assistant.handleCommand({
      sessionId,
      transcript: 'Give me ideas',
      clientMessageId: 'msg-1',
    });
    const duplicateFirst = await assistant.handleCommand({
      sessionId,
      transcript: 'Give me ideas',
      clientMessageId: 'msg-1',
    });
    assert.equal(modelCalls, 1);
    assert.equal(duplicateFirst.replyText, first.replyText);

    const second = await assistant.handleCommand({
      sessionId,
      transcript: 'Give me more ideas',
      clientMessageId: 'msg-2',
    });
    assert.equal(modelCalls, 3);
    assert.match(seenPrompts[2], /Do not repeat:/);
    assert.notEqual(second.replyText, first.replyText);
    assert.ok(second.spokenText.split(/\s+/).filter(Boolean).length <= 25);
  } finally {
    await context.cleanup();
  }
});

test('greeting variants rotate without repeating consecutive replies', async () => {
  const context = await temporaryStore();
  try {
    const assistant = createVoiceAssistant({
      store: context.store,
      functionCallGenerator: async () => {
        throw new Error('Greetings should not call Gemini');
      },
    });
    const { sessionId } = assistant.createSession();
    const g1 = await assistant.handleCommand({ sessionId, transcript: 'Hi' });
    const g2 = await assistant.handleCommand({ sessionId, transcript: 'Hello' });
    const g3 = await assistant.handleCommand({ sessionId, transcript: 'Hey' });

    assert.notEqual(g1.replyText, g2.replyText);
    assert.notEqual(g2.replyText, g3.replyText);
    assert.notEqual(g1.replyText, g3.replyText);
    assert.ok(g1.spokenText.split(/\s+/).filter(Boolean).length <= 25);
  } finally {
    await context.cleanup();
  }
});
