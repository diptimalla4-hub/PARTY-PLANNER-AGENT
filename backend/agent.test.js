import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { z } from 'zod';
import { chatWithPartyPlanner, generateAgentJson, planParty } from './agent.js';

const originalFetch = globalThis.fetch;
const originalApiKey = process.env.GEMINI_API_KEY;

const orchestration = {
  summary: 'Research options, make the plan, write the invite, then review.',
  steps: [
    { id: 'research', label: 'Find venue, food and decor ideas' },
    { id: 'timeline', label: 'Build the timeline and budget' },
    { id: 'invitation', label: 'Draft the invitation' },
    { id: 'review', label: 'Review the complete plan' },
  ],
};

function research() {
  return {
    summary: 'A garden setting suits this gathering.',
    venueOptions: [{ name: 'Community garden', type: 'Outdoor', estimatedCost: 0, pros: 'Room for guests', caveats: 'Check access rules.' }],
    foodAndDrink: ['Snacks and lemonade'],
    decorIdeas: ['Reusable bunting'],
    assumptions: ['Garden access is available'],
  };
}

function partyPlan(total = 8000) {
  return {
    timeline: [{ time: '4:00 PM', task: 'Welcome guests', owner: 'Host' }],
    checklist: ['Confirm garden access'],
    budgetBreakdown: [{ item: 'Food', estimatedCost: total }],
    estimatedTotal: total,
    assumptions: ['Prices are estimates'],
  };
}

function invitation() {
  return { invitation: 'Join us for a garden party!', guestMessage: 'See you there.', summary: 'Casual and warm.' };
}

function review(approved) {
  return approved
    ? { approved: true, feedback: 'The plan is ready.', issues: [] }
    : { approved: false, feedback: 'Add a rain backup.', issues: ['No wet-weather plan'] };
}

function mockGemini(responses) {
  let callCount = 0;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    const response = responses[callCount++];
    requests.push(JSON.parse(options.body));
    if (response?.httpStatus) {
      return {
        ok: false,
        status: response.httpStatus,
        statusText: response.statusText,
        json: async () => response.payload,
      };
    }
    const text = typeof response === 'string' ? response : JSON.stringify(response);
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
    };
  };
  return { get callCount() { return callCount; }, requests };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = originalApiKey;
});

test('review feedback triggers one revision before approval', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const mock = mockGemini([
    orchestration, research(), partyPlan(), invitation(), review(false),
    { ...partyPlan(10000), checklist: ['Confirm garden access', 'Arrange a covered backup space'] },
    { ...invitation(), invitation: 'Join us for a garden party! A covered space is arranged if it rains.' },
    review(true),
  ]);

  const result = await planParty('Garden birthday for 12 guests, budget ₹15,000.');

  assert.equal(mock.callCount, 8);
  assert.equal(result.reviewLoops, 1);
  assert.equal(result.review.approved, true);
  assert.equal(result.plan.estimatedTotal, 10000);
  assert.equal(result.taskPlan.length, 8);
  assert.ok(result.taskPlan.every((task) => task.status === 'done'));
});

test('accepts fenced JSON with surrounding text and uses distinct role prompts', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const fencedOrchestration = `Plan follows:\n\`\`\`json\n${JSON.stringify(orchestration)}\n\`\`\`\nEnd of plan.`;
  const mock = mockGemini([fencedOrchestration, research(), partyPlan(), invitation(), review(true)]);

  const result = await planParty('Garden birthday for 12 guests.');

  assert.equal(mock.callCount, 5);
  assert.equal(result.review.approved, true);
  const prompts = mock.requests.map((request) => request.systemInstruction.parts[0].text);
  assert.equal(new Set(prompts).size, 5);
});

test('event intake uses an extraction-specific prompt, not the planning orchestrator prompt', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const mock = mockGemini([{ eventType: 'Birthday' }]);

  const result = await generateAgentJson(
    'EventIntake',
    'Extract the event type from the user request.',
    z.object({ eventType: z.string() }),
  );

  const prompt = mock.requests[0].systemInstruction.parts[0].text;
  assert.equal(result.eventType, 'Birthday');
  assert.match(prompt, /Event Intake specialist/);
  assert.doesNotMatch(prompt, /Break the party goal into four concise sequential assignments/);
});

