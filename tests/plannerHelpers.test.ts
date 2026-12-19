import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildSpeechUtterance,
  computePollDelayMs,
  deriveLeftPanelSummary,
  deriveQuickPrompts,
  executeWithSessionRetry,
  formatBudgetFitLabel,
  nextHealthState,
  pickPreferredVoice,
  stageForActionType,
} from '../src/lib/plannerHelpers.ts';
import { createVoiceSession, getHealth, sendChatMessage } from '../src/api/client.ts';

test('tool-to-card mapping covers all Poppy stages and budget fit formats', () => {
  assert.equal(stageForActionType('create_or_update_event'), 'event');
  assert.equal(stageForActionType('search_venues'), 'venue');
  assert.equal(stageForActionType('list_guests'), 'guests');
  assert.equal(stageForActionType('design_invitation'), 'invitation');
  assert.equal(stageForActionType('design_poster'), 'poster');
  assert.equal(stageForActionType('send_invitations'), 'sent');
  assert.equal(stageForActionType('get_rsvp_summary'), 'rsvps');

  assert.equal(formatBudgetFitLabel({ budgetFitPercent: 42 }), '42% budget fit');
  assert.equal(formatBudgetFitLabel({ budgetDifferencePercent: -35 }), '35% under budget');
  assert.equal(formatBudgetFitLabel({ budgetDifferencePercent: 18 }), '18% over budget');
});

test('left-panel summary derives counts, budget cap progress, and over-budget flag', () => {
  const status = {
    event: {
      eventId: 'evt-1',
      eventType: 'Birthday',
      date: '2027-01-16',
      startTime: '18:00',
      endTime: '21:00',
      guestCount: 7,
      budget: { amount: 5000, currency: 'INR' },
      location: { city: 'Cuttack', maxDistanceKm: 15 },
    },
    stages: {
      event: 'done' as const,
      venue: 'done' as const,
      guests: 'pending' as const,
      invitation: 'pending' as const,
      poster: 'pending' as const,
      sent: 'pending' as const,
      rsvps: 'pending' as const,
    },
    rsvpSummary: { counts: { yes: 4, unanswered: 3 } },
    budgetSpent: 6000,
    demoMode: true,
  };

  const summary = deriveLeftPanelSummary(status, 'evt-1', Date.parse('2027-01-10T10:00:00Z'));
  assert.ok(summary);
  assert.equal(summary.confirmed, 4);
  assert.equal(summary.awaiting, 3);
  assert.equal(summary.overBudget, true);
  assert.equal(summary.budgetProgress, 100);
  assert.equal(summary.tasksLeft, 5);
  assert.equal(summary.days, 6);
});

test('pickPreferredVoice prioritizes en-IN over fallback voices', () => {
  const voices = [
    { lang: 'en-GB', name: 'UK' },
    { lang: 'en-US', name: 'US', default: true },
    { lang: 'en-IN', name: 'India' },
  ];
  assert.equal(pickPreferredVoice(voices)?.lang, 'en-IN');
});

test('buildSpeechUtterance speaks spokenText using en-IN voice', () => {
  class MockUtterance {
    text: string;
    lang = '';
    voice: { lang: string; name: string } | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }
  const utterance = buildSpeechUtterance(
    'Your event is saved.',
    [{ lang: 'en-US', name: 'US' }, { lang: 'en-IN', name: 'India' }],
    MockUtterance,
  );
  assert.equal(utterance.text, 'Your event is saved.');
  assert.equal(utterance.lang, 'en-IN');
  assert.equal(utterance.voice?.name, 'India');
});

test('executeWithSessionRetry refreshes expired session once and succeeds', async () => {
  let created = 0;
  const seenSessions: string[] = [];
  const result = await executeWithSessionRetry({
    sessionId: 'stale-session',
    hasConfirmationCode: false,
    createSession: async () => {
      created += 1;
      return `fresh-${created}`;
    },
    runCommand: async (id) => {
      seenSessions.push(id);
      if (id === 'stale-session') {
        throw Object.assign(new Error('Voice session expired'), { status: 404 });
      }
      return { ok: true, sessionId: id };
    },
  });
  assert.equal(created, 1);
  assert.deepEqual(seenSessions, ['stale-session', 'fresh-1']);
  assert.equal(result.ok, true);
});

