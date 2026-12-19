import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractEventFromGoal } from './src/eventExtraction.js';

const now = new Date('2026-12-18T12:00:00.000Z');

function extraction(overrides = {}) {
  return {
    eventType: 'Birthday',
    date: '2026-12-26',
    startTime: '17:00',
    endTime: '21:00',
    guestCount: 12,
    hostName: 'Sarah',
    theme: 'Garden party',
    vibe: 'Casual',
    menu: ['Vegetarian'],
    budget: { amount: 15000, currency: 'INR' },
    location: { city: 'Bhubaneswar', address: null, maxDistanceKm: 30 },
    ...overrides,
  };
}

test('extracts event facts into a validated saved-event intake without sending contacts', async () => {
  let promptText;
  const result = await extractEventFromGoal('Birthday for Sarah on next Saturday from 5 to 9, 12 guests, ₹15,000, Bhubaneswar.', {
    now,
    generateJson: async (agent, prompt, schema) => {
      assert.equal(agent, 'EventIntake');
      promptText = prompt;
      return schema.parse(extraction());
    },
  });

  assert.match(promptText, /2026-12-18/);
  assert.deepEqual(result.intake.budget, { amount: 15000, currency: 'INR' });
  assert.equal(result.intake.location.city, 'Bhubaneswar');
  assert.deepEqual(result.intake.contactPreferences, { allowEmail: false, allowWhatsApp: false });
  assert.deepEqual(result.intake.userContacts, []);
});

test('asks for all missing required details in one clarification and supplies defaults', async () => {
  const result = await extractEventFromGoal('Outdoor party next Saturday 5 to 9 for 12 in Bhubaneswar.', {
    now,
    generateJson: async (_agent, _prompt, schema) => schema.parse(extraction({
      eventType: null,
      date: null,
      startTime: null,
      endTime: null,
      guestCount: null,
      budget: { amount: null, currency: null },
      location: { city: null, address: null, maxDistanceKm: null },
    })),
  });

  assert.equal(result.needsClarification, true);
  assert.deepEqual(result.field.split(','), ['eventType', 'date', 'guestCount', 'budget.amount', 'location.city']);
  assert.equal(result.question.split('?').length - 1, 1);
  assert.match(result.question, /event type.*future date.*guest count.*total budget.*city/i);

  const defaulted = await extractEventFromGoal(
    'Birthday for 12 on 2026-12-26 in Bhubaneswar with INR 15000.',
    {
      now,
      generateJson: async (_agent, _prompt, schema) => schema.parse(extraction({
        startTime: null,
        endTime: null,
        menu: [],
        location: { city: 'Bhubaneswar', address: null, maxDistanceKm: null },
      })),
    },
  );
  assert.equal(defaulted.intake.startTime, '18:00');
  assert.equal(defaulted.intake.endTime, '21:00');
  assert.deepEqual(defaulted.intake.menu, ['Vegetarian']);
  assert.equal(defaulted.intake.location.maxDistanceKm, 15);
});

test('normalizes alternate model keys and recovers budget facts from the user request', async () => {
  const result = await extractEventFromGoal(
    'Birthday for 6 friends in Bhubaneswar on 2027-01-16, 5 PM to 9 PM, budget 4000rs.',
    {
      now,
      generateJson: async (_agent, _prompt, schema) => schema.parse({
        event_type: 'Birthday',
        event_date: '2027-01-16',
        event_time: '5 PM to 9 PM',
        guest_count: 6,
        city: 'Bhubaneswar',
        theme: 'Garden party',
        vibe: 'Casual',
      }),
    },
  );

  assert.ok(result.intake);
  assert.equal(result.intake.eventType, 'Birthday');
  assert.equal(result.intake.startTime, '17:00');
  assert.equal(result.intake.endTime, '21:00');
  assert.equal(result.intake.guestCount, 6);
  assert.deepEqual(result.intake.budget, { amount: 4000, currency: 'INR' });
  assert.equal(result.intake.location.city, 'Bhubaneswar');
});
