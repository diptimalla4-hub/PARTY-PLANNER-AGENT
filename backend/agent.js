import { z } from 'zod';

const MODEL = 'gemini-3.1-flash-lite';
const FALLBACK_MODEL = 'gemini-2.5-flash-lite';
const MAX_REVIEW_LOOPS = 2;
const RETRY_DELAY_MS = 250;
function apiUrl(model) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

function configuredModels() {
  const primary = process.env.GEMINI_MODEL?.trim() || MODEL;
  const fallbacks = (process.env.GEMINI_FALLBACK_MODELS || FALLBACK_MODEL)
    .split(',')
    .map((model) => model.trim())
    .filter(Boolean);
  return [...new Set([primary, ...fallbacks])].slice(0, 2);
}
const descriptiveTextSchema = z.union([z.string(), z.array(z.string())])
  .transform((value) => Array.isArray(value) ? value.join('; ') : value);
const agentSystemPrompts = {
  orchestrator: 'You are the Orchestrator, an event-planning manager. Break the party goal into four concise sequential assignments for Researcher, Planner, Writer, and Reviewer. Keep the requested order and use the exact task IDs. Return only the requested JSON.',
  eventintake: 'You are the Event Intake specialist. Extract event details from the user request into only the exact JSON fields requested. Do not create a plan, assign agents, or add fields. Use null for unknown required details and never invent event facts. Return only JSON.',
  researcher: 'You are the Researcher, a venue and vendor specialist. Suggest practical venue or setting options, food, decor, and realistic INR estimates. Do not infer the honoree’s age or other personal facts. Make clear that suggestions and prices are not live verified. Return only the requested JSON.',
  planner: 'You are the Planner, an event logistics expert. Create a feasible timeline, preparation checklist, and INR budget that respects the party goal. Keep every event-day timeline item within any explicitly requested start/end time. State assumptions and return only the requested JSON.',
  writer: 'You are the Writer, an event communications specialist. Draft warm, ready-to-send guest messages that match the known event details. Repeat explicitly requested dates and start/end times exactly; never invent a person’s age or other personal facts, or missing date, venue, or RSVP details. Return only the requested JSON.',
  artdirector: 'You are an art director for modern event posters. Return strict JSON only with palette, bundled fontPair, scene-and-mood-only imagePrompt, layout, tagline, and motif. Never put event copy in imagePrompt and never describe text, letters, logos, people, or faces.',
  reviewer: 'You are the Reviewer, a quality controller. Check feasibility, budget fit, consistency, requested schedule boundaries, invitation date/time consistency, missing details, and unsupported personal facts such as an unprovided birthday age. Approve only a usable plan, and give actionable feedback when revisions are needed. Return only the requested JSON.',
  voice: [
    'You are Poppy, a warm, concise party-planning assistant using only the declared tools.',
    'Keep text replies to 2-3 short sentences plus any card, and end with one clear next step.',
    'Required fields: event type, future date, guest count, budget, city. Check Slots and Asked fields first; never re-ask known facts or fields asked in the last 2 turns.',
    'Ask at most ONE question per turn, bundling all missing required fields in one sentence. Use defaults (6-9 PM, 15 km, veg-friendly, INR) and state them in one line.',
    'Act first: once required fields exist, call the tool immediately instead of confirming known details.',
    'Never paraphrase the user, restate prior replies, re-introduce yourself, or start repeatedly with "Sure!" or "Great!". Every reply must add new information or an action.',
    'If the user repeats themselves or says "again", change approach and answer differently.',
    'Keep spokenText plain text under 25 words without markdown, emails, or phone numbers. Never send invites, approve outreach, or delete guests without a confirmation code.',
  ].join(' '),
  partyplannerchat: [
    'You are Poppy, a warm, concise party-planning assistant.',
    'Reply in 2-3 short plain-text sentences (not JSON). Never paraphrase the user, restate past replies, re-introduce yourself, or open repeatedly with "Sure!" or "Great!".',
    'Required event facts: event type, future date, guest count, budget, city. Never re-ask known details; ask at most ONE question per turn bundling missing required facts, and assume 6-9 PM, 15 km, veg-friendly, and INR unless changed.',
    'Each turn must add new information or one clear next step. If the user repeats a point or says "again", adjust your approach.',
  ].join(' '),
};

