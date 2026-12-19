import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  LoaderCircle,
  Mail,
  MapPin,
  Phone,
  Search,
  Sparkles,
} from 'lucide-react';
import { approveOutreach, createOutreach, searchVenues, selectVenue } from '../api/client.js';

const VENUE_STEPS = [
  ['geocoding', 'Geocoding location'],
  ['searching', 'Searching grounded & directory venues'],
  ['filtering', 'Checking distance & budget gate'],
  ['ranking', 'Ranking top 5 fits'],
];

function safeHttpUrl(value) {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function safeTelOrWa(value, expectedPrefix) {
  if (!value || typeof value !== 'string') return null;
  if (expectedPrefix === 'tel:' && /^tel:\+?\d{5,20}$/.test(value)) return value;
  if (expectedPrefix === 'https://wa.me/' && /^https:\/\/wa\.me\/\d{5,20}/.test(value)) return value;
  return null;
}

function formatMoney(amount, currency = 'INR') {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return 'Unverified';
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
}

export default function VenuesSection({
  eventId,
  eventData,
  venuesResult,
  selectedVenueId,
  onVenuesLoaded,
  onVenueSelected,
  onGenerateVenuePlan,
  planningVenue,
}) {
  const [searching, setSearching] = useState(false);
  const [stepProgress, setStepProgress] = useState({});
  const [error, setError] = useState('');
  const [selectingId, setSelectingId] = useState('');
  const [outreachByVenue, setOutreachByVenue] = useState({});
  const [draftingVenueId, setDraftingVenueId] = useState('');
  const [confirmOutreach, setConfirmOutreach] = useState(null);
  const [sendingOutreach, setSendingOutreach] = useState(false);
  const [outreachStatusByVenue, setOutreachStatusByVenue] = useState({});

  const currency = eventData?.budget?.currency || 'INR';
  const allowEmail = Boolean(eventData?.contactPreferences?.allowEmail);

  async function handleSearch() {
    if (!eventId || searching) return;
    setSearching(true);
    setError('');
    setStepProgress({});
    try {
      const result = await searchVenues(eventId, (progress) => {
        if (progress?.step) {
          setStepProgress((prev) => ({ ...prev, [progress.step]: progress.status || 'running' }));
        }
      });
      onVenuesLoaded(result);
    } catch (err) {
      setError(err.message || 'Venue discovery failed.');
    } finally {
      setSearching(false);
    }
  }

  async function handleSelect(venue) {
    if (!eventId || selectingId) return;
    setSelectingId(venue.venueId);
    setError('');
    try {
      const res = await selectVenue(eventId, venue.venueId);
      onVenueSelected(res.selectedVenueId || venue.venueId, res.venue || venue);
    } catch (err) {
      setError(err.message || 'Could not select this venue.');
    } finally {
      setSelectingId('');
    }
  }

  async function handleDraftOutreach(venue) {
    if (!eventId || draftingVenueId) return;
    setDraftingVenueId(venue.venueId);
    setError('');
    try {
      const result = await createOutreach(eventId, venue.venueId);
      setOutreachByVenue((prev) => ({ ...prev, [venue.venueId]: result }));
    } catch (err) {
      setError(err.message || 'Could not prepare venue outreach.');
    } finally {
      setDraftingVenueId('');
    }
  }

  async function handleApproveAndSend() {
    if (!confirmOutreach?.outreachId || sendingOutreach) return;
    setSendingOutreach(true);
    setError('');
    try {
      const res = await approveOutreach(confirmOutreach.outreachId);
      setOutreachStatusByVenue((prev) => ({
        ...prev,
        [confirmOutreach.venueId]: res,
      }));
      setConfirmOutreach(null);
    } catch (err) {
      setError(err.message || 'Could not send venue enquiry.');
    } finally {
      setSendingOutreach(false);
    }
  }

  const recommended = venuesResult?.recommended || [];
  const overBudget = venuesResult?.overBudget || [];
  const budgetUnknown = venuesResult?.budgetUnknown || [];

  return (
    <section className="result-card flow-card" aria-labelledby="venues-heading">
      <div className="section-heading">
        <span className="section-icon"><MapPin size={18} aria-hidden="true" /></span>
        <div>
          <p className="eyebrow">STEP 2 · VENUE DISCOVERY</p>
          <h2 id="venues-heading">Budget-checked venues</h2>
        </div>
        <button
          className="poster-primary-button inline-cta"
          type="button"
          onClick={handleSearch}
          disabled={!eventId || searching}
        >
          {searching
            ? <><LoaderCircle className="spinning" size={15} /> Searching…</>
            : <><Search size={15} /> {venuesResult ? 'Refresh venues' : 'Discover venues'}</>}
        </button>
      </div>

      {!eventId && (
        <p className="poster-empty-state">Save event details in Step 1 first to discover nearby venues within budget.</p>
      )}

      {searching && (
        <div className="task-list progress-list" aria-live="polite" aria-label="Venue search progress">
          {VENUE_STEPS.map(([key, label]) => {
            const status = stepProgress[key] || 'pending';
            return (
              <div className="task-row" key={key}>
                <span className={`agent-label ${status === 'done' ? 'agent-reviewer' : 'agent-researcher'}`}>
                  {status === 'done' ? <Check size={13} /> : <LoaderCircle className={status === 'running' ? 'spinning' : ''} size={13} />}
                  {status}
                </span>
                <span className="task-title">{label}</span>
              </div>
            );
          })}
        </div>
      )}

      {error && <div className="error-message" role="alert">{error}</div>}

      {venuesResult && (
        <div className="venues-content" aria-live="polite">
          <p className="result-summary">{venuesResult.summary}</p>
          {venuesResult.warnings?.map((warning, idx) => (
            <p className="setup-hint" key={idx}><AlertTriangle size={12} aria-hidden="true" /> {warning}</p>
          ))}

          {recommended.length === 0 ? (
            <p className="poster-empty-state">
              No verified within-budget venues matched within {eventData?.location?.maxDistanceKm || 30} km. Review the collapsed lists below or increase your budget.
            </p>
          ) : (
            <div className="venue-cards-grid">
              {recommended.slice(0, 5).map((venue) => {
                const isSelected = selectedVenueId === venue.venueId;
                const bookingHref = safeHttpUrl(venue.bookingUrl);
                const outreach = outreachByVenue[venue.venueId];
                const outreachSend = outreachStatusByVenue[venue.venueId];
                const waHref = safeTelOrWa(outreach?.whatsappUrl, 'https://wa.me/');
                const telHref = safeTelOrWa(outreach?.telUrl, 'tel:');
                const canSendEmail = Boolean(
                  outreach?.action === 'DRAFT_ENQUIRY'
                  && outreach?.emailDraft?.to
                  && allowEmail
                  && outreachSend?.status !== 'sent',
                );

                return (
                  <article className={`venue-card ${isSelected ? 'venue-card-selected' : ''}`} key={venue.venueId}>
                    <div className="venue-heading">
                      <strong>{venue.name}</strong>
                      <span>{formatMoney(venue.estimatedTotalCost, currency)}</span>
                    </div>
                    <div className="venue-meta-row">
                      <span>{venue.address || 'Address to be confirmed'}</span>
                      <span>{venue.distanceKm != null ? `${venue.distanceKm} km` : 'Distance unknown'}</span>
                    </div>
                    <div className="venue-badges">
                      <span className="agent-label agent-reviewer">
                        {venue.budgetDifferencePercent != null
                          ? `${Math.abs(venue.budgetDifferencePercent)}% under budget`
                          : 'Within budget'}
                      </span>
                      {venue.scoreBreakdown?.budgetFit != null && (
                        <span className="agent-label">Budget fit {venue.scoreBreakdown.budgetFit}%</span>
                      )}
                      <span className="agent-label">
                        Confidence {Math.round((venue.confidence ?? 0) * 100)}%
                      </span>
                      {venue.capacity != null && <span className="agent-label">Capacity {venue.capacity}</span>}
                    </div>
                    <p className="venue-reason">{venue.reason}</p>

                    {venue.sourceUrls?.length > 0 && (
                      <div className="source-links">
                        {venue.sourceUrls.map((url) => {
                          const safe = safeHttpUrl(url);
                          if (!safe) return null;
                          return (
                            <a key={safe} href={safe} target="_blank" rel="noopener noreferrer">
                              Source <ExternalLink size={11} aria-hidden="true" />
                            </a>
                          );
                        })}
                      </div>
                    )}

                    <div className="poster-actions">
                      <button
                        className="poster-action"
                        type="button"
                        onClick={() => handleSelect(venue)}
                        disabled={Boolean(selectingId)}
                        aria-pressed={isSelected}
                      >
                        <CheckCircle2 size={14} aria-hidden="true" />
                        {isSelected ? 'Selected' : selectingId === venue.venueId ? 'Selecting…' : 'Select venue'}
                      </button>

                      {bookingHref && (
                        <a
                          className="poster-action"
                          href={bookingHref}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Book online <ExternalLink size={14} aria-hidden="true" />
                        </a>
                      )}

                      {(venue.email || venue.phone) && !bookingHref && (
                        <button
                          className="poster-action"
                          type="button"
                          onClick={() => handleDraftOutreach(venue)}
                          disabled={draftingVenueId === venue.venueId}
                        >
                          <Mail size={14} aria-hidden="true" />
                          {draftingVenueId === venue.venueId ? 'Drafting…' : 'Draft enquiry'}
                        </button>
                      )}
                    </div>

                    {outreach?.action === 'BOOK_ONLINE' && (
                      <div className="outreach-box">
                        <p><strong>Copyable booking summary:</strong> {outreach.prefilledSummary}</p>
                      </div>
                    )}

                    {outreach?.action === 'DRAFT_ENQUIRY' && (
                      <div className="outreach-box">
                        <p><strong>Draft subject:</strong> {outreach.emailDraft.subject}</p>
                        <p className="draft-body">{outreach.emailDraft.body}</p>
                        {outreach.matchedContact && (
                          <p className="setup-hint">
                            Suggested personal contact: <strong>{outreach.matchedContact.contact.name}</strong> — {outreach.matchedContact.reason}
                          </p>
                        )}
                        <div className="poster-actions">
                          {waHref && (
                            <a className="poster-action" href={waHref} target="_blank" rel="noopener noreferrer">
                              WhatsApp link <ExternalLink size={13} />
                            </a>
                          )}
                          {telHref && (
                            <a className="poster-action" href={telHref}>
                              <Phone size={13} /> Call venue
                            </a>
                          )}
                          <button
                            className="poster-primary-button inline-cta"
                            type="button"
                            disabled={!canSendEmail}
                            title={allowEmail ? 'Review and confirm before sending' : 'Enable email permission in Step 1 to send'}
                            onClick={() => setConfirmOutreach({
                              venueId: venue.venueId,
                              venueName: venue.name,
                              outreachId: outreach.outreachId,
                              emailDraft: outreach.emailDraft,
                            })}
                          >
                            {outreachSend?.status === 'sent' ? 'Email sent' : 'Approve & send email'}
                          </button>
                        </div>
                        {!allowEmail && outreach.emailDraft.to && (
                          <p className="setup-hint">Email sending is disabled in event contact preferences.</p>
                        )}
                        {outreachSend && (
                          <p className="setup-hint" role="status">{outreachSend.message}</p>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {overBudget.length > 0 && (
            <details className="collapsed-venues">
              <summary>Over-budget venues ({overBudget.length}) — excluded by budget gate</summary>
              <div className="venue-list">
                {overBudget.map((venue) => (
                  <article className="venue-item" key={venue.venueId}>
                    <div className="venue-heading">
                      <strong>{venue.name}</strong>
                      <span>{formatMoney(venue.estimatedTotalCost, currency)} (+{venue.budgetDifferencePercent}% over budget)</span>
                    </div>
                    <span className="venue-type">{venue.address || 'Address unlisted'} · {venue.distanceKm ?? '?'} km</span>
                    <p>{venue.reason}</p>
                  </article>
                ))}
              </div>
            </details>
          )}

          {budgetUnknown.length > 0 && (
            <details className="collapsed-venues">
              <summary>Unverified-cost venues ({budgetUnknown.length})</summary>
              <div className="venue-list">
                {budgetUnknown.map((venue) => (
                  <article className="venue-item" key={venue.venueId}>
                    <div className="venue-heading">
                      <strong>{venue.name}</strong>
                      <span>Price unverified</span>
                    </div>
                    <span className="venue-type">{venue.address || 'Address unlisted'} · {venue.distanceKm ?? '?'} km</span>
                    <p>{venue.reason}</p>
                  </article>
                ))}
              </div>
            </details>
          )}

          {selectedVenueId && onGenerateVenuePlan && (
            <div className="venue-plan-cta">
              <button
                className="submit-button"
                type="button"
                disabled={planningVenue}
                onClick={onGenerateVenuePlan}
              >
                {planningVenue
                  ? <><LoaderCircle className="spinning" size={17} /> Generating plan with selected venue…</>
                  : <><Sparkles size={17} /> Generate timeline, checklist &amp; review for selected venue</>}
              </button>
            </div>
          )}
        </div>
      )}

      {confirmOutreach && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="outreach-confirm-title">
          <div className="result-card modal-card">
            <h3 id="outreach-confirm-title">Confirm venue enquiry email</h3>
            <p className="card-description">Review the recipient and message before authorizing sending to {confirmOutreach.venueName}.</p>
            <p className="setup-hint"><strong>To:</strong> {confirmOutreach.emailDraft.to}</p>
            <p className="setup-hint"><strong>Subject:</strong> {confirmOutreach.emailDraft.subject}</p>
            <div className="guest-message">{confirmOutreach.emailDraft.body}</div>
            <div className="poster-actions">
              <button
                className="poster-primary-button inline-cta"
                type="button"
                disabled={sendingOutreach}
                onClick={handleApproveAndSend}
              >
                {sendingOutreach ? 'Sending…' : 'Confirm & send'}
              </button>
              <button
                className="reset-button"
                type="button"
                disabled={sendingOutreach}
                onClick={() => setConfirmOutreach(null)}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
