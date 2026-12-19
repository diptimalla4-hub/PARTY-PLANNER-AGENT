import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createApp } from './index.js';
import { createEventStore } from './src/store.js';

const temporaryDirectories = [];

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'party-event-link-test-'));
  temporaryDirectories.push(directory);
  return directory;
}

after(async () => {
  await Promise.all(temporaryDirectories.map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

function extractedIntake() {
  return {
    eventType: 'Birthday',
    date: '2027-01-16',
    startTime: '17:00',
    endTime: '21:00',
    guestCount: 12,
    hostName: 'Sarah',
    theme: 'Garden party',
    vibe: 'Casual',
    menu: ['Vegetarian'],
    budget: { amount: 15000, currency: 'INR' },
    location: { city: 'Bhubaneswar', maxDistanceKm: 30 },
    contactPreferences: { allowEmail: false, allowWhatsApp: false },
    userContacts: [],
  };
}

test('planner creates and returns a saved event id before planning the extracted party', async () => {
  const store = createEventStore({ directory: await temporaryDirectory() });
  let plannedGoal;
  const app = createApp({
    store,
    eventExtractor: async () => ({ intake: extractedIntake() }),
    planner: async (goal, onProgress, context) => {
      plannedGoal = { goal, context };
      onProgress([{ id: 'planner', agent: 'planner', label: 'Build plan', status: 'done' }]);
      return {
        taskPlan: [{ id: 'planner', agent: 'planner', label: 'Build plan', status: 'done' }],
        research: {},
        plan: {},
        invitation: {},
        review: {},
        reviewHistory: [],
        reviewLoops: 0,
      };
    },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/plan-party`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        goal: 'Sarah birthday, 12 guests, garden party, budget ₹15,000.',
        contactPreferences: { allowEmail: true, allowWhatsApp: true },
      }),
    });
    const stream = await response.text();
    const eventId = stream.match(/event: event_saved\ndata: \{"eventId":"([^"]+)"\}/)?.[1];
    const saved = await store.getEvent(eventId);

    assert.equal(response.status, 200);
    assert.ok(eventId);
    assert.match(stream, /event: complete/);
    assert.equal(saved.sourceGoal, 'Sarah birthday, 12 guests, garden party, budget ₹15,000.');
    assert.deepEqual(saved.contactPreferences, { allowEmail: true, allowWhatsApp: true });
    assert.equal(plannedGoal.context.budgetAmount, 15000);
    assert.match(plannedGoal.goal, /Original request details/);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('planner asks for missing required details before creating an event', async () => {
  const store = createEventStore({ directory: await temporaryDirectory() });
  const app = createApp({
    store,
    eventExtractor: async () => ({
      needsClarification: true,
      field: 'budget.amount',
      question: 'What is your budget?',
    }),
    planner: async () => { throw new Error('Planning must wait for clarification.'); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/plan-party`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ goal: 'Outdoor birthday for 12 next Saturday.' }),
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.needsClarification, true);
    assert.equal(payload.field, 'budget.amount');
    assert.equal((await store.getAllEvents()).length, 0);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});

test('planner retains previous answers across multiple clarification turns', async () => {
  const store = createEventStore({ directory: await temporaryDirectory() });
  let extractedGoal = '';
  const app = createApp({
    store,
    eventExtractor: async (goal) => {
      extractedGoal = goal;
      return {
        needsClarification: true,
        field: 'location.city',
        question: 'Which city or address should I use?',
      };
    },
    planner: async () => { throw new Error('Planning must wait for clarification.'); },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));

  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/plan-party`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        goal: 'Birthday for 6 friends, budget 5000 INR.',
        clarifications: [
          { question: 'What date is the party?', answer: '2026-12-26' },
          { question: 'What time should it start?', answer: '18:00' },
        ],
      }),
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.needsClarification, true);
    assert.match(extractedGoal, /Birthday for 6 friends/);
    assert.match(extractedGoal, /What date is the party\?[\s\S]*2026-12-26/);
    assert.match(extractedGoal, /What time should it start\?[\s\S]*18:00/);
    assert.equal((await store.getAllEvents()).length, 0);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