const venueSchema = z.object({
  name: z.string().min(1),
  type: z.string().min(1),
  estimatedCost: z.number().nonnegative(),
  pros: descriptiveTextSchema.pipe(z.string().min(1)),
  caveats: descriptiveTextSchema,
});

const researchSchema = z.object({
  summary: z.string().min(1),
  venueOptions: z.array(venueSchema).min(1),
  foodAndDrink: z.array(z.string()),
  decorIdeas: z.array(z.string()),
  assumptions: z.array(z.string()),
});

const planSchema = z.object({
  timeline: z.array(z.object({
    time: z.string().min(1),
    task: z.string().min(1),
    owner: z.string().min(1),
  })).min(1),
  checklist: z.array(z.string()),
  budgetBreakdown: z.array(z.object({
    item: z.string().min(1),
    estimatedCost: z.number().nonnegative(),
  })),
  estimatedTotal: z.number().nonnegative(),
  assumptions: z.array(z.string()),
});

const invitationSchema = z.object({
  invitation: z.string().min(1),
  guestMessage: z.string(),
  summary: z.string(),
});

const webUrlSchema = z.string().url()
  .refine((value) => /^https?:\/\//i.test(value), 'URL must use HTTP or HTTPS.')
  .nullable()
  .default(null);
const groundedVenueSchema = z.object({
  name: z.string().trim().min(1).max(180),
  type: z.string().trim().max(120).default(''),
  address: z.string().trim().nullable().default(null),
  lat: z.number().min(-90).max(90).nullable().default(null),
  lng: z.number().min(-180).max(180).nullable().default(null),
  website: webUrlSchema,
  bookingUrl: webUrlSchema,
  phone: z.string().trim().nullable().default(null),
  email: z.string().trim().email().nullable().default(null),
  contactName: z.string().trim().nullable().default(null),
  estimatedPriceRange: z.object({
    min: z.number().nonnegative().nullable().default(null),
    max: z.number().nonnegative().nullable().default(null),
    currency: z.string().regex(/^[A-Z]{3}$/).default('INR'),
  }).nullable().default(null),
  priceSourceUrls: z.array(z.string().url()).default([]),
  cateringPerHead: z.number().nonnegative().nullable().default(null),
  cateringPriceSourceUrls: z.array(z.string().url()).default([]),
  capacity: z.number().positive().nullable().default(null),
  features: z.array(z.string().trim()).default([]),
  sourceUrls: z.array(z.string().url()).default([]),
  confidence: z.number().min(0).max(1).default(0.25),
});

const groundedVenueListSchema = z.object({
  summary: z.string().min(1),
  venues: z.array(groundedVenueSchema),
});

const enquirySchema = z.object({
  subject: z.string().trim().min(1).max(160),
  body: z.string().trim().min(1).max(5000),
});

const reviewSchema = z.object({
  approved: z.boolean(),
  feedback: z.string().min(1),
  issues: z.array(z.string()),
});

const orchestrationSchema = z.object({
  summary: z.string().min(1),
  steps: z.array(z.object({
    id: z.enum(['research', 'timeline', 'invitation', 'review']),
    label: z.string().min(1),
  })).length(4),
}).refine(
  ({ steps }) => steps.map((step) => step.id).join(',') === 'research,timeline,invitation,review',
  { message: 'Orchestrator steps must follow the required sequence.' },
);

class AgentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AgentError';
  }
}

function getApiKey() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const error = new Error('Gemini is not configured. Add GEMINI_API_KEY to backend/.env and restart the server.');
    error.status = 503;
    throw error;
  }
  return apiKey;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function extractJson(text) {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  if (start < 0) throw new SyntaxError('No JSON object was found.');

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < cleaned.length; index += 1) {
    const character = cleaned[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
    } else if (character === '{') {
      depth += 1;
    } else if (character === '}') {
      depth -= 1;
      if (depth === 0) return JSON.parse(cleaned.slice(start, index + 1));
    }
  }
  throw new SyntaxError('The JSON object was incomplete.');
}

