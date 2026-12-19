import { useReducedMotion } from 'framer-motion';
import { CalendarDays, MapPin, Sparkles, Users, Wallet } from 'lucide-react';
import { type EventStatus } from '../api/client';
import { useEvent } from '../context/EventContext';
import { usePlanner } from '../context/PlannerContext';
import { deriveLeftPanelSummary } from '../lib/plannerHelpers';
import { BlurText } from './BlurText';
import { LiquidButton, LiquidOverlay, useLiquidHover } from './LiquidGlass';

const POPPY_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

const PIPELINE = [
  { id: 'event', label: 'Event', prompt: 'Show my event summary' },
  { id: 'venue', label: 'Venue', prompt: 'Find venues' },
  { id: 'guests', label: 'Guests', prompt: 'Show my guest list' },
  { id: 'invitation', label: 'Invitation', prompt: 'Write an invitation' },
  { id: 'poster', label: 'Poster', prompt: 'Make a poster' },
  { id: 'sent', label: 'Sent', prompt: 'Send the invitations' },
  { id: 'rsvps', label: 'RSVPs', prompt: 'Show RSVP summary' },
] as const;

function formatEventDate(date: string): string {
  const parsedDate = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsedDate.getTime())) return date;
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(parsedDate);
}

function formatBudget(amount: number, currency: string): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0,
  }).format(amount);
}

function readCounts(status: EventStatus | null) {
  const summary = status?.rsvpSummary;
  if (!summary || typeof summary !== 'object') return { yes: 0, unanswered: 0 };
  const counts = (summary as Record<string, unknown>).counts;
  if (!counts || typeof counts !== 'object') return { yes: 0, unanswered: 0 };
  const values = counts as Record<string, unknown>;
  return {
    yes: Number(values.yes) || 0,
    unanswered: Number(values.unanswered) || 0,
  };
}

