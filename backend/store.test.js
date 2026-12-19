import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createEventStore } from './src/store.js';

const temporaryDirectories = [];

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'party-supabase-test-'));
  temporaryDirectories.push(directory);
  return directory;
}

after(async () => {
  await Promise.all(temporaryDirectories.map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

function mockResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? 'OK' : 'Created',
    json: async () => payload,
  };
}

test('Supabase store persists and updates the complete event JSON with server-only credentials', async () => {
  const directory = await temporaryDirectory();
  const rows = new Map();
  let requestCount = 0;
  const store = createEventStore({
    directory,
    dataStore: 'supabase',
    supabaseUrl: 'https://project-id.supabase.co',
    supabaseSecretKey: 'mock-supabase-secret',
    fetchImpl: async (urlValue, options) => {
      requestCount += 1;
      const url = new URL(urlValue);
      assert.equal(options.headers.apikey, 'mock-supabase-secret');
      assert.equal(options.headers.Authorization, 'Bearer mock-supabase-secret');
      assert.equal(url.pathname, '/rest/v1/events');

      if (options.method === 'POST') {
        const [row] = JSON.parse(options.body);
        rows.set(row.id, { ...row, created_at: new Date().toISOString() });
        return mockResponse(null, 201);
      }

      const idFilter = url.searchParams.get('id');
      if (options.method === 'PATCH') {
        const id = idFilter.slice(3);
        const current = rows.get(id);
        if (!current) return mockResponse([]);
        const update = JSON.parse(options.body);
        const next = { ...current, ...update };
        rows.set(id, next);
        return mockResponse([next]);
      }

      const matching = idFilter
        ? [rows.get(idFilter.slice(3))].filter(Boolean)
        : [...rows.values()];
      return mockResponse(matching);
    },
  });
  const event = {
    id: '273bd5c5-d2ac-4a56-a2e4-5e310fe1500b',
    guests: [{ id: 'guest-1', name: 'Asha', phone: '+919876543210' }],
    venueResults: { all: [{ venueId: 'venue-1', name: 'Garden Hall' }] },
    invitationDesign: { designId: 'design-1' },
    poster: { posterId: 'poster-1' },
    rsvps: [{ response: 'yes' }],
  };

  await store.createEvent(event);
  assert.deepEqual(await store.getEvent(event.id), event);
  const updated = await store.updateEvent(event.id, (current) => ({ ...current, selectedVenueId: 'venue-1' }));
  assert.equal(updated.selectedVenueId, 'venue-1');
  assert.equal((await store.getAllEvents()).length, 1);
  assert.equal(requestCount, 5);
  assert.equal(store.mode, 'supabase');
  assert.equal(store.isConfigured, true);
});

test('Supabase mode fails clearly rather than silently switching to local JSON', async () => {
  const store = createEventStore({
    directory: await temporaryDirectory(),
    dataStore: 'supabase',
    supabaseUrl: '',
    supabaseSecretKey: '',
    fetchImpl: async () => { throw new Error('Must not call fetch'); },
  });

  await assert.rejects(
    store.getEvent('273bd5c5-d2ac-4a56-a2e4-5e310fe1500b'),
    (error) => error.status === 503 && /SUPABASE_URL/.test(error.message),
  );
});

test('Supabase mode rejects publishable key placed in SUPABASE_URL', async () => {
  const store = createEventStore({
    directory: await temporaryDirectory(),
    dataStore: 'supabase',
    supabaseUrl: 'sb_publishable_example_key',
    supabaseSecretKey: 'sb_secret_example_key',
    fetchImpl: async () => { throw new Error('Must not call fetch'); },
  });

  assert.equal(store.isConfigured, false);
  await assert.rejects(
    store.getEvent('273bd5c5-d2ac-4a56-a2e4-5e310fe1500b'),
    (error) => error.status === 503 && /project URL/i.test(error.message),
  );
});