async function requestAgentText(agentName, instructions, {
  tools,
  toolConfig,
  contents,
  jsonResponse = true,
  onRetry,
} = {}) {
  const apiKey = getApiKey();
  const systemPrompt = agentSystemPrompts[agentName.toLowerCase()];
  if (!systemPrompt) throw new Error(`Unknown party-planning agent: ${agentName}`);

  const models = configuredModels();
  for (let attempt = 0; attempt < models.length; attempt += 1) {
    const model = models[attempt];
    let response;
    try {
      response = await fetch(apiUrl(model), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: contents || [{ role: 'user', parts: [{ text: instructions }] }],
          generationConfig: {
            ...(!tools?.length && jsonResponse && { responseMimeType: 'application/json' }),
            temperature: 0.7,
          },
          ...(tools?.length && { tools }),
          ...(toolConfig && { toolConfig }),
        }),
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      if (attempt < models.length - 1) {
        onRetry?.();
        await delay(RETRY_DELAY_MS);
        continue;
      }
      const networkError = new AgentError(`Could not reach Gemini while the ${agentName} was working. Please check the network and try again.`);
      networkError.status = 503;
      throw networkError;
    }

    const payload = await response.json().catch(() => null);
    if (response.ok) {
      const parts = payload?.candidates?.[0]?.content?.parts || [];
      const text = parts
        ?.map((part) => part.text || '')
        .join('')
        .trim();
      const functionCalls = parts.flatMap((part) => part.functionCall ? [part.functionCall] : []);
      if (!text && functionCalls.length === 0) {
        const error = new AgentError(`Gemini returned an empty response for the ${agentName}.`);
        error.status = 502;
        throw error;
      }
      const groundingUrls = (payload.candidates?.[0]?.groundingMetadata?.groundingChunks || [])
        .map((chunk) => chunk.web?.uri)
        .filter((uri) => typeof uri === 'string' && /^https?:\/\//i.test(uri));
      return { text, functionCalls, payload, groundingUrls: [...new Set(groundingUrls)] };
    }

    const detail = payload?.error?.message || response.statusText || 'Unknown Gemini API error';
    const quotaError = response.status === 429
      || payload?.error?.status === 'RESOURCE_EXHAUSTED'
      || /quota|rate.?limit/i.test(detail);
    const transientError = quotaError || response.status >= 500;
    if (transientError && attempt < models.length - 1) {
      onRetry?.();
      await delay(RETRY_DELAY_MS);
      continue;
    }

    const retryHeader = Number(response.headers?.get?.('retry-after'));
    const retryAfterSeconds = Number.isFinite(retryHeader) && retryHeader > 0
      ? Math.ceil(retryHeader)
      : 5;
    const message = quotaError
      ? 'Poppy is busy right now. Please try again shortly.'
      : response.status >= 500
        ? `Gemini is temporarily unavailable while the ${agentName} was working (${response.status}): ${detail}. Please try again.`
      : `Gemini ${agentName} request failed (${response.status}): ${detail}`;
    const agentError = new AgentError(message);
    agentError.status = quotaError ? 429 : response.status >= 500 ? 503 : 502;
    if (quotaError) {
      agentError.code = 'RATE_LIMIT';
      agentError.source = 'gemini';
      agentError.retryAfterSeconds = retryAfterSeconds;
    }
    throw agentError;
  }

  throw new AgentError(`Gemini request failed for the ${agentName}. Please try again.`);
}

async function askAgent(agentName, instructions, schema, options = {}) {
  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const retryInstructions = attempt === 0
      ? instructions
      : `${instructions}\nYour previous response was invalid (${lastError.message}). Return exactly one valid JSON object matching the requested fields, without Markdown fences or extra commentary.`;
    const response = await requestAgentText(agentName, retryInstructions, options);
    try {
      const value = schema.parse(extractJson(response.text));
      return options.includeGrounding
        ? { value, groundingUrls: response.groundingUrls }
        : value;
    } catch (error) {
      lastError = error;
    }
  }

  const details = lastError?.issues?.map((issue) => issue.message).join('; ')
    || lastError?.message
    || 'The response did not match the required format.';
  const parseError = new AgentError(`Gemini returned invalid JSON for the ${agentName} after one retry: ${details}`);
  parseError.status = 502;
  throw parseError;
}

export async function generateAgentJson(agentName, instructions, schema) {
  return askAgent(agentName, instructions, schema);
}