test('normalizes Researcher pros and caveats returned as arrays', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const researchWithLists = research();
  researchWithLists.venueOptions[0].pros = ['Room for guests', 'Outdoor setting'];
  researchWithLists.venueOptions[0].caveats = ['Check access rules'];
  mockGemini([orchestration, researchWithLists, partyPlan(), invitation(), review(true)]);

  const result = await planParty('Garden birthday for 12 guests.');

  assert.equal(result.research.venueOptions[0].pros, 'Room for guests; Outdoor setting');
  assert.equal(result.research.venueOptions[0].caveats, 'Check access rules');
});

test('retries malformed model JSON once', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const mock = mockGemini(['{"summary":', orchestration, research(), partyPlan(), invitation(), review(true)]);

  const result = await planParty('Garden birthday for 12 guests.');

  assert.equal(mock.callCount, 6);
  assert.match(mock.requests[1].contents[0].parts[0].text, /previous response was invalid/i);
  assert.equal(result.review.approved, true);
});

test('stops after two review rounds when issues remain', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const mock = mockGemini([
    orchestration, research(), partyPlan(), invitation(), review(false),
    partyPlan(9000), invitation(), review(false),
    partyPlan(10000), invitation(), review(false),
  ]);

  const result = await planParty('Garden birthday for 12 guests, budget ₹15,000.');

  assert.equal(mock.callCount, 11);
  assert.equal(result.reviewLoops, 2);
  assert.equal(result.reviewHistory.length, 3);
  assert.equal(result.review.approved, false);
  assert.match(result.review.feedback, /maximum of 2 revision rounds/);
  assert.ok(result.taskPlan.some((task) => task.id === 'planner-revision-2'));
});

test('review rejects timeline and invitation times outside or missing the requested event window', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const outsideWindowPlan = {
    ...partyPlan(),
    timeline: [
      { time: '5:00 PM - 9:30 PM', task: 'Garden party', owner: 'Host' },
    ],
  };
  const correctedPlan = {
    ...partyPlan(),
    timeline: [
      { time: '5:00 PM - 6:00 PM', task: 'Welcome guests and dinner', owner: 'Host' },
      { time: '6:00 PM - 9:00 PM', task: 'Celebration and close', owner: 'Host' },
    ],
  };
  const wrongInvitation = {
    invitation: 'Join Sarah at 6:00 PM onwards.',
    guestMessage: 'The party starts at 6 PM.',
    summary: 'A garden party.',
  };
  const correctedInvitation = {
    invitation: 'Join Sarah from 5:00 PM to 9:00 PM.',
    guestMessage: 'The party is from 5:00 PM to 9:00 PM.',
    summary: 'A garden party.',
  };
  const mock = mockGemini([
    orchestration,
    research(),
    outsideWindowPlan,
    wrongInvitation,
    review(true),
    correctedPlan,
    correctedInvitation,
    review(true),
  ]);

  const result = await planParty(
    'Garden birthday for 12 guests on Saturday, December 19, 2026, from 5-9 PM, budget ₹15,000.',
  );

  assert.equal(result.reviewLoops, 1);
  assert.equal(result.review.approved, true);
  assert.ok(result.reviewHistory[0].issues.some((issue) => /timeline entries must stay/i.test(issue)));
  assert.ok(result.reviewHistory[0].issues.some((issue) => /invitation and guest message/i.test(issue)));
  assert.match(mock.requests[5].contents[0].parts[0].text, /requested time range 5:00 PM to 9:00 PM/i);
});