export function Home({ activationKey }: { activationKey: number }) {
  const prefersReducedMotion = useReducedMotion();
  const eventPanelLiquid = useLiquidHover();
  const {
    eventId,
    health,
    eventStatus: status,
    statusLoading: loading,
    statusError: error,
    pollerStopped,
    retryPolling,
  } = usePlanner();
  const { setActiveScreen, setComposerDraft, sendMessage } = useEvent();

  const startPlan = () => {
    setComposerDraft('Birthday for 7, Saturday, Cuttack, 5000 INR');
    setActiveScreen('chat');
  };

  const summary = deriveLeftPanelSummary(status, eventId);
  const event = summary?.event || null;
  const counts = readCounts(status);
  const tasksLeft = summary?.tasksLeft || 0;
  const budgetAmount = summary?.budgetAmount || 0;
  const budgetSpent = summary?.budgetSpent ?? null;
  const budgetProgress = summary?.budgetProgress || 0;
  const overBudget = summary?.overBudget || false;
  const days = summary?.days || 0;
  const healthLabel = health === 'checking'
    ? 'Checking connection…'
    : health === 'busy'
      ? 'Poppy is busy'
      : health === 'connected'
        ? 'Connected'
        : 'Backend offline';

  return (
    <section
      aria-label="Event dashboard"
      className="flex h-full flex-col overflow-y-auto px-3.5 pt-3 pb-24 min-[960px]:pt-3.5 min-[960px]:pb-3.5 min-[1280px]:px-5 min-[1280px]:pt-5 min-[1280px]:pb-4 poppy-scroll"
    >
      <header className="flex shrink-0 items-center justify-between gap-2">
        <BlurText
          text="Poppy"
          as="p"
          replayKey={activationKey}
          className="text-[13px] font-medium tracking-wide text-[var(--muted)]"
        />
        <div className="flex items-center gap-1.5">
          <span className="glass-pill rounded-full px-2.5 py-1 text-[11px] text-[var(--muted)]" aria-live="polite">
            {healthLabel}
          </span>
          {pollerStopped && (
            <button
              type="button"
              onClick={retryPolling}
              className="glass-pill rounded-full px-2.5 py-1 text-[11px] font-medium text-[var(--ink)] hover:bg-white/90 cursor-pointer"
            >
              Retry
            </button>
          )}
        </div>
      </header>

      <div className="mt-7 min-[1280px]:mt-10 shrink-0">
        <BlurText
          text={event ? event.eventType : 'Plan your celebration'}
          as="h1"
          replayKey={activationKey}
          className="text-[24px] min-[1280px]:text-[32px] font-medium leading-[1.12] tracking-[-0.03em] text-[var(--ink)]"
        />
        <p className="mt-2 max-w-[460px] text-[13px] min-[1280px]:text-[14.5px] leading-relaxed text-[var(--muted)]">
          {event
            ? `${formatEventDate(event.date)} · ${days} days to go · ${event.location.city || event.location.address || 'Location not set'}`
            : 'Plan, track guests, and prepare invitations from Poppy chat or voice.'}
        </p>
        {event && (
          <p className="mt-1 text-[13px] font-medium text-[var(--ink)]">
            Budget cap: {formatBudget(event.budget.amount, event.budget.currency)}
          </p>
        )}
      </div>

      <div
        {...eventPanelLiquid.liquidHandlers}
        className="glass-card liquid-interactive relative mt-5 min-[1280px]:mt-7 shrink-0 overflow-hidden rounded-[24px] min-[1280px]:rounded-[28px] p-4 min-[1280px]:p-6"
      >
        <LiquidOverlay ripples={eventPanelLiquid.ripples} variant="light" />
        <div className="relative z-10">
          {!event ? (
            <div className="flex flex-col items-start">
              <span className="glass-pill rounded-full px-2.5 py-1 text-[11px] text-[var(--muted)]">Sample</span>
              <h2 className="mt-3 text-[16px] min-[1280px]:text-[18px] font-medium tracking-[-0.02em] text-[var(--ink)]">
                {loading ? 'Checking your saved event…' : 'Start a plan'}
              </h2>
              <p className="mt-1 text-[12px] min-[1280px]:text-[13px] leading-relaxed text-[var(--muted)]">
                Try “Birthday for 7, Saturday, Cuttack, 5000 INR” in chat. You can edit the sample before sending.
              </p>
              {error && <p className="mt-2 text-[12px] text-[var(--ink)]" role="alert">{error}</p>}
              <LiquidButton
                type="button"
                onClick={startPlan}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.97 }}
                transition={{ duration: 0.15, ease: POPPY_EASE }}
                className="glass-pill mt-4 inline-flex min-h-10 items-center justify-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium text-[var(--ink)] hover:bg-white/90 cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5 text-[var(--muted)]" aria-hidden="true" />
                Start a plan
              </LiquidButton>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 min-[1280px]:gap-3">
                <div className="glass-pill rounded-2xl p-3">
                  <p className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]"><Users className="h-3.5 w-3.5" aria-hidden="true" /> RSVPs</p>
                  <p className="mt-1 text-[14px] font-medium text-[var(--ink)]">{counts.yes} confirmed</p>
                  <p className="text-[11px] text-[var(--muted)]">{counts.unanswered} awaiting</p>
                </div>
                <div className="glass-pill rounded-2xl p-3">
                  <p className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]"><Wallet className="h-3.5 w-3.5" aria-hidden="true" /> Budget spent</p>
                  <p className="mt-1 text-[14px] font-medium text-[var(--ink)]">
                    {budgetSpent == null ? 'No spend recorded' : formatBudget(budgetSpent, event.budget.currency)}
                  </p>
                  <p className="text-[11px] text-[var(--muted)]">of {formatBudget(budgetAmount, event.budget.currency)}</p>
                  <div
                    className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/70"
                    role="progressbar"
                    aria-label="Budget used"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(overBudget ? 100 : budgetProgress)}
                  >
                    <div
                      className={`h-full rounded-full ${overBudget ? 'bg-[#F472B6]' : 'bg-[var(--ink)]'}`}
                      style={{ width: `${overBudget ? 100 : budgetProgress}%` }}
                    />
                  </div>
                </div>
                <div className="glass-pill rounded-2xl p-3">
                  <p className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]"><Sparkles className="h-3.5 w-3.5" aria-hidden="true" /> Tasks left</p>
                  <p className="mt-1 text-[14px] font-medium text-[var(--ink)]">{tasksLeft}</p>
                </div>
                <div className="glass-pill rounded-2xl p-3">
                  <p className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]"><CalendarDays className="h-3.5 w-3.5" aria-hidden="true" /> Days to go</p>
                  <p className="mt-1 text-[14px] font-medium text-[var(--ink)]">{days}</p>
                </div>
              </div>

              {overBudget && (
                <p className="mt-3 text-[12px] font-medium text-[var(--ink)]" role="status">
                  Recorded venue estimate is over the event budget.
                </p>
              )}

              <div className="mt-4">
                <p className="mb-2 text-[12px] font-medium text-[var(--ink)]">Planning pipeline</p>
                <ol className="grid grid-cols-2 gap-2 min-[1280px]:grid-cols-1">
                  {PIPELINE.map((step) => {
                    const stage = status?.stages[step.id] || 'pending';
                    return (
                      <li key={step.id}>
                        <button
                          type="button"
                          className="glass-pill flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12px] text-[var(--ink)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--ink)]"
                          onClick={() => {
                            setActiveScreen('chat');
                            const card = document.querySelector(`[data-stage="${step.id}"]`);
                            if (card) {
                              card.scrollIntoView({
                                behavior: prefersReducedMotion ? 'auto' : 'smooth',
                                block: 'center',
                              });
                            } else if (step.id !== 'event') {
                              void sendMessage(step.prompt);
                            }
                          }}
                        >
                          <span>{step.label}</span>
                          <span className="text-[var(--muted)]">{stage}</span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </div>
              {error && <p className="mt-2 text-[12px] text-[var(--ink)]" role="alert">{error}</p>}
            </>
          )}
        </div>
      </div>

      {event && (
        <div className="mt-4 flex flex-wrap gap-2 text-[12px] text-[var(--muted)]">
          <span className="glass-pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-1">
            <MapPin className="h-3 w-3" aria-hidden="true" /> {event.location.city || event.location.address || 'Location not set'}
          </span>
          <span className="glass-pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-1">
            <CalendarDays className="h-3 w-3" aria-hidden="true" /> {event.startTime}–{event.endTime}
          </span>
        </div>
      )}
    </section>
  );
}