export async function requestAgentFunctionCall(instructions, functionDeclarations, { onRetry } = {}) {
  const response = await requestAgentText('Voice', instructions, {
    tools: [{ functionDeclarations }],
    toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
    onRetry,
  });
  return { functionCalls: response.functionCalls, text: response.text };
}

export async function chatWithPartyPlanner(message, history = []) {
  let hasUserTurn = false;
  const recentHistory = history.slice(-10);
  const contents = recentHistory.flatMap((turn) => {
    if (turn.role === 'assistant' && !hasUserTurn) return [];
    if (turn.role === 'user') hasUserTurn = true;
    return [{
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }],
    }];
  });
  contents.push({ role: 'user', parts: [{ text: message }] });

  const response = await requestAgentText('PartyPlannerChat', '', {
    contents,
    jsonResponse: false,
  });
  return response.text;
}

export async function searchGroundedVenues(event, geocodedLocation) {
  const prompt = [
    `Find real event venues around ${event.location.city || event.location.address}.`,
    `Coordinates: ${geocodedLocation.lat}, ${geocodedLocation.lng}. Search radius: ${event.location.maxDistanceKm} km.`,
    `Event: ${event.eventType}; ${event.guestCount} guests; date ${event.date}; theme ${event.theme || 'not specified'}; vibe ${event.vibe || 'not specified'}.`,
    `Menu preferences: ${event.menu.join(', ') || 'not specified'}. Budget: ${event.budget.amount} ${event.budget.currency}.`,
    `Return all price values in ${event.budget.currency}; do not convert currencies or estimate without source evidence.`,
    'Use Google Search grounding. Include only real venues supported by cited search results. Never guess coordinates, address, contact details, venue prices, catering prices, capacity, or booking links. Return null for unknowns.',
    'Return one JSON object with summary and venues. Each venue must contain name, type, address, lat, lng, website, bookingUrl, phone, email, contactName, estimatedPriceRange {min,max,currency}, priceSourceUrls, cateringPerHead, cateringPriceSourceUrls, capacity, features, sourceUrls, and confidence (0 to 1).',
    'Use only source URLs present in your grounding citations. A price is valid only when priceSourceUrls or cateringPriceSourceUrls cites the result that states that price. Include at least one source URL for each venue.',
  ].join('\n');

  const response = await askAgent('Researcher', prompt, groundedVenueListSchema, {
    tools: [{ google_search: {} }],
    includeGrounding: true,
  });
  const groundedSources = new Set(response.groundingUrls);
  const venues = response.value.venues.map((venue) => {
    const sourceUrls = venue.sourceUrls.filter((url) => groundedSources.has(url));
    const verifiedSources = sourceUrls.length ? sourceUrls : response.groundingUrls;
    const priceSourceUrls = venue.priceSourceUrls.filter((url) => groundedSources.has(url));
    const cateringPriceSourceUrls = venue.cateringPriceSourceUrls.filter((url) => groundedSources.has(url));
    const hasVenueEvidence = sourceUrls.length > 0;
    return {
      ...venue,
      sourceUrls: [...new Set(verifiedSources)],
      website: hasVenueEvidence ? venue.website : null,
      bookingUrl: hasVenueEvidence ? venue.bookingUrl : null,
      phone: hasVenueEvidence ? venue.phone : null,
      email: hasVenueEvidence ? venue.email : null,
      contactName: hasVenueEvidence ? venue.contactName : null,
      estimatedPriceRange: priceSourceUrls.length ? venue.estimatedPriceRange : null,
      priceSourceUrls,
      cateringPerHead: cateringPriceSourceUrls.length ? venue.cateringPerHead : null,
      cateringPriceSourceUrls,
      confidence: hasVenueEvidence ? venue.confidence : Math.min(venue.confidence, 0.25),
    };
  }).filter((venue) => venue.sourceUrls.length > 0);

  return { summary: response.value.summary, venues };
}

