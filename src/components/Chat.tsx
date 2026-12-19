import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import { useEvent } from '../context/EventContext';
import { usePlanner } from '../context/PlannerContext';
import { BlurText } from './BlurText';
import { Composer } from './Composer';
import { LiquidButton } from './LiquidGlass';
import { Orb } from './Orb';
import { deriveQuickPrompts, stageForActionType, formatBudgetFitLabel } from '../lib/plannerHelpers';
import type { Message } from '../types/party';

const POPPY_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function formatMoney(value: unknown, currency: unknown): string {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 'Estimate unavailable';
  const code = typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : 'INR';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: code,
    maximumFractionDigits: 0,
  }).format(amount);
}

function ActionCards({
  actions,
  onAction,
}: {
  actions: NonNullable<Message['actions']>;
  onAction: (text: string) => void;
}) {
  return (
    <div className="mt-3 space-y-3">
      {actions.map((action, index) => {
        const result = asRecord(action.result) || {};
        const commonCard = 'glass-card rounded-2xl p-3 text-[12px] text-[var(--ink)]';
        const stageAttr = stageForActionType(action.type) || undefined;
        if (action.type === 'create_or_update_event') {
          const eventData = asRecord(result.eventData) || {};
          const budget = asRecord(eventData.budget) || {};
          const location = asRecord(eventData.location) || {};
          const split = asRecord(result.budgetSplit) || {};
          const venueResults = asRecord(result.venueResults) || {};
          return (
            <section key={`${action.type}-${index}`} data-stage={stageAttr} className={commonCard} aria-label="Event plan summary">
              <p className="font-medium">Plan summary</p>
              <p className="mt-1">
                {[eventData.eventType, eventData.date, `${eventData.guestCount || 0} guests`, location.city]
                  .filter(Boolean).join(' · ')}
              </p>
              <p className="mt-1">Budget: {formatMoney(budget.amount, budget.currency)}</p>
              {Object.keys(split).length > 0 && (
                <dl className="mt-2 grid grid-cols-2 gap-1">
                  {Object.entries(split).map(([label, amount]) => (
                    <div key={label} className="glass-pill rounded-xl px-2 py-1">
                      <dt className="text-[var(--muted)]">{label}</dt>
                      <dd className="font-medium">{formatMoney(amount, budget.currency)}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {typeof result.assumptionsText === 'string' && result.assumptionsText && (
                <p className="mt-2 text-[var(--muted)]">{result.assumptionsText}</p>
              )}
              {asList(venueResults.recommended).length > 0 && (
                <p className="mt-2 text-[var(--muted)]">
                  {asList(venueResults.recommended).length} within-budget venue options loaded.
                </p>
              )}
            </section>
          );
        }

        if (action.type === 'search_venues' || action.type === 'create_or_update_event') {
          const venues = asList(result.recommended).slice(0, 3);
          const overBudget = asList(result.overBudget);
          return (
            <section key={`${action.type}-${index}`} data-stage={stageAttr} className={commonCard} aria-label="Venue search results">
              <p className="font-medium">Venue options</p>
              {venues.map((rawVenue, venueIndex) => {
                const venue = asRecord(rawVenue) || {};
                const price = asRecord(venue.estimatedPriceRange);
                const priceValue = venue.estimatedTotalCost ?? price?.min;
                const sources = asList(venue.sourceUrls).filter((value): value is string =>
                  typeof value === 'string' && /^https?:\/\//i.test(value));
                const bookingUrl = typeof venue.bookingUrl === 'string' && /^https?:\/\//i.test(venue.bookingUrl)
                  ? venue.bookingUrl
                  : '';
                const confidence = Number(venue.confidence);
                return (
                  <article key={String(venue.venueId || venueIndex)} className="glass-pill mt-2 rounded-xl p-2.5">
                    <h4 className="font-medium">{String(venue.name || 'Venue')}</h4>
                    <p className="mt-0.5 text-[var(--muted)]">
                      {[venue.address, venue.distanceKm != null ? `${venue.distanceKm} km` : null]
                        .filter(Boolean).join(' · ')}
                    </p>
                    <p className="mt-1">
                      {formatMoney(priceValue, venue.currency)}
                      {formatBudgetFitLabel(venue) && ` · ${formatBudgetFitLabel(venue)}`}
                      {Number.isFinite(confidence) && ` · ${Math.round(confidence * 100)}% confidence`}
                    </p>
                    {typeof venue.reason === 'string' && (
                      <p className="mt-1 text-[var(--muted)]">{venue.reason}</p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {bookingUrl && (
                        <a className="glass-pill rounded-full px-2.5 py-1 font-medium" href={bookingUrl} target="_blank" rel="noopener noreferrer">
                          Book online
                        </a>
                      )}
                      {!bookingUrl && (
                        <button className="glass-pill rounded-full px-2.5 py-1 opacity-55" type="button" disabled>
                          Book online unavailable
                        </button>
                      )}
                      {typeof venue.venueId === 'string' && (
                        <button className="glass-pill rounded-full px-2.5 py-1 font-medium" type="button" onClick={() => onAction(`Draft an enquiry for ${String(venue.name || 'this venue')}`)}>
                          Draft enquiry
                        </button>
                      )}
                      {sources.map((url) => (
                        <a key={url} className="glass-pill rounded-full px-2.5 py-1" href={url} target="_blank" rel="noopener noreferrer">
                          Source
                        </a>
                      ))}
                    </div>
                  </article>
                );
              })}
              {venues.length === 0 && (
                <p className="mt-2 text-[var(--muted)]">
                  {asList(result.warnings).length ? String(asList(result.warnings)[0]) : 'No within-budget venues were found.'}
                </p>
              )}
              {overBudget.length > 0 && (
                <details className="mt-2">
                  <summary className="cursor-pointer font-medium">Over budget ({overBudget.length})</summary>
                  <ul className="mt-1 space-y-1">
                    {overBudget.map((rawVenue, venueIndex) => {
                      const venue = asRecord(rawVenue) || {};
                      return <li key={String(venue.venueId || venueIndex)}>{String(venue.name || 'Venue')} · {formatMoney(venue.estimatedTotalCost, venue.currency)}</li>;
                    })}
                  </ul>
                </details>
              )}
            </section>
          );
        }

        if (action.type === 'draft_outreach') {
          const draft = asRecord(result.emailDraft) || asRecord(result.draft) || {};
          const whatsapp = [result.whatsappUrl, result.whatsappLink, draft.whatsappUrl]
            .find((value) => typeof value === 'string' && /^https:\/\/(?:wa\.me|api\.whatsapp\.com)\//i.test(value));
          const telephone = [result.telUrl, result.phoneLink, draft.telUrl]
            .find((value) => typeof value === 'string' && /^tel:/i.test(value));
          return (
            <section key={`${action.type}-${index}`} data-stage={stageAttr} className={commonCard} aria-label="Venue enquiry draft">
              <p className="font-medium">Enquiry draft · not sent</p>
              {typeof draft.subject === 'string' && <p className="mt-1 font-medium">{draft.subject}</p>}
              {typeof draft.body === 'string' && <p className="mt-1 whitespace-pre-wrap">{draft.body}</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                {typeof whatsapp === 'string' && <a className="glass-pill rounded-full px-2.5 py-1" href={whatsapp} target="_blank" rel="noopener noreferrer">WhatsApp</a>}
                {typeof telephone === 'string' && <a className="glass-pill rounded-full px-2.5 py-1" href={telephone}>Call</a>}
                {typeof result.outreachId === 'string' && (
                  <button className="glass-pill rounded-full px-2.5 py-1 font-medium" type="button" onClick={() => onAction('Approve and send the venue enquiry')}>
                    Approve &amp; send
                  </button>
                )}
              </div>
            </section>
          );
        }

        if (action.type === 'add_guest' || action.type === 'import_guests' || action.type === 'list_guests') {
          const added = asList(result.added);
          const listed = action.type === 'list_guests' ? asList(result.guests) : added;
          const duplicates = asList(result.duplicates);
          return (
            <section key={`${action.type}-${index}`} data-stage={stageAttr} className={commonCard} aria-label="Guest list update">
              <p className="font-medium">
                {action.type === 'list_guests'
                  ? `Guest list · ${listed.length} total`
                  : `Guest list · ${added.length} added · ${duplicates.length} duplicates skipped`}
              </p>
              {listed.length > 0 && (
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-white/60 text-[var(--muted)]">
                        <th className="py-1 pr-2 font-medium">Name</th>
                        <th className="py-1 pr-2 font-medium">Group / Dietary</th>
                        <th className="py-1 pr-2 font-medium">RSVP</th>
                        <th className="py-1 font-medium">Invite</th>
                      </tr>
                    </thead>
                    <tbody>
                      {listed.map((rawGuest, guestIndex) => {
                        const guest = asRecord(rawGuest) || {};
                        const rsvp = asRecord(guest.rsvp);
                        return (
                          <tr key={String(guest.id || guestIndex)} className="border-b border-white/40 last:border-b-0">
                            <td className="py-1 pr-2 font-medium">{String(guest.name || 'Guest')}</td>
                            <td className="py-1 pr-2 text-[var(--muted)]">
                              {[guest.group, guest.dietary].filter(Boolean).join(' · ') || '—'}
                            </td>
                            <td className="py-1 pr-2">{String(rsvp?.response || 'pending')}</td>
                            <td className="py-1">{String(guest.invitationStatus || 'queued')}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {duplicates.length > 0 && (
                <p className="mt-2 text-[var(--muted)]">
                  Duplicate entries: {duplicates.map((item) => String(asRecord(item)?.name || 'Guest')).join(', ')}
                </p>
              )}
            </section>
          );
        }

        if (action.type === 'design_invitation' || action.type === 'preview_invitation') {
          const preview = asRecord(result.preview) || {};
          const html = typeof preview.html === 'string' ? preview.html : '';
          return (
            <section key={`${action.type}-${index}`} data-stage={stageAttr} className={commonCard} aria-label="Invitation preview">
              <p className="font-medium">Invitation preview</p>
              {html ? (
                <iframe
                  title="Sandboxed invitation preview"
                  srcDoc={html}
                  sandbox=""
                  className="mt-2 h-64 w-full rounded-xl border border-white/70 bg-white"
                />
              ) : <p className="mt-1 text-[var(--muted)]">Preview is being prepared.</p>}
              <div className="mt-2 flex flex-wrap gap-2">
                <button className="glass-pill rounded-full px-2.5 py-1" type="button" onClick={() => onAction('Preview the invitation')}>Refresh preview</button>
                {result.approved !== true && (
                  <button className="glass-pill rounded-full px-2.5 py-1 font-medium" type="button" onClick={() => onAction('Approve the invitation design')}>Approve</button>
                )}
                <button className="glass-pill rounded-full px-2.5 py-1" type="button" onClick={() => onAction('Send the invitations')}>Send invitations</button>
              </div>
            </section>
          );
        }

        if (action.type === 'design_poster') {
          const variants = asList(result.variants).slice(0, 3);
          return (
            <section key={`${action.type}-${index}`} data-stage={stageAttr} className={commonCard} aria-label="Poster variants">
              <p className="font-medium">Poster options</p>
              <div className="mt-2 grid grid-cols-3 gap-2">
                {variants.map((rawVariant, variantIndex) => {
                  const variant = asRecord(rawVariant) || {};
                  const id = typeof variant.posterId === 'string' ? variant.posterId : '';
                  const url = id ? `/api/posters/${encodeURIComponent(id)}.png` : '';
                  return (
                    <div key={String(variant.variantId || id || variantIndex)} className="glass-pill overflow-hidden rounded-xl p-1">
                      {url && <img className="aspect-[4/5] w-full rounded-lg object-cover" src={url} alt={`Poster option ${variantIndex + 1}`} />}
                      {url && <a className="mt-1 block text-center" href={url} download={`poppy-poster-${variantIndex + 1}.png`}>Download</a>}
                      {url && (
                        <a
                          className="mt-1 block text-center"
                          href={`https://wa.me/?text=${encodeURIComponent(`${window.location.origin}${url}`)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Share
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
              {variants.length === 0 && typeof result.pngUrl === 'string' && (
                <a className="glass-pill mt-2 inline-block rounded-full px-2.5 py-1" href={result.pngUrl} download>Download poster</a>
              )}
            </section>
          );
        }

        if (action.type === 'send_invitations') {
          const deliveries = asList(result.deliveries);
          return (
            <section key={`${action.type}-${index}`} data-stage={stageAttr} className={commonCard} aria-label="Invitation delivery status">
              <p className="font-medium">{result.dryRun === true ? 'Dry run · no messages sent' : 'Invitation delivery status'}</p>
              <ul className="mt-2 space-y-1">
                {deliveries.map((rawDelivery, deliveryIndex) => {
                  const delivery = asRecord(rawDelivery) || {};
                  const rawStatus = String(delivery.status || 'queued');
                  const displayStatus = result.dryRun === true && rawStatus === 'not_sent' ? 'skipped' : rawStatus;
                  return <li key={String(delivery.guestId || deliveryIndex)}>{String(delivery.name || delivery.guestName || 'Guest')} · {displayStatus}</li>;
                })}
              </ul>
              {asList(result.whatsappLinks).map((rawLink, linkIndex) => {
                const link = asRecord(rawLink) || {};
                const url = typeof link.url === 'string' && /^https:\/\/wa\.me\//i.test(link.url)
                  ? link.url
                  : '';
                return url ? (
                  <a key={String(link.guestId || linkIndex)} className="glass-pill mt-2 mr-2 inline-block rounded-full px-2.5 py-1" href={url} target="_blank" rel="noopener noreferrer">
                    Share via WhatsApp
                  </a>
                ) : null;
              })}
            </section>
          );
        }

        if (action.type === 'confirmation_required') {
          const preview = asRecord(action.preview) || {};
          const previewData = asRecord(preview.preview) || {};
          const html = typeof previewData.html === 'string' ? previewData.html : '';
          return (
            <section key={`${action.type}-${index}`} data-stage={stageAttr} className={commonCard} aria-label="Confirmation required">
              <p className="font-medium">Confirmation required</p>
              {html && (
                <iframe
                  title="Sandboxed invitation send preview"
                  srcDoc={html}
                  sandbox=""
                  className="mt-2 h-64 w-full rounded-xl border border-white/70 bg-white"
                />
              )}
              <p className="mt-1">Review the preview and enter the displayed code above to continue.</p>
            </section>
          );
        }

        if (action.type === 'get_rsvp_summary') {
          const counts = asRecord(result.counts) || {};
          const budget = asRecord(result.budget) || {};
          const dietary = asRecord(result.dietaryTotals) || {};
          return (
            <section key={`${action.type}-${index}`} data-stage={stageAttr} className={commonCard} aria-label="RSVP summary">
              <p className="font-medium">RSVP summary</p>
              <p className="mt-1">Yes {String(counts.yes || 0)} · Maybe {String(counts.maybe || 0)} · No {String(counts.no || 0)} · Awaiting {String(counts.unanswered || 0)}</p>
              <p className="mt-1">Headcount {String(result.headcount || 0)} / {String(result.expectedGuestCount || 0)} expected · Capacity {String(result.venueCapacity || 'not set')}</p>
              <p className="mt-1">Venue and catering: {formatMoney(budget.selectedVenueAndCateringEstimate, budget.currency)} · Budget per expected guest: {formatMoney(budget.budgetPerExpectedGuest, budget.currency)}</p>
              <p className="mt-1">Cost per confirmed guest: {formatMoney(budget.selectedVenueCostPerConfirmedHead, budget.currency)}</p>
              {Object.keys(dietary).length > 0 && (
                <p className="mt-1">Dietary totals: {Object.entries(dietary).map(([label, total]) => `${label} ${total}`).join(' · ')}</p>
              )}
              {asList(result.alerts).map((alert, alertIndex) => <p key={alertIndex} className="mt-1 text-[var(--muted)]">{String(alert)}</p>)}
            </section>
          );
        }

        return null;
      })}
    </div>
  );
}

interface ChatProps {
  activationKey: number;
}

export function Chat({ activationKey }: ChatProps) {
  const prefersReducedMotion = useReducedMotion();
  const {
    messages,
    isThinking,
    commandProgress,
    sendMessage,
    importGuestFile,
    confirmVoiceAction,
    clearMessages,
    setActiveScreen,
    openVoiceAndListen,
    composerDraft,
    setComposerDraft,
  } = useEvent();
  const {
    eventId,
    venues,
    selectedVenueId,
    eventStatus,
    pendingVoiceConfirmation,
  } = usePlanner();
  const quickPrompts = deriveQuickPrompts({
    eventId,
    venues,
    selectedVenueId,
    eventStatus,
    pendingConfirmation: Boolean(pendingVoiceConfirmation),
  });

  const [confirmationInput, setConfirmationInput] = useState('');
  const threadEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (messages.length > 1 || isThinking) {
      threadEndRef.current?.scrollIntoView({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'end',
      });
    }
  }, [messages.length, isThinking, prefersReducedMotion]);

  const handleSend = (text: string, attachmentName?: string) => {
    setComposerDraft('');
    void sendMessage(text, attachmentName);
  };

  return (
    <section
      aria-label="Poppy chat assistant"
      className="safe-top flex h-full flex-col px-4 min-[1280px]:px-5 pb-[92px] min-[720px]:pb-4 min-[720px]:pt-3.5 min-[1280px]:pt-5"
    >
      {/* Header */}
      <header className="relative flex shrink-0 items-center justify-between">
        <LiquidButton
          type="button"
          onClick={() => setActiveScreen('home')}
          aria-label="Back to home"
          whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
          transition={{ duration: 0.15, ease: POPPY_EASE }}
          className="glass-pill flex h-9 w-9 min-[1280px]:h-10 min-[1280px]:w-10 items-center justify-center rounded-full text-[var(--ink)] hover:bg-white/90 min-[720px]:opacity-75 cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
        </LiquidButton>

        <h2 className="text-[15.5px] min-[1280px]:text-[16px] font-medium tracking-[-0.01em] text-[var(--ink)]">
          Poppy
        </h2>

        <LiquidButton
          type="button"
          onClick={clearMessages}
          aria-label="New conversation"
          whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
          transition={{ duration: 0.15, ease: POPPY_EASE }}
          className="glass-pill flex h-9 w-9 min-[1280px]:h-10 min-[1280px]:w-10 items-center justify-center rounded-full text-[var(--ink)] hover:bg-white/90 cursor-pointer"
        >
          <RotateCcw className="h-4 w-4" />
        </LiquidButton>
      </header>

      {/* Scrollable hero + thread */}
      <div className="poppy-scroll mt-2 min-[1280px]:mt-3 flex-1 overflow-y-auto pr-0.5">
        {pendingVoiceConfirmation && (
          <div className="glass-card mb-4 rounded-[22px] p-3.5" role="status" aria-live="polite">
            <p className="text-[13px] font-medium text-[var(--ink)]">Confirmation required</p>
            <p className="mt-1 text-[12px] text-[var(--muted)]">
              Enter this code to complete the action you requested:
            </p>
            <code className="mt-2 block break-all rounded-xl bg-white/65 p-2 text-[12px] text-[var(--ink)]">
              {pendingVoiceConfirmation.code}
            </code>
            <label className="sr-only" htmlFor="voice-confirmation-code">Confirmation code</label>
            <input
              id="voice-confirmation-code"
              className="glass-pill mt-2 w-full rounded-xl px-3 py-2 text-[13px] text-[var(--ink)]"
              value={confirmationInput}
              onChange={(event) => setConfirmationInput(event.target.value)}
              autoComplete="off"
            />
            <button
              type="button"
              className="glass-pill mt-2 w-full rounded-full px-3 py-2 text-[13px] font-medium text-[var(--ink)] disabled:opacity-45"
              onClick={() => {
                void confirmVoiceAction(confirmationInput.trim());
                setConfirmationInput('');
              }}
              disabled={
                isThinking
                || confirmationInput.trim() !== pendingVoiceConfirmation.code
              }
            >
              Confirm action
            </button>
          </div>
        )}

        {/* Glossy Orb + Two-line title */}
        <div className="flex flex-col items-center pt-1 min-[1280px]:pt-2 text-center">
          <Orb thinking={isThinking} />

          <div className="mt-2.5 min-[1280px]:mt-4">
            <BlurText
              text="Party planning"
              as="h1"
              replayKey={activationKey}
              className="headline-type text-[var(--ink)]"
            />
            <BlurText
              text="assistant"
              as="p"
              replayKey={activationKey}
              delay={0.14}
              className="headline-type text-[var(--muted)]"
            />
          </div>

          <p className="mt-2 max-w-[300px] text-[13px] leading-snug text-[var(--muted)]">
            Plan themes, menus, playlists, invites, and budgets in one place.
          </p>
        </div>

        {/* Message thread */}
        <div
          role="log"
          aria-live="polite"
          aria-label="Conversation messages"
          className="mt-5 space-y-3.5"
        >
          {messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <motion.div
                  key={msg.id}
                  initial={
                    prefersReducedMotion
                      ? false
                      : { opacity: 0, y: 8, scale: 0.98 }
                  }
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{ duration: 0.3, ease: POPPY_EASE }}
                  className="flex justify-end"
                >
                  <div className="max-w-[82%] rounded-[22px] rounded-br-[8px] bg-[var(--ink)] px-4 py-2.5 text-[14px] leading-relaxed text-[var(--ink-inverse)]">
                    {msg.attachmentName && (
                      <div className="mb-1 text-[11px] opacity-75">
                        Attached: {msg.attachmentName}
                      </div>
                    )}
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  </div>
                </motion.div>
              );
            }

            return (
              <div key={msg.id} className="flex items-start gap-2.5">
                <div className="mt-0.5 shrink-0">
                  <Orb size="sm" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[13px] font-medium text-[var(--ink)]">
                      Poppy
                    </span>
                    <span className="text-[11px] text-[var(--muted)]">
                      {msg.createdAt}
                    </span>
                  </div>
                  <div
                    className={`mt-1 rounded-[20px] rounded-tl-[8px] px-3.5 py-2.5 text-[14px] leading-relaxed ${
                      msg.isError
                        ? 'glass-card border border-[#F472B6]/45 text-[#BE185D]'
                        : 'glass-card text-[var(--ink)]'
                    }`}
                  >
                    <BlurText
                      text={msg.content}
                      as="p"
                      stagger={0.07}
                      replayKey={msg.id}
                    />
                    {msg.actions && msg.actions.length > 0 && (
                      <ActionCards actions={msg.actions} onAction={(text) => void sendMessage(text)} />
                    )}
                  </div>
                </div>
              </div>
            );
          })}

          {/* Three-dot typing indicator */}
          {isThinking && (
            <div className="flex items-start gap-2.5" aria-label="Poppy is typing">
              <div className="mt-0.5 shrink-0">
                <Orb size="sm" thinking />
              </div>
              <div className="glass-card mt-1 rounded-[20px] rounded-tl-[8px] px-4 py-3">
                <div className="flex items-center gap-1.5">
                  {[0, 1, 2].map((dot) => (
                    <motion.span
                      key={dot}
                      className="h-1.5 w-1.5 rounded-full bg-[var(--muted)]"
                      animate={
                        prefersReducedMotion
                          ? undefined
                          : { opacity: [0.3, 1, 0.3], y: [0, -3, 0] }
                      }
                      transition={
                        prefersReducedMotion
                          ? undefined
                          : {
                              duration: 0.9,
                              repeat: Infinity,
                              delay: dot * 0.16,
                              ease: 'easeInOut',
                            }
                      }
                    />
                  ))}
                  <span className="ml-1 text-[12px] text-[var(--muted)]" aria-live="polite">
                    {commandProgress || 'Poppy is thinking…'}
                  </span>
                </div>
                {commandProgress && (
                  <div className="mt-2 space-y-1.5" aria-hidden="true">
                    <div className="h-2.5 w-3/4 rounded-full bg-white/60" />
                    <div className="h-2.5 w-1/2 rounded-full bg-white/45" />
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Quick-prompt pills */}
          <div
            className="flex flex-wrap gap-2 pt-2"
            role="group"
            aria-label="Quick prompts"
          >
            {quickPrompts.map((prompt, index) => (
              <LiquidButton
                key={`${activationKey}-${prompt}`}
                type="button"
                disabled={isThinking}
                onClick={() => handleSend(prompt)}
                initial={
                  prefersReducedMotion
                    ? false
                    : { opacity: 0.75, y: 4 }
                }
                animate={{ opacity: 1, y: 0 }}
                whileHover={prefersReducedMotion ? undefined : { y: -1.5 }}
                whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
                transition={{
                  duration: 0.25,
                  delay: prefersReducedMotion ? 0 : index * 0.04,
                  ease: POPPY_EASE,
                }}
                className="glass-pill rounded-full px-3.5 py-1.5 text-[12.5px] min-[1280px]:text-[13px] font-medium text-[var(--ink)] hover:bg-white/90 disabled:opacity-50 cursor-pointer"
              >
                {prompt}
              </LiquidButton>
            ))}
          </div>

          <div ref={threadEndRef} className="h-2" />
        </div>
      </div>

      {/* Sticky composer */}
      <div className="mt-3 shrink-0">
        <Composer
          value={composerDraft}
          onChange={setComposerDraft}
          onSend={handleSend}
          onFileSelected={(file) => void importGuestFile(file)}
          onOpenVoice={openVoiceAndListen}
          disabled={isThinking}
        />
      </div>
    </section>
  );
}
