import { useState } from 'react';
import { CheckCircle2, ExternalLink, LoaderCircle, Mail, RotateCw, Send } from 'lucide-react';
import {
  approveInvitation,
  createInvitation,
  previewInvitation,
  regenerateInvitation,
  sendInvitations,
} from '../api/client.js';

function safeWaHref(url) {
  return typeof url === 'string' && /^https:\/\/wa\.me\/\d{5,20}/.test(url) ? url : null;
}

export default function InvitationSection({
  eventId,
  selectedVenueId,
  guests,
  invitationState,
  onInvitationChange,
  onGuestsUpdated,
}) {
  const [hostName, setHostName] = useState('');
  const [dressNote, setDressNote] = useState('');
  const [feedback, setFeedback] = useState('');
  const [typedCode, setTypedCode] = useState('');
  const [sendEmail, setSendEmail] = useState(true);
  const [sendWhatsApp, setSendWhatsApp] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const { design, previewHtml, approved, confirmationCode, expiresAt, sendResult } = invitationState;
  const guestNamesById = new Map(guests.map((guest) => [guest.id, guest.name]));

  async function handleCreate() {
    if (!eventId || loading) return;
    setLoading(true);
    setError('');
    try {
      const payload = {
        ...(selectedVenueId ? { venueId: selectedVenueId } : {}),
        ...(hostName.trim() ? { hostName: hostName.trim() } : {}),
        ...(dressNote.trim() ? { dressNote: dressNote.trim() } : {}),
      };
      const created = await createInvitation(eventId, payload);
      onInvitationChange({
        design: created,
        previewHtml: created.preview?.html || '',
        approved: Boolean(created.approved),
        confirmationCode: '',
        expiresAt: '',
        sendResult: null,
      });
      setTypedCode('');
    } catch (err) {
      setError(err.message || 'Could not generate invitation preview.');
    } finally {
      setLoading(false);
    }
  }

  async function handleRegenerate() {
    if (!eventId || !feedback.trim() || loading) return;
    setLoading(true);
    setError('');
    try {
      const regenerated = await regenerateInvitation(eventId, feedback.trim());
      onInvitationChange({
        design: regenerated,
        previewHtml: regenerated.preview?.html || '',
        approved: false,
        confirmationCode: '',
        expiresAt: '',
        sendResult: null,
      });
      setFeedback('');
      setTypedCode('');
    } catch (err) {
      setError(err.message || 'Could not regenerate invitation.');
    } finally {
      setLoading(false);
    }
  }

  async function handleApproveAndGetCode() {
    if (!eventId || !design?.designId || loading) return;
    setLoading(true);
    setError('');
    try {
      await approveInvitation(eventId, design.designId);
      const preview = await previewInvitation(eventId);
      onInvitationChange({
        ...invitationState,
        previewHtml: preview.preview?.html || previewHtml,
        approved: Boolean(preview.approved),
        confirmationCode: preview.confirmationCode || '',
        expiresAt: preview.expiresAt || '',
      });
      setTypedCode('');
    } catch (err) {
      setError(err.message || 'Could not approve and issue confirmation code.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSend() {
    if (!eventId || !design?.designId || !confirmationCode
      || typedCode.trim() !== confirmationCode || loading) return;
    const channels = [
      ...(sendEmail ? ['email'] : []),
      ...(sendWhatsApp ? ['whatsapp'] : []),
    ];
    if (channels.length === 0) {
      setError('Select at least one delivery channel.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await sendInvitations(eventId, {
        designId: design.designId,
        confirm: true,
        confirmationCode: typedCode.trim(),
        channels,
      });
      onInvitationChange({
        ...invitationState,
        confirmationCode: '',
        sendResult: res,
      });
      setTypedCode('');
      await onGuestsUpdated?.();
    } catch (err) {
      setError(err.message || 'Could not send invitations.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="result-card flow-card" aria-labelledby="invitation-step-heading">
      <div className="section-heading">
        <span className="section-icon"><Mail size={18} aria-hidden="true" /></span>
        <div>
          <p className="eyebrow">STEP 4 · THEMED INVITATION</p>
          <h2 id="invitation-step-heading">Design, preview &amp; send</h2>
        </div>
        {approved && <span className="agent-label agent-reviewer"><CheckCircle2 size={13} /> Approved</span>}
      </div>

      {!eventId ? (
        <p className="poster-empty-state">Save an event and select a venue with mapped coordinates first.</p>
      ) : (
        <div className="invitation-flow">
          <div className="field-row two-col">
            <div className="field-group">
              <label htmlFor="inv-host">Host name</label>
              <input
                id="inv-host"
                type="text"
                placeholder="Sarah"
                value={hostName}
                onChange={(e) => setHostName(e.target.value)}
                disabled={loading}
              />
            </div>
            <div className="field-group">
              <label htmlFor="inv-dress">Dress / vibe note</label>
              <input
                id="inv-dress"
                type="text"
                placeholder="Casual garden attire"
                value={dressNote}
                onChange={(e) => setDressNote(e.target.value)}
                disabled={loading}
              />
            </div>
          </div>

          <div className="poster-actions">
            <button
              className="poster-primary-button inline-cta"
              type="button"
              onClick={handleCreate}
              disabled={loading || !selectedVenueId}
            >
              {loading ? <LoaderCircle className="spinning" size={14} /> : <Mail size={14} />}
              {design ? 'Recreate design' : 'Generate invitation preview'}
            </button>
            {!selectedVenueId && (
              <span className="setup-hint">Select a venue in Step 2 before generating the invitation.</span>
            )}
          </div>

          {previewHtml && (
            <div className="invitation-preview-wrap">
              <iframe
                className="invitation-iframe"
                title="Themed invitation preview"
                srcDoc={previewHtml}
                sandbox=""
              />

              <div className="field-row two-col">
                <div className="field-group">
                  <label htmlFor="inv-feedback">Regenerate feedback</label>
                  <input
                    id="inv-feedback"
                    type="text"
                    maxLength={500}
                    placeholder="e.g. Warmer colors and botanical tone"
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                    disabled={loading}
                  />
                </div>
                <div className="field-group align-end">
                  <button
                    className="poster-action"
                    type="button"
                    onClick={handleRegenerate}
                    disabled={loading || !feedback.trim()}
                  >
                    <RotateCw size={14} /> Regenerate
                  </button>
                </div>
              </div>

              <div className="send-flow-box">
                <h3>Send invitations (explicit confirmation required)</h3>
                <button
                  className="poster-action"
                  type="button"
                  onClick={handleApproveAndGetCode}
                  disabled={loading}
                >
                  <CheckCircle2 size={14} /> {confirmationCode ? 'Refresh confirmation code' : '1. Approve design & get code'}
                </button>

                {confirmationCode && (
                  <div className="confirmation-banner" role="status" aria-live="polite">
                    <p>
                      Confirmation code (valid until {expiresAt ? new Date(expiresAt).toLocaleTimeString() : '10 min'}):
                      {' '}<code className="code-badge">{confirmationCode}</code>
                    </p>
                    <div className="consent-options">
                      <label>
                        <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} disabled={loading} />
                        <span>Send via email (Brevo if configured &amp; allowed)</span>
                      </label>
                      <label>
                        <input type="checkbox" checked={sendWhatsApp} onChange={(e) => setSendWhatsApp(e.target.checked)} disabled={loading} />
                        <span>Include WhatsApp channel</span>
                      </label>
                    </div>
                    <div className="field-row two-col">
                      <div className="field-group">
                        <label htmlFor="inv-confirm-code">2. Type confirmation code to send</label>
                        <input
                          id="inv-confirm-code"
                          type="text"
                          value={typedCode}
                          onChange={(e) => setTypedCode(e.target.value)}
                          placeholder="Paste or type the code above"
                          disabled={loading}
                          autoComplete="off"
                        />
                      </div>
                      <div className="field-group align-end">
                        <button
                          className="poster-primary-button inline-cta"
                          type="button"
                          onClick={handleSend}
                          disabled={loading || typedCode.trim() !== confirmationCode || guests.length === 0}
                        >
                          <Send size={14} /> Send invitations
                        </button>
                      </div>
                    </div>
                    {guests.length === 0 && (
                      <p className="setup-hint">Add at least one guest in Step 3 before sending.</p>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {error && <div className="error-message" role="alert">{error}</div>}

          {sendResult && (
            <div className="outreach-box" aria-live="polite">
              {sendResult.dryRun && (
                <p className="warning-inline">
                  Dry run active: no email/WhatsApp provider key or consent is enabled. Drafts and WhatsApp share links were generated without sending.
                </p>
              )}
              <ul className="plain-list">
                {(sendResult.deliveries || []).map((delivery) => {
                  const waHref = safeWaHref(delivery.whatsappUrl);
                  return (
                    <li key={delivery.guestId} className="delivery-row">
                      <span>
                        <strong>{guestNamesById.get(delivery.guestId) || 'Guest'}</strong> —{' '}
                        <span className="agent-label">{delivery.status}</span>
                        {delivery.reason ? ` (${delivery.reason})` : ''}
                      </span>
                      {waHref && (
                        <a className="poster-action" href={waHref} target="_blank" rel="noopener noreferrer">
                          Share on WhatsApp <ExternalLink size={12} />
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