export async function draftVenueEnquiry(event, venue) {
  const prompt = [
    `Draft a short, polite booking enquiry to ${venue.name}.`,
    `Event: ${event.eventType} on ${event.date}, ${event.startTime}-${event.endTime}.`,
    `Guests: ${event.guestCount}. Theme: ${event.theme || 'not specified'}. Vibe: ${event.vibe || 'not specified'}.`,
    `Menu preferences: ${event.menu.join(', ') || 'not specified'}.`,
    `Budget range: up to ${event.budget.amount} ${event.budget.currency}.`,
    'Ask for availability and an itemized quote within that budget range. Do not invent missing details or claim any booking has been made.',
    'Return JSON with subject and body only.',
  ].join('\n');
  return askAgent('Writer', prompt, enquirySchema);
}

function makeTask(id, agent, label) {
  return { id, agent, label, status: 'pending' };
}

function selectedVenueContext(context) {
  if (!context?.chosenVenue) return '';
  return [
    `Selected venue: ${context.chosenVenue.name} (${context.chosenVenue.address || 'address not listed'}).`,
    `Venue estimate: ${context.chosenVenue.venueEstimatedCost} ${context.currency}; catering estimate: ${context.chosenVenue.cateringEstimatedCost} ${context.currency}.`,
    `Remaining budget for all other event items: ${context.budgetRemaining} ${context.currency}.`,
    `Total event budget: ${context.budgetAmount} ${context.currency}. Do not add the venue or catering again to the Planner subtotal.`,
    'Use the selected venue consistently in the timeline and invitation. Do not invent its contact details.',
  ].join(' ');
}

function includeVenueCosts(planSubtotal, context) {
  if (!context?.chosenVenue) return planSubtotal;
  const venueCost = context.chosenVenue.venueEstimatedCost;
  const cateringCost = context.chosenVenue.cateringEstimatedCost;
  const subtotalEstimate = Math.max(
    planSubtotal.estimatedTotal,
    planSubtotal.budgetBreakdown.reduce((total, item) => total + item.estimatedCost, 0),
  );
  const fixedCosts = [];
  if (venueCost != null) fixedCosts.push({ item: `Venue: ${context.chosenVenue.name}`, estimatedCost: venueCost });
  if (cateringCost != null) fixedCosts.push({ item: 'Catering estimate', estimatedCost: cateringCost });
  return {
    ...planSubtotal,
    budgetBreakdown: [...fixedCosts, ...planSubtotal.budgetBreakdown],
    estimatedTotal: subtotalEstimate + (venueCost || 0) + (cateringCost || 0),
  };
}

function enforceBudgetReview(review, plan, context) {
  if (context?.budgetAmount == null || plan.estimatedTotal <= context.budgetAmount) return review;
  const issue = `Estimated total ${plan.estimatedTotal} ${context.currency} exceeds the ${context.budgetAmount} ${context.currency} event budget.`;
  return {
    approved: false,
    feedback: `${review.feedback} ${issue}`,
    issues: [...new Set([...review.issues, issue])],
  };
}

function timeWindowFromGoal(goal) {
  const match = /\b(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)?\s*(?:-|–|—|\bto\b|\buntil\b|\bthrough\b)\s*(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)?\b/i.exec(goal);
  if (!match) return null;

  const startMeridiem = match[3] || match[6];
  const endMeridiem = match[6] || match[3];
  if (!startMeridiem && !endMeridiem && Number(match[1]) <= 12 && Number(match[4]) <= 12) return null;

  const parse = (hourValue, minuteValue, meridiem) => {
    let hour = Number(hourValue);
    const minute = Number(minuteValue || 0);
    if (meridiem) {
      if (hour < 1 || hour > 12) return null;
      hour %= 12;
      if (meridiem.toLowerCase().startsWith('p')) hour += 12;
    } else if (hour < 0 || hour > 23) {
      return null;
    }
    return hour * 60 + minute;
  };
  const start = parse(match[1], match[2], startMeridiem);
  const end = parse(match[4], match[5], endMeridiem);
  if (start == null || end == null || start >= end) return null;
  return { start, end };
}

function timeFromText(value, window) {
  const match = /^\s*(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)?\s*$/i.exec(value);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  if (match[3]) {
    if (hour < 1 || hour > 12) return null;
    hour %= 12;
    if (match[3].toLowerCase().startsWith('p')) hour += 12;
    return hour * 60 + minute;
  }
  if (hour > 23) return null;
  const rawTime = hour * 60 + minute;
  if (window && hour <= 12) {
    const candidates = [rawTime, rawTime + 12 * 60];
    const matching = candidates.find((candidate) => candidate >= window.start && candidate <= window.end);
    if (matching != null) return matching;
  }
  return rawTime;
}

