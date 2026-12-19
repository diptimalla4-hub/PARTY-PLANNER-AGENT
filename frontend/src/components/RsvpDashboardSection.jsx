import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, BarChart3, LoaderCircle, RefreshCw } from 'lucide-react';
import { getRsvpSummary } from '../api/client.js';

const POLL_INTERVAL_MS = 15000;

function formatMoney(amount, currency = 'INR') {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return '—';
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

export default function RsvpDashboardSection({ eventId, rsvpSummary, onRsvpLoaded }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const fetchSummary = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    setError('');
    try {
      const data = await getRsvpSummary(eventId);
      onRsvpLoaded(data);
    } catch (err) {
      setError(err.message || 'Could not load RSVP summary.');
    } finally {
      setLoading(false);
    }
  }, [eventId, onRsvpLoaded]);

  useEffect(() => {
    if (!eventId) return undefined;
    let timerId = null;

    const startPolling = () => {
      if (document.visibilityState !== 'visible') return;
      if (timerId) clearInterval(timerId);
      timerId = setInterval(() => {
        if (document.visibilityState === 'visible') fetchSummary();
      }, POLL_INTERVAL_MS);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        fetchSummary();
        startPolling();
      } else if (timerId) {
        clearInterval(timerId);
        timerId = null;
      }
    };

    if (document.visibilityState === 'visible') {
      fetchSummary();
      startPolling();
    }
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      if (timerId) clearInterval(timerId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [eventId, fetchSummary]);

  const counts = rsvpSummary?.counts || { yes: 0, no: 0, maybe: 0, unanswered: 0 };
  const currency = rsvpSummary?.budget?.currency || 'INR';
  const dietaryEntries = Object.entries(rsvpSummary?.dietaryTotals || {});

  return (
    <section className="result-card flow-card" aria-labelledby="rsvp-heading">
      <div className="section-heading">
        <span className="section-icon"><BarChart3 size={18} aria-hidden="true" /></span>
        <div>
          <p className="eyebrow">STEP 5 · LIVE RSVP DASHBOARD</p>
          <h2 id="rsvp-heading">Headcount, dietary &amp; budget fit</h2>
        </div>
        <button
          className="poster-action"
          type="button"
          onClick={fetchSummary}
          disabled={!eventId || loading}
        >
          {loading ? <LoaderCircle className="spinning" size={14} /> : <RefreshCw size={14} />} Refresh
        </button>
      </div>

      {!eventId ? (
        <p className="poster-empty-state">Create an event to monitor live RSVPs (polls every 15 seconds while tab is visible).</p>
      ) : (
        <div aria-live="polite">
          {error && <div className="error-message" role="alert">{error}</div>}

          {!rsvpSummary && loading && (
            <p className="poster-empty-state">Loading RSVP summary…</p>
          )}

          {rsvpSummary && (
            <>
              <div className="rsvp-stats-grid">
                <div className="budget-box stat-tile">
                  <span className="eyebrow">YES / NO / MAYBE / PENDING</span>
                  <strong>{counts.yes} / {counts.no} / {counts.maybe} / {counts.unanswered}</strong>
                </div>
                <div className="budget-box stat-tile">
                  <span className="eyebrow">HEADCOUNT VS TARGET</span>
                  <strong>
                    {rsvpSummary.headcount} confirmed / {rsvpSummary.expectedGuestCount} planned
                  </strong>
                  <span className="setup-hint">
                    Venue capacity: {rsvpSummary.venueCapacity ?? 'Not listed'}
                  </span>
                </div>
                <div className="budget-box stat-tile">
                  <span className="eyebrow">COST PER HEAD VS BUDGET</span>
                  <strong>
                    {formatMoney(rsvpSummary.budget?.selectedVenueCostPerConfirmedHead, currency)} / head
                  </strong>
                  <span className="setup-hint">
                    Budgeted: {formatMoney(rsvpSummary.budget?.budgetPerExpectedGuest, currency)} / guest (Total {formatMoney(rsvpSummary.budget?.amount, currency)})
                  </span>
                </div>
              </div>

              {dietaryEntries.length > 0 && (
                <div className="budget-box">
                  <div className="budget-heading">Dietary totals (confirmed)</div>
                  {dietaryEntries.map(([label, count]) => (
                    <div className="budget-line" key={label}>
                      <span>{label}</span>
                      <span>{count}</span>
                    </div>
                  ))}
                </div>
              )}

              {rsvpSummary.alerts?.length > 0 && (
                <div className="warning-banner" role="alert">
                  {rsvpSummary.alerts.map((alert, idx) => (
                    <p key={idx}><AlertTriangle size={14} aria-hidden="true" /> {alert}</p>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
