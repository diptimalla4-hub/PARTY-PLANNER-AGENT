import type { EventStatus } from '../api/client';

export type PipelineStage =
  | 'event'
  | 'venue'
  | 'guests'
  | 'invitation'
  | 'poster'
  | 'sent'
  | 'rsvps';

export function stageForActionType(actionType: string): PipelineStage | null {
  if (actionType === 'create_or_update_event' || actionType === 'set_budget') return 'event';
  if (['search_venues', 'pick_venue', 'draft_outreach', 'approve_outreach'].includes(actionType)) {
    return 'venue';
  }
  if (['add_guest', 'import_guests', 'list_guests', 'delete_guest'].includes(actionType)) {
    return 'guests';
  }
  if (['design_invitation', 'preview_invitation', 'approve_invitation', 'confirmation_required'].includes(actionType)) {
    return 'invitation';
  }
  if (actionType === 'design_poster') return 'poster';
  if (actionType === 'send_invitations') return 'sent';
  if (actionType === 'get_rsvp_summary') return 'rsvps';
  return null;
}

export function formatBudgetFitLabel(venue: Record<string, unknown>): string | null {
  if (venue.budgetFitPercent != null && Number.isFinite(Number(venue.budgetFitPercent))) {
    return `${Number(venue.budgetFitPercent)}% budget fit`;
  }
  if (venue.budgetDifferencePercent != null && Number.isFinite(Number(venue.budgetDifferencePercent))) {
    const diff = Number(venue.budgetDifferencePercent);
    return diff <= 0
      ? `${Math.abs(diff)}% under budget`
      : `${diff}% over budget`;
  }
  return null;
}

export function daysUntilDate(date: string, nowMs = Date.now()): number {
  const eventDate = new Date(`${date}T00:00:00`);
  if (Number.isNaN(eventDate.getTime())) return 0;
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  return Math.max(0, Math.ceil((eventDate.getTime() - today.getTime()) / 86_400_000));
}

export function deriveLeftPanelSummary(status: EventStatus | null, eventId: string, nowMs = Date.now()) {
  const event = status?.event?.eventId === eventId ? status.event : null;
  if (!event || !status) return null;
  const summary = status.rsvpSummary && typeof status.rsvpSummary === 'object'
    ? status.rsvpSummary as Record<string, unknown>
    : {};
  const counts = summary.counts && typeof summary.counts === 'object'
    ? summary.counts as Record<string, unknown>
    : {};
  const yes = Number(counts.yes) || 0;
  const unanswered = Number(counts.unanswered) || 0;
  const budgetAmount = event.budget.amount || 0;
  const budgetSpent = status.budgetSpent ?? null;
  const overBudget = budgetSpent != null && budgetSpent > budgetAmount;
  const budgetProgress = budgetAmount && budgetSpent != null
    ? Math.min(100, (budgetSpent / budgetAmount) * 100)
    : 0;
  const tasksLeft = Object.values(status.stages || {}).filter((value) => value !== 'done').length;
  const days = daysUntilDate(event.date, nowMs);
  return {
    event,
    confirmed: yes,
    awaiting: unanswered,
    budgetAmount,
    budgetSpent,
    budgetProgress,
    overBudget,
    tasksLeft,
    days,
  };
}

export function pickPreferredVoice<T extends { lang: string; default?: boolean }>(voices: T[]): T | undefined {
  return voices.find((voice) => voice.lang.toLowerCase() === 'en-in')
    || voices.find((voice) => voice.lang.toLowerCase().startsWith('en-in'))
    || voices.find((voice) => voice.lang.toLowerCase().startsWith('en-us'))
    || voices.find((voice) => voice.default)
    || voices[0];
}