test('health tracker treats 429 as busy and requires two consecutive failures for offline', () => {
  const busyState = nextHealthState({ status: 'connected', consecutiveFailures: 0 }, { ok: false, status: 429, retryAfterSeconds: 8 });
  assert.equal(busyState.status, 'busy');
  assert.equal(busyState.consecutiveFailures, 0);
  assert.equal(busyState.retryAfterSeconds, 8);

  const firstNetFail = nextHealthState({ status: 'connected', consecutiveFailures: 0 }, { ok: false, status: 0 });
  assert.equal(firstNetFail.status, 'connected');
  assert.equal(firstNetFail.consecutiveFailures, 1);

  const secondNetFail = nextHealthState(firstNetFail, { ok: false, status: 503 });
  assert.equal(secondNetFail.status, 'offline');
  assert.equal(secondNetFail.consecutiveFailures, 2);

  const recovered = nextHealthState(secondNetFail, { ok: true });
  assert.equal(recovered.status, 'connected');
  assert.equal(recovered.consecutiveFailures, 0);
});

test('computePollDelayMs backs off 15s -> 30s -> 60s, honors Retry-After, and stops at 5 failures', () => {
  assert.equal(computePollDelayMs({ failures: 0 }), 15_000);
  assert.equal(computePollDelayMs({ failures: 1 }), 15_000);
  assert.equal(computePollDelayMs({ failures: 2 }), 30_000);
  assert.equal(computePollDelayMs({ failures: 3 }), 60_000);
  assert.equal(computePollDelayMs({ failures: 4 }), 60_000);
  assert.equal(computePollDelayMs({ failures: 2, retryAfterSeconds: 45 }), 45_000);
  assert.equal(computePollDelayMs({ failures: 5 }), null);
});

test('client dedupes concurrent StrictMode-style mount requests and retries 429 once after Retry-After', async () => {
  const originalFetch = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(JSON.stringify({ status: 'ok' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const [a, b] = await Promise.all([getHealth(), getHealth()]);
    assert.equal(calls, 1);
    assert.equal(a.status, 'ok');
    assert.equal(b.status, 'ok');

    let sessionCalls = 0;
    globalThis.fetch = (async () => {
      sessionCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return new Response(JSON.stringify({ sessionId: 'sess-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const [s1, s2] = await Promise.all([createVoiceSession(''), createVoiceSession('')]);
    assert.equal(sessionCalls, 1);
    assert.equal(s1.sessionId, 'sess-1');
    assert.equal(s2.sessionId, 'sess-1');

    let chatCalls = 0;
    const retryNotices: number[] = [];
    const callTimes: number[] = [];
    globalThis.fetch = (async () => {
      chatCalls += 1;
      callTimes.push(Date.now());
      if (chatCalls === 1) {
        return new Response(JSON.stringify({ error: 'Too Many Requests' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '1' },
        });
      }
      return new Response(JSON.stringify({ reply: 'Recovered after retry' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const chatResult = await sendChatMessage('Hello', [], undefined, (seconds) => retryNotices.push(seconds));
    assert.equal(chatCalls, 2);
    assert.deepEqual(retryNotices, [1]);
    assert.equal(chatResult.reply, 'Recovered after retry');
    assert.ok(callTimes[1] - callTimes[0] >= 900, 'Expected retry to wait for Retry-After');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('deriveQuickPrompts updates quick chips with workflow state', () => {
  assert.ok(deriveQuickPrompts({
    eventId: '',
    venues: null,
    selectedVenueId: '',
    eventStatus: null,
  }).includes('Plan a birthday'));

  assert.equal(deriveQuickPrompts({
    eventId: 'evt-1',
    venues: { recommended: [{ venueId: 'v-1' }] },
    selectedVenueId: '',
    eventStatus: null,
  })[0], 'Pick a venue');

  assert.equal(deriveQuickPrompts({
    eventId: 'evt-1',
    venues: { recommended: [{ venueId: 'v-1' }] },
    selectedVenueId: 'v-1',
    eventStatus: null,
  })[0], 'Write an invite');
});