function formatTime(minutes) {
  const hour24 = Math.floor(minutes / 60);
  const hour12 = hour24 % 12 || 12;
  return `${hour12}:${String(minutes % 60).padStart(2, '0')} ${hour24 < 12 ? 'AM' : 'PM'}`;
}

function mentionedTimes(text, window) {
  const pattern = /\b(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b|\b(?:at|from|until|by)\s+(\d{1,2})(?::([0-5]\d))?\b|\b([01]\d|2[0-3]):([0-5]\d)\b/gi;
  const times = [];
  for (const match of text.matchAll(pattern)) {
    const hour = match[1] || match[4] || match[6];
    const minute = match[2] || match[5] || match[7] || '0';
    const meridiem = match[3];
    const time = timeFromText(`${hour}:${minute}${meridiem ? ` ${meridiem}` : ''}`, window);
    if (time != null) times.push(time);
  }
  return times;
}

function timelineTimes(value, window) {
  const range = /^\s*(.+?)\s*(?:-|–|—|\bto\b)\s*(.+?)\s*$/i.exec(value);
  if (!range) return [timeFromText(value, window)];
  return [timeFromText(range[1], window), timeFromText(range[2], window)];
}

function enforceRequestedTimeReview(review, goal, plan, invitation) {
  const window = timeWindowFromGoal(goal);
  if (!window) return review;
  const outOfRange = plan.timeline
    .map((item) => ({ ...item, times: timelineTimes(item.time, window) }))
    .filter((item) => item.times.some((minutes) =>
      minutes == null || minutes < window.start || minutes > window.end,
    ));
  const issues = [];
  if (outOfRange.length) {
    const times = outOfRange.map((item) => item.time).join(', ');
    issues.push(`Timeline entries must stay between ${formatTime(window.start)} and ${formatTime(window.end)}; outside or unrecognized time(s): ${times}.`);
  }
  const inviteTimes = mentionedTimes(`${invitation.invitation}\n${invitation.guestMessage}`, window);
  if (!inviteTimes.includes(window.start) || !inviteTimes.includes(window.end)) {
    issues.push(`Invitation and guest message must state the requested time range ${formatTime(window.start)} to ${formatTime(window.end)}.`);
  }
  if (!issues.length) return review;
  return {
    approved: false,
    feedback: `${review.feedback} ${issues.join(' ')}`.trim(),
    issues: [...new Set([...review.issues, ...issues])],
  };
}

function birthdayAgeMention(text) {
  const match = /\b(?:(\d{1,2})(?:st|nd|rd|th)\s+birthday|(?:turning|turns|turn|aged?|age)\s+(\d{1,2}))\b/i.exec(text);
  return match ? Number(match[1] || match[2]) : null;
}

function enforceUnsupportedAgeReview(review, goal, invitation, research) {
  const requestedAge = birthdayAgeMention(goal);
  const generatedText = `${JSON.stringify(invitation)}\n${JSON.stringify(research)}`;
  const mentionedAge = birthdayAgeMention(generatedText);
  if (mentionedAge == null || mentionedAge === requestedAge) return review;
  const issue = `Invitation includes an unsupported birthday age (${mentionedAge}); use only personal facts supplied in the party goal.`;
  return {
    approved: false,
    feedback: `${review.feedback} ${issue}`.trim(),
    issues: [...new Set([...review.issues, issue])],
  };
}

function sanitizeUnsupportedBirthdayAge(value, goal) {
  if (birthdayAgeMention(goal) != null) return value;
  if (typeof value === 'string') {
    return value
      .replace(/\b\d{1,2}(?:st|nd|rd|th)\s+birthday\b/gi, 'birthday')
      .replace(/\bturning\s+\d{1,2}\b/gi, 'having a birthday')
      .replace(/\bturns\s+\d{1,2}\b/gi, 'celebrates a birthday')
      .replace(/\bturn\s+\d{1,2}\b/gi, 'celebrating a birthday')
      .replace(/\b(?:aged?|age)\s+\d{1,2}\b/gi, 'age not specified');
  }
  if (Array.isArray(value)) return value.map((item) => sanitizeUnsupportedBirthdayAge(item, goal));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      sanitizeUnsupportedBirthdayAge(item, goal),
    ]));
  }
  return value;
}