export function buildSpeechUtterance<T extends { lang: string; default?: boolean }>(
  text: string,
  voices: T[],
  UtteranceCtor: new (text: string) => { text: string; lang: string; voice: T | null },
) {
  const utterance = new UtteranceCtor(text);
  const preferred = pickPreferredVoice(voices);
  if (preferred) {
    utterance.voice = preferred;
    utterance.lang = preferred.lang;
  } else {
    utterance.lang = 'en-IN';
  }
  return utterance;
}

export type HealthStatus = 'checking' | 'connected' | 'busy' | 'offline';

export interface HealthTrackerState {
  status: HealthStatus;
  consecutiveFailures: number;
  retryAfterSeconds?: number;
}

export type HealthOutcome =
  | { ok: true }
  | { ok: false; status?: number; retryAfterSeconds?: number };

export function nextHealthState(
  current: HealthTrackerState,
  outcome: HealthOutcome,
): HealthTrackerState {
  if (outcome.ok) {
    return { status: 'connected', consecutiveFailures: 0 };
  }
  if (outcome.status === 429) {
    return {
      status: 'busy',
      consecutiveFailures: 0,
      retryAfterSeconds: outcome.retryAfterSeconds,
    };
  }
  const consecutiveFailures = current.consecutiveFailures + 1;
  if (consecutiveFailures >= 2) {
    return { status: 'offline', consecutiveFailures };
  }
  const nextStatus: HealthStatus = current.status === 'busy' ? 'connected' : current.status;
  return { status: nextStatus, consecutiveFailures };
}

export function computePollDelayMs({
  failures,
  retryAfterSeconds,
  baseMs = 15_000,
  maxMs = 60_000,
}: {
  failures: number;
  retryAfterSeconds?: number;
  baseMs?: number;
  maxMs?: number;
}): number | null {
  if (failures >= 5) return null;
  const exponentialMs = failures <= 0
    ? baseMs
    : Math.min(maxMs, baseMs * (2 ** (failures - 1)));
  const retryMs = typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
    ? Math.round(retryAfterSeconds * 1000)
    : 0;
  return Math.max(exponentialMs, retryMs);
}

export function deriveQuickPrompts({
  eventId,
  venues,
  selectedVenueId,
  eventStatus,
  pendingConfirmation,
}: {
  eventId: string;
  venues: Record<string, unknown> | null;
  selectedVenueId: string;
  eventStatus: EventStatus | null;
  pendingConfirmation?: boolean;
}): string[] {
  if (pendingConfirmation) {
    return ['Show confirmation status', 'Preview invitation', 'Check RSVPs'];
  }
  if (!eventId) {
    return [
      'Plan a birthday',
      'Plan a housewarming',
      'Plan an office party',
    ];
  }
  const stages = eventStatus?.stages;
  const recommendedCount = Array.isArray(venues?.recommended) ? venues.recommended.length : 0;
  if (stages?.sent === 'done') {
    return ['Show RSVP summary', 'Make a poster', 'List guests'];
  }
  if (stages?.invitation === 'done') {
    return ['Preview invitation', 'Send invitations', 'Make a poster', 'Show RSVP summary'];
  }
  if (selectedVenueId) {
    return ['Write an invite', 'Make a poster', 'Add guests', 'Show RSVP summary'];
  }
  if (recommendedCount > 0 || stages?.venue === 'done') {
    return ['Pick a venue', 'Draft venue enquiry', 'Make a poster', 'Add guests'];
  }
  return ['Find venues', 'Add guests', 'Make a poster', 'Change budget'];
}

export async function executeWithSessionRetry<T>({
  sessionId,
  createSession,
  runCommand,
  hasConfirmationCode,
}: {
  sessionId: string;
  createSession: () => Promise<string>;
  runCommand: (activeSessionId: string) => Promise<T>;
  hasConfirmationCode: boolean;
}): Promise<T> {
  const activeSessionId = sessionId || await createSession();
  try {
    return await runCommand(activeSessionId);
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status !== 404 || hasConfirmationCode) throw error;
    const freshSessionId = await createSession();
    return runCommand(freshSessionId);
  }
}