test('unsupported birthday ages from the Researcher and Writer are removed', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const researchWithUnsupportedAge = {
    ...research(),
    summary: 'A garden celebration for Sarah’s 25th birthday; she is also turning 25.',
  };
  const unsupportedAgeInvitation = {
    invitation: 'Celebrate Sarah’s 25th birthday with us!',
    guestMessage: 'Join us for Sarah’s 25th birthday.',
    summary: 'A garden birthday.',
  };
  const mock = mockGemini([orchestration, researchWithUnsupportedAge, partyPlan(), unsupportedAgeInvitation, review(true)]);

  const result = await planParty('Garden birthday for Sarah and 12 guests, budget ₹15,000.');

  assert.equal(result.reviewLoops, 0);
  assert.equal(result.review.approved, true);
  assert.doesNotMatch(result.invitation.invitation, /\b25th birthday\b/i);
  assert.doesNotMatch(result.research.summary, /\b(?:25th birthday|turning 25)\b/i);
  assert.match(result.research.summary, /having a birthday/i);
  assert.equal(mock.callCount, 5);
});

test('retries a Gemini 429 once and returns a readable quota error', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const rateLimit = {
    httpStatus: 429,
    statusText: 'Too Many Requests',
    payload: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } },
  };
  const mock = mockGemini([rateLimit, rateLimit]);

  await assert.rejects(
    planParty('Garden birthday for 12 guests.'),
    (error) => error.status === 429 && /(?:Poppy is busy right now|quota or rate limit reached)/i.test(error.message),
  );
  assert.equal(mock.callCount, 2);
});

test('retries a temporary Gemini service error once', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const serviceUnavailable = {
    httpStatus: 503,
    statusText: 'Service Unavailable',
    payload: { error: { message: 'Temporary high demand' } },
  };
  const mock = mockGemini([serviceUnavailable, orchestration, research(), partyPlan(), invitation(), review(true)]);

  const result = await planParty('Garden birthday for 12 guests.');

  assert.equal(mock.callCount, 6);
  assert.equal(result.review.approved, true);
});

test('retries a network failure once and returns a readable error', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  let callCount = 0;
  globalThis.fetch = async () => {
    callCount += 1;
    throw new Error('offline');
  };

  await assert.rejects(
    planParty('Garden birthday for 12 guests.'),
    (error) => error.status === 503 && /could not reach Gemini/i.test(error.message),
  );
  assert.equal(callCount, 2);
});

test('sends Gemini API key in x-goog-api-key header instead of URL query string', async () => {
  process.env.GEMINI_API_KEY = 'AQ.mock-key';
  let capturedUrl;
  let capturedHeaders;
  globalThis.fetch = async (url, options) => {
    capturedUrl = String(url);
    capturedHeaders = options.headers;
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ ok: true }) }] } }] }),
    };
  };

  const result = await generateAgentJson('Orchestrator', 'Return ok true', z.object({ ok: z.boolean() }));
  assert.equal(result.ok, true);
  assert.equal(capturedHeaders['x-goog-api-key'], 'AQ.mock-key');
  assert.doesNotMatch(capturedUrl, /\?key=/);
});

test('party-planner chat sends prior turns and the current message to Gemini as plain text', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const mock = mockGemini(['For 12 guests, start with a vegetarian menu and a venue near Cuttack.']);

  const reply = await chatWithPartyPlanner('Suggest a menu.', [
    { role: 'assistant', content: 'Welcome to Poppy.' },
    { role: 'user', content: 'I am planning for 12 guests in Cuttack.' },
    { role: 'assistant', content: 'What would you like help with?' },
  ]);
  const request = mock.requests[0];

  assert.equal(reply, 'For 12 guests, start with a vegetarian menu and a venue near Cuttack.');
  assert.match(request.systemInstruction.parts[0].text, /party-planning assistant/i);
  assert.doesNotMatch(request.systemInstruction.parts[0].text, /Return only JSON/);
  assert.deepEqual(request.contents, [
    { role: 'user', parts: [{ text: 'I am planning for 12 guests in Cuttack.' }] },
    { role: 'model', parts: [{ text: 'What would you like help with?' }] },
    { role: 'user', parts: [{ text: 'Suggest a menu.' }] },
  ]);
  assert.equal(request.generationConfig.responseMimeType, undefined);
});
