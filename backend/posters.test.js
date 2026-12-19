import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Resvg } from '@resvg/resvg-js';
import sharp from 'sharp';
import { approveInvitation, createInvitation, previewInvitation, sendInvitations } from './src/invitations.js';
import {
  createPoster,
  contrastRatio,
  generateUnsplashArtwork,
  normalizePosterDesign,
  readPosterJpeg,
  readPosterPng,
  renderPosterSvg,
  resolvePosterArtwork,
  selectPosterVariant,
  wrapPosterText,
} from './src/posters.js';
import { createEventStore } from './src/store.js';
import { createVoiceAssistant } from './src/voice.js';
import { createApp } from './index.js';

const temporaryDirectories = [];

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'party-poster-test-'));
  temporaryDirectories.push(directory);
  return directory;
}

after(async () => {
  await Promise.all(temporaryDirectories.map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

function posterDesign(overrides = {}) {
  return {
    palette: { bg: '#FFF9F0', primary: '#315B4B', accent: '#A33B52', text: '#202820' },
    fontPair: 'Playfair Display + DM Sans',
    imagePrompt: 'Botanical garden lights at dusk with elegant natural details',
    motif: 'Garden gathering',
    tagline: 'An evening under the stars',
    layout: 'hero',
    ...overrides,
  };
}

function mockArtwork() {
  const data = new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="#315B4B"/></svg>').render().asPng();
  return { mimeType: 'image/png', data };
}

function eventRecord(overrides = {}) {
  const venueId = randomUUID();
  return {
    id: randomUUID(),
    eventType: 'Birthday <Party> & Friends',
    date: '2027-01-16',
    startTime: '17:00',
    endTime: '21:00',
    guestCount: 12,
    hostName: 'Mina',
    theme: 'Garden <Gathering> & Dinner',
    vibe: 'Casual',
    menu: ['Vegetarian'],
    budget: { amount: 15000, currency: 'INR' },
    location: { city: 'Bhubaneswar', address: 'Garden Lane', maxDistanceKm: 30 },
    contactPreferences: { allowEmail: true, allowWhatsApp: true },
    userContacts: [],
    selectedVenueId: venueId,
    venueResults: {
      all: [{
        venueId,
        name: 'Garden <Hall> & Cafe',
        address: '12 Garden Lane, Bhubaneswar',
        lat: 20.2961,
        lng: 85.8245,
      }],
      geocodedLocation: { lat: 20.2961, lng: 85.8245 },
    },
    guests: [{
      id: randomUUID(),
      name: 'Asha',
      email: 'asha@example.test',
      phone: null,
      optedOut: false,
      inviteToken: randomBytes(24).toString('base64url'),
      rsvpToken: randomBytes(24).toString('base64url'),
      optOutToken: randomBytes(24).toString('base64url'),
    }],
    invitationDesign: null,
    ...overrides,
  };
}

test('invalid font and low-contrast design tokens are normalized to safe local choices', () => {
  const design = normalizePosterDesign(posterDesign({
    palette: { bg: '#FFFFFF', primary: '#FFFFFF', accent: '#FFFFFF', text: '#FFFFFF' },
    fontPair: '<script>remote-font</script>',
    layout: 'unknown',
  }));
  assert.equal(design.fontPair, 'Playfair Display + DM Sans');
  assert.equal(design.layout, 'hero');
  assert.ok(contrastRatio(design.palette.text, design.palette.bg) >= 4.5);
  assert.ok(contrastRatio(design.palette.primary, design.palette.bg) >= 4.5);
  assert.ok(contrastRatio(design.palette.accent, design.palette.bg) >= 4.5);
});

test('invalid art-direction JSON is retried and unsafe design tokens are normalized', async () => {
  const directory = await temporaryDirectory();
  const store = createEventStore({ directory });
  const event = eventRecord();
  await store.createEvent(event);
  let calls = 0;
  const roles = [];
  const poster = await createPoster(event.id, { imageSource: 'gradient' }, {
    store,
    posterDirectory: join(directory, 'posters'),
    assetDirectory: join(directory, 'poster-assets'),
    designGenerator: async (role) => {
      calls += 1;
      roles.push(role);
      if (calls === 1) return '```json\n{invalid json';
      return posterDesign({
        palette: { bg: 'not-a-color', primary: '#FFFFFF', accent: '#FFFFFF', text: '#333333' },
        fontPair: 'Remote Font + Unsafe',
        imagePrompt: 'People with faces and lettering',
      });
    },
  });

  assert.equal(calls, 2);
  assert.deepEqual(roles, ['ArtDirector', 'ArtDirector']);
  assert.equal(poster.variants[0].design.fontPair, 'Playfair Display + DM Sans');
  assert.doesNotMatch(poster.variants[0].design.imagePrompt, /people|faces|lettering/i);
  assert.equal(poster.variants[0].design.textScrim, true);
  assert.equal(poster.variants[0].design.palette.bg, '#17202E');
});

test('poster text with low contrast receives a stronger scrim', () => {
  const event = eventRecord();
  const design = normalizePosterDesign(posterDesign({
    palette: { bg: '#FFFFFF', primary: '#315B4B', accent: '#A33B52', text: '#555555' },
  }), event);
  const svg = renderPosterSvg(event, design);
  assert.equal(design.textScrim, true);
  assert.match(svg, /fill-opacity="0\.86"/);
  assert.ok(contrastRatio(design.textColor, '#595959') >= 4.5);
});

test('an invalid image response falls through to the procedural artwork', async () => {
  const directory = await temporaryDirectory();
  const artwork = await resolvePosterArtwork(eventRecord(), posterDesign(), 'stock', {
    assetDirectory: join(directory, 'poster-assets'),
    stockImageGenerator: async () => ({ mimeType: 'image/png', data: Buffer.from('not an image') }),
  });
  assert.equal(artwork.source, 'gradient');
  assert.match(artwork.warnings[0], /unsupported image/i);
  assert.equal(artwork.data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
});

test('stock failure uses the offline procedural fallback', async () => {
  const directory = await temporaryDirectory();
  const attempted = [];
  const artwork = await resolvePosterArtwork(eventRecord(), posterDesign(), 'stock', {
    assetDirectory: join(directory, 'poster-assets'),
    stockImageGenerator: async () => {
      attempted.push('stock');
      throw new Error('Unsplash unavailable');
    },
  });
  assert.deepEqual(attempted, ['stock']);
  assert.equal(artwork.source, 'gradient');
  assert.equal(artwork.warnings.length, 1);
});

test('long text wraps, and user content is escaped in the generated SVG', () => {
  const lines = wrapPosterText('A very long venue address for a celebration near the riverside', 16);
  assert.ok(lines.length > 2);
  assert.ok(lines.every((line) => Array.from(line).length <= 16));

  const event = eventRecord({
    eventType: 'Sarah <script>alert("x")</script> & friends',
    venueResults: {
      all: [{
        venueId: 'venue',
        name: 'Garden <Hall> & Cafe',
        address: `${'12 <Main> Street & Park Riverside '.repeat(7)}End`,
      }],
    },
    selectedVenueId: 'venue',
  });
  const svg = renderPosterSvg(event, posterDesign());
  assert.match(svg, /Sarah/);
  assert.match(svg, /&lt;script&gt;/);
  assert.match(svg, /&amp; friends/);
  assert.match(svg, /Garden &lt;Hall&gt; &amp; Cafe/);
  assert.match(svg, /12 &lt;Main&gt; Street &amp; Park Riverside/);
  assert.doesNotMatch(svg, /<script>/);
});

test('wrapped tagline and title have enough vertical separation in square posters', () => {
  const design = posterDesign({
    tagline: 'An evening beneath the stars celebrating Sarah with friends and family',
  });
  const event = eventRecord({
    eventType: "Sarah's unforgettable garden birthday celebration",
  });
  const svg = renderPosterSvg(event, design, 'square');
  const baselines = (role) => [...svg.matchAll(
    new RegExp(`<text data-role="${role}"[^>]*\\by="([\\d.]+)"`, 'g'),
  )].map((match) => Number(match[1]));
  const tagline = baselines('tagline');
  const title = baselines('title');
  const theme = baselines('theme');

  assert.equal(tagline.length, 2);
  assert.equal(title.length, 2);
  assert.ok(title[0] - tagline[tagline.length - 1] >= 70);
  assert.ok(theme[0] - title[title.length - 1] >= 70);
});

test('poster creation returns a real PNG buffer and persists its public image id', async () => {
  const directory = await temporaryDirectory();
  const posterDirectory = join(directory, 'posters');
  const store = createEventStore({ directory });
  const event = eventRecord();
  await store.createEvent(event);

  const poster = await createPoster(event.id, { style: 'square' }, {
    store,
    posterDirectory,
    designGenerator: async () => posterDesign(),
    stockImageGenerator: async () => mockArtwork(),
  });
  assert.equal(poster.style, 'square');
  assert.equal(poster.pngBuffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(poster.variants.length, 3);
  assert.match(poster.svg, /Birthday &lt;Party&gt;/);
  assert.match(poster.svg, /&amp; Friends/);
  assert.match(poster.pngUrl, new RegExp(`/api/posters/${poster.posterId}\\.png$`));
  assert.deepEqual(await readPosterPng(poster.posterId, { posterDirectory }), poster.pngBuffer);
  const jpeg = await readPosterJpeg(poster.posterId, { posterDirectory });
  assert.equal((await sharp(jpeg).metadata()).format, 'jpeg');
  const expectedDimensions = { feed: [1080, 1350], story: [1080, 1920], square: [1080, 1080] };
  for (const [size, [width, height]] of Object.entries(expectedDimensions)) {
    const asset = poster.variants[0].sizes[size];
    const metadata = await sharp(await readPosterPng(asset.posterId, { posterDirectory })).metadata();
    assert.deepEqual([metadata.width, metadata.height], [width, height]);
  }

  const app = createApp({ store, posterOptions: { posterDirectory } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${poster.pngUrl}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.match(response.headers.get('cache-control'), /immutable/);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), poster.pngBuffer);

    const jpegResponse = await fetch(`http://127.0.0.1:${server.address().port}${poster.variants[0].jpegUrl}`);
    assert.equal(jpegResponse.status, 200);
    assert.equal(jpegResponse.headers.get('content-type'), 'image/jpeg');

    const selectionResponse = await fetch(`http://127.0.0.1:${server.address().port}/api/events/${event.id}/poster/select`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variantId: poster.variants[1].variantId }),
    });
    assert.equal(selectionResponse.status, 200);
    assert.equal((await selectionResponse.json()).posterId, poster.variants[1].sizes.feed.posterId);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('a saved event can generate an image poster before venue selection', async () => {
  const directory = await temporaryDirectory();
  const store = createEventStore({ directory });
  const event = eventRecord({ selectedVenueId: null, venueResults: null });
  await store.createEvent(event);

  const poster = await createPoster(event.id, {}, {
    store,
    posterDirectory: join(directory, 'posters'),
    designGenerator: async () => posterDesign(),
    stockImageGenerator: async () => mockArtwork(),
  });

  assert.match(poster.svg, /Venue to be confirmed/);
  assert.equal(poster.pngBuffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal((await store.getEvent(event.id)).poster.posterId, poster.posterId);
  const selected = await selectPosterVariant(event.id, poster.variants[1].variantId, { store });
  assert.equal(selected.posterId, poster.variants[1].sizes.feed.posterId);
  assert.equal((await store.getEvent(event.id)).poster.activeVariantId, poster.variants[1].variantId);
});

test('poster generation is rate-limited to ten requests per event per hour', async () => {
  const directory = await temporaryDirectory();
  const store = createEventStore({ directory });
  const event = eventRecord();
  await store.createEvent(event);
  const app = createApp({
    store,
    posterCreator: async () => ({
      posterId: randomBytes(32).toString('base64url'),
      pngUrl: '/api/posters/unused.png',
      svg: '<svg />',
      pngBuffer: Buffer.from('png'),
    }),
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const statuses = [];
    for (let index = 0; index < 11; index += 1) {
      const response = await fetch(`${baseUrl}/api/events/${event.id}/poster`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ style: 'portrait' }),
      });
      statuses.push(response.status);
    }
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(201));
    assert.equal(statuses[10], 429);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('voice adapter routes the poster intent through the poster service', async () => {
  const directory = await temporaryDirectory();
  const store = createEventStore({ directory });
  const event = eventRecord();
  await store.createEvent(event);
  let received;
  const assistant = createVoiceAssistant({
    store,
    functionCallGenerator: async () => ({
      functionCalls: [{ name: 'design_poster', args: { style: 'square' } }],
    }),
    posterCreator: async (eventId, input) => {
      received = { eventId, input };
      return {
        posterId: randomBytes(32).toString('base64url'),
        pngUrl: '/api/posters/mock.png',
        svg: '<svg />',
        pngBuffer: Buffer.from('not returned to voice'),
      };
    },
  });
  const { sessionId } = assistant.createSession({ eventId: event.id });
  const reply = await assistant.handleCommand({
    sessionId,
    transcript: 'Design a square poster for this event.',
  });
  assert.equal(received.eventId, event.id);
  assert.equal(received.input.style, 'square');
  assert.equal(reply.actions[0].type, 'design_poster');
  assert.equal('pngBuffer' in reply.actions[0].result, false);

  const modernReply = await assistant.handleCommand({
    sessionId,
    transcript: 'Make the poster more modern and elegant.',
  });
  assert.equal(modernReply.actions[0].type, 'design_poster');
});

test('voice adapter forwards style feedback to poster service', async () => {
  const directory = await temporaryDirectory();
  const store = createEventStore({ directory });
  const event = eventRecord();
  await store.createEvent(event);
  let received;
  const assistant = createVoiceAssistant({
    store,
    functionCallGenerator: async () => ({
      functionCalls: [{ name: 'design_poster', args: { feedback: 'more modern and elegant' } }],
    }),
    posterCreator: async (eventId, input) => {
      received = { eventId, input };
      return {
        posterId: randomBytes(32).toString('base64url'),
        pngUrl: '/api/posters/mock.png',
        svg: '<svg />',
        pngBuffer: Buffer.from('not returned to voice'),
      };
    },
  });
  const { sessionId } = assistant.createSession({ eventId: event.id });
  const reply = await assistant.handleCommand({
    sessionId,
    transcript: 'Make the poster more modern and elegant.',
  });
  assert.equal(received.eventId, event.id);
  assert.equal(received.input.feedback, 'more modern and elegant');
  assert.equal(reply.actions[0].type, 'design_poster');
});

test('Brevo poster attachment is added only after the invitation is approved and confirmed', async () => {
  const directory = await temporaryDirectory();
  const posterDirectory = join(directory, 'posters');
  const store = createEventStore({ directory });
  const event = eventRecord({
    guests: [{
      id: randomUUID(),
      name: 'Asha',
      email: 'asha@example.test',
      phone: '+919876543210',
      optedOut: false,
      inviteToken: randomBytes(24).toString('base64url'),
      rsvpToken: randomBytes(24).toString('base64url'),
      optOutToken: randomBytes(24).toString('base64url'),
    }],
  });
  await store.createEvent(event);
  const poster = await createPoster(event.id, {}, {
    store,
    posterDirectory,
    designGenerator: async () => posterDesign(),
    stockImageGenerator: async () => mockArtwork(),
  });
  const draft = await createInvitation(event.id, { hostName: 'Mina' }, {
    store,
    designGenerator: async () => ({
      palette: posterDesign().palette,
      fontPair: 'Playfair Display + Lato',
      emoji: '🌿',
      motif: 'Garden leaves',
      tagline: 'An evening under the stars',
      tone: 'warm',
      headline: 'Join us outdoors',
    }),
    publicBaseUrl: 'https://party.example',
  });
  const sendOptions = {
    store,
    apiKey: 'mock-brevo-key',
    senderEmail: 'host@example.test',
    publicBaseUrl: 'https://party.example',
    posterReader: (posterId) => readPosterPng(posterId, { posterDirectory }),
    wait: async () => {},
  };
  let sendCalls = 0;
  await assert.rejects(
    sendInvitations(event.id, {
      designId: draft.designId,
      confirm: true,
      confirmationCode: 'a-valid-looking-confirmation-code',
    }, {
      ...sendOptions,
      fetchImpl: async () => { sendCalls += 1; throw new Error('Must not send'); },
    }),
    (error) => error.status === 409,
  );
  assert.equal(sendCalls, 0);

  await previewInvitation(event.id, { store, publicBaseUrl: 'https://party.example' });
  await approveInvitation(event.id, { designId: draft.designId, approved: true }, { store });
  const preview = await previewInvitation(event.id, { store, publicBaseUrl: 'https://party.example' });
  let sentPayload;
  const result = await sendInvitations(event.id, {
    designId: draft.designId,
    confirm: true,
    confirmationCode: preview.confirmationCode,
  }, {
    ...sendOptions,
    fetchImpl: async (_url, options) => {
      sendCalls += 1;
      sentPayload = JSON.parse(options.body);
      return { ok: true, status: 201, json: async () => ({ messageId: 'mock-message' }) };
    },
  });

  assert.equal(result.deliveries[0].status, 'sent');
  assert.equal(sendCalls, 1);
  assert.equal(sentPayload.attachment[0].name, 'event-poster.png');
  assert.ok(sentPayload.attachment[0].content.length > 100);
  assert.match(sentPayload.htmlContent, /<img src="https:\/\/party\.example\/api\/posters\//);
  assert.match(decodeURIComponent(result.whatsappLinks[0].url), /\/api\/posters\/.+\.png/);
});

test('Unsplash stock image search skips unsafe photos, validates image bytes, and integrates with resolvePosterArtwork', async () => {
  const directory = await temporaryDirectory();
  const sample = await mockArtwork();
  const previousKey = process.env.UNSPLASH_ACCESS_KEY;
  process.env.UNSPLASH_ACCESS_KEY = 'unsplash-mock-key';
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url: String(url), headers: options.headers });
    if (String(url).startsWith('https://api.unsplash.com/search/photos')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [
            {
              alt_description: 'Smiling people at a party',
              urls: { regular: 'https://images.unsplash.com/unsafe-people' },
            },
            {
              alt_description: 'Warm string lights in a backyard garden',
              urls: { regular: 'https://images.unsplash.com/photo-123' },
              user: { name: 'Asha Roy' },
              links: { html: 'https://unsplash.com/photos/photo-123' },
            },
          ],
        }),
      };
    }
    if (String(url) === 'https://images.unsplash.com/photo-123') {
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'image/png' : null) },
        arrayBuffer: async () => sample.data,
      };
    }
    throw new Error(`Unexpected URL ${url}`);
  };
  try {
    const direct = await generateUnsplashArtwork(eventRecord(), posterDesign(), { fetchImpl });
    assert.equal(direct.source, 'stock');
    assert.equal(direct.credit.photographer, 'Asha Roy');
    assert.equal(requests[0].headers.Authorization, 'Client-ID unsplash-mock-key');

    const resolved = await resolvePosterArtwork(eventRecord(), posterDesign(), 'stock', {
      assetDirectory: join(directory, 'poster-assets'),
      fetchImpl,
    });
    assert.equal(resolved.source, 'stock');
    assert.equal(resolved.credit.photographer, 'Asha Roy');
  } finally {
    if (previousKey === undefined) delete process.env.UNSPLASH_ACCESS_KEY;
    else process.env.UNSPLASH_ACCESS_KEY = previousKey;
  }
});