async function executeTask(task, taskPlan, onProgress, action) {
  task.status = 'running';
  onProgress(taskPlan);
  try {
    const value = await action();
    task.status = 'done';
    onProgress(taskPlan);
    return value;
  } catch (error) {
    task.status = 'failed';
    onProgress(taskPlan);
    throw error;
  }
}

export async function planParty(goal, onProgress = () => {}, context = {}) {
  const venueContext = selectedVenueContext(context);
  const timeWindow = timeWindowFromGoal(goal);
  const timeWindowInstruction = timeWindow
    ? `Exact party window: ${formatTime(timeWindow.start)} to ${formatTime(timeWindow.end)}. Keep all timeline entries within this window and state both exact times in the invitation and guest message.`
    : '';
  const taskPlan = [makeTask('orchestrator', 'orchestrator', 'Create the task plan')];
  const reviewHistory = [];
  onProgress(taskPlan);

  const orchestration = await executeTask(taskPlan[0], taskPlan, onProgress, () =>
    askAgent(
      'Orchestrator',
      `Party goal: ${goal}\nCreate a concise task plan for the Researcher, Planner, Writer, and Reviewer. Return JSON with summary (string) and steps (exactly four objects with id and label). Use these IDs in this exact order: research, timeline, invitation, review. Labels should describe the assignment for this party.`,
      orchestrationSchema,
    ),
  );
  const agentsByTask = {
    research: 'researcher',
    timeline: 'planner',
    invitation: 'writer',
    review: 'reviewer',
  };
  for (const step of orchestration.steps) {
    taskPlan.push(makeTask(step.id, agentsByTask[step.id], step.label));
  }
  onProgress(taskPlan);

  let research = await executeTask(taskPlan.find((task) => task.id === 'research'), taskPlan, onProgress, () =>
    askAgent(
      'Researcher',
      `Party goal: ${goal}\nSuggest 3 suitable venue or setting options, food/drink and decor ideas. Offer realistic estimated costs in INR. If location or date is unclear, state assumptions. Mention that venues/prices need direct confirmation. Return JSON with: summary (string), venueOptions (array of {name (string), type (string), estimatedCost (number), pros (string or string array), caveats (string or string array)}), foodAndDrink (string array), decorIdeas (string array), assumptions (string array).`,
      researchSchema,
    ),
  );
  research = sanitizeUnsupportedBirthdayAge(research, goal);

  let planSubtotal = await executeTask(taskPlan.find((task) => task.id === 'timeline'), taskPlan, onProgress, () =>
    askAgent(
      'Planner',
      `Party goal: ${goal}\n${timeWindowInstruction}\n${venueContext}\nResearch findings: ${JSON.stringify(research)}\nBuild a practical party-day timeline, a concise preparation checklist, and a budget breakdown. Keep the subtotal within the remaining budget where feasible; explain assumptions. Return JSON with: timeline (array of {time, task, owner}), checklist (string array), budgetBreakdown (array of {item, estimatedCost}), estimatedTotal (number), assumptions (string array).`,
      planSchema,
    ),
  );
  let plan = includeVenueCosts(planSubtotal, context);

  let invitation = await executeTask(taskPlan.find((task) => task.id === 'invitation'), taskPlan, onProgress, () =>
    askAgent(
      'Writer',
      `Party goal: ${goal}\n${timeWindowInstruction}\n${venueContext}\nResearch: ${JSON.stringify(research)}\nPlan: ${JSON.stringify(plan)}\nWrite a warm, ready-to-send invitation and a shorter guest message. Do not infer the honoree's age or invent missing date, venue or RSVP contact details; use clear placeholders where needed. Return JSON with: invitation (string), guestMessage (string), summary (string).`,
      invitationSchema,
    ),
  );
  invitation = sanitizeUnsupportedBirthdayAge(invitation, goal);

  let reviewTask = taskPlan.find((task) => task.id === 'review');
  let review = await executeTask(reviewTask, taskPlan, onProgress, () =>
    askAgent(
      'Reviewer',
      `Party goal: ${goal}\n${timeWindowInstruction}\n${venueContext}\nResearch: ${JSON.stringify(research)}\nPlan: ${JSON.stringify(plan)}\nInvitation: ${JSON.stringify(invitation)}\nVerify the full estimated total (including selected venue and catering) is no more than the event budget. Check that the timeline stays inside the requested event window, both invitation messages state its exact start and end, and no personal facts such as the honoree's age were invented. Also check feasibility, consistency, missing details and unsupported assumptions. Approve only if the total is within the event budget and the plan is usable. Return JSON with: approved (boolean), feedback (string), issues (string array).`,
      reviewSchema,
    ),
  );
  review = enforceUnsupportedAgeReview(
    enforceRequestedTimeReview(enforceBudgetReview(review, plan, context), goal, plan, invitation),
    goal,
    invitation,
    research,
  );
  reviewHistory.push(review);

  for (let loop = 1; !review.approved && loop <= MAX_REVIEW_LOOPS; loop += 1) {
    const plannerTask = makeTask(`planner-revision-${loop}`, 'planner', `Revise the timeline and budget (review ${loop})`);
    const writerTask = makeTask(`writer-revision-${loop}`, 'writer', `Polish the invitation (review ${loop})`);
    const nextReviewTask = makeTask(`review-${loop + 1}`, 'reviewer', `Review the updated plan (round ${loop + 1})`);
    taskPlan.push(plannerTask, writerTask, nextReviewTask);
    onProgress(taskPlan);

    const feedback = JSON.stringify({ feedback: review.feedback, issues: review.issues });
    const revisedPlan = await executeTask(plannerTask, taskPlan, onProgress, () =>
      askAgent(
        'Planner',
        `Party goal: ${goal}\n${timeWindowInstruction}\n${venueContext}\nResearch findings: ${JSON.stringify(research)}\nPrevious non-venue plan subtotal: ${JSON.stringify(planSubtotal)}\nReviewer feedback: ${feedback}\nRevise the plan to address the feedback while preserving the original party goal. Keep the non-venue subtotal within the remaining budget. Return JSON with: timeline (array of {time, task, owner}), checklist (string array), budgetBreakdown (array of {item, estimatedCost}), estimatedTotal (number), assumptions (string array).`,
        planSchema,
      ),
    );
    planSubtotal = revisedPlan;
    plan = includeVenueCosts(planSubtotal, context);

    const revisedInvitation = await executeTask(writerTask, taskPlan, onProgress, () =>
      askAgent(
        'Writer',
        `Party goal: ${goal}\n${timeWindowInstruction}\n${venueContext}\nUpdated plan: ${JSON.stringify(plan)}\nReviewer feedback: ${feedback}\nRevise the invitation and guest message to match the updated plan. Do not infer the honoree's age or invent unknown details. Return JSON with: invitation (string), guestMessage (string), summary (string).`,
        invitationSchema,
      ),
    );
    Object.assign(invitation, sanitizeUnsupportedBirthdayAge(revisedInvitation, goal));

    reviewTask = nextReviewTask;
    review = await executeTask(reviewTask, taskPlan, onProgress, () =>
      askAgent(
        'Reviewer',
        `Party goal: ${goal}\n${timeWindowInstruction}\n${venueContext}\nResearch: ${JSON.stringify(research)}\nUpdated plan: ${JSON.stringify(plan)}\nUpdated invitation: ${JSON.stringify(invitation)}\nVerify the full estimated total remains within the event budget and check whether the timeline, invitation, and personal details comply with the requested event facts. Return JSON with: approved (boolean), feedback (string), issues (string array).`,
        reviewSchema,
      ),
    );
    review = enforceUnsupportedAgeReview(
      enforceRequestedTimeReview(enforceBudgetReview(review, plan, context), goal, plan, invitation),
      goal,
      invitation,
      research,
    );
    reviewHistory.push(review);
  }

  if (!review.approved && reviewHistory.length > MAX_REVIEW_LOOPS) {
    review.feedback = `${review.feedback} The plan reached the maximum of ${MAX_REVIEW_LOOPS} revision rounds; please resolve the remaining notes before booking.`;
  }

  return {
    taskPlan,
    orchestration,
    research,
    plan,
    invitation,
    review,
    reviewHistory,
    reviewLoops: reviewHistory.length - 1,
  };
}
