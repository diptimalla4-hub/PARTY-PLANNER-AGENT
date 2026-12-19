import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, LoaderCircle, Mic, MicOff, Send, Volume2 } from 'lucide-react';
import { voiceCommand, voiceSession } from '../api/client.js';

export default function VoiceAdapterPanel({
  eventId,
  sessionId,
  onSessionIdChange,
  onVoiceActions,
}) {
  const [transcript, setTranscript] = useState('');
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progressNote, setProgressNote] = useState('');
  const [replyText, setReplyText] = useState('');
  const [actions, setActions] = useState([]);
  const [pendingConfirm, setPendingConfirm] = useState(null);
  const [confirmInput, setConfirmInput] = useState('');
  const [error, setError] = useState('');
  const recognitionRef = useRef(null);

  const speechSupported = typeof window !== 'undefined'
    && Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);

  useEffect(() => () => {
    recognitionRef.current?.stop?.();
  }, []);

  function speakText(spokenText) {
    if (!spokenText || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(spokenText));
    } catch {
      // Ignore browser speech synthesis failures.
    }
  }

  async function ensureSession() {
    if (sessionId) return sessionId;
    const created = await voiceSession(eventId || undefined);
    onSessionIdChange(created.sessionId);
    return created.sessionId;
  }

  async function sendVoiceTranscript(text, confirmationCode) {
    const cleanText = text.trim();
    if (!cleanText || busy) return;
    setBusy(true);
    setError('');
    setProgressNote('');
    try {
      let activeSessionId = await ensureSession();
      let response;
      try {
        response = await voiceCommand(
          {
            sessionId: activeSessionId,
            transcript: cleanText,
            ...(eventId ? { eventId } : {}),
            ...(confirmationCode ? { confirmationCode } : {}),
          },
          (progress) => {
            if (progress?.step) setProgressNote(`${progress.step}: ${progress.status || 'running'}`);
          },
        );
      } catch (err) {
        if (err.status === 404) {
          const fresh = await voiceSession(eventId || undefined);
          activeSessionId = fresh.sessionId;
          onSessionIdChange(activeSessionId);
          response = await voiceCommand({
            sessionId: activeSessionId,
            transcript: cleanText,
            ...(eventId ? { eventId } : {}),
            ...(confirmationCode ? { confirmationCode } : {}),
          });
        } else {
          throw err;
        }
      }

      setReplyText(response.replyText || '');
      setActions(response.actions || []);
      if (response.spokenText) speakText(response.spokenText);

      if (response.needsConfirmation) {
        setPendingConfirm({
          code: response.confirmationCode || '',
          expiresAt: response.expiresAt || '',
        });
        setConfirmInput('');
      } else {
        setPendingConfirm(null);
        setConfirmInput('');
      }

      if (Array.isArray(response.actions) && response.actions.length > 0) {
        await onVoiceActions?.(response.actions);
      }
      if (!confirmationCode) setTranscript('');
    } catch (err) {
      setError(err.message || 'Voice command failed.');
    } finally {
      setBusy(false);
      setProgressNote('');
    }
  }

  function toggleMic() {
    if (!speechSupported || busy) return;
    if (listening) {
      recognitionRef.current?.stop?.();
      setListening(false);
      return;
    }
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const recognition = new Recognition();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onresult = (event) => {
      const text = event.results?.[0]?.[0]?.transcript || '';
      setListening(false);
      if (text.trim()) {
        setTranscript(text);
        sendVoiceTranscript(text);
      }
    };
    recognition.onerror = () => {
      setListening(false);
      setError('Microphone capture failed or was denied. Type your command below instead.');
    };
    recognition.onend = () => {
      setListening(false);
    };
    recognitionRef.current = recognition;
    setError('');
    setListening(true);
    recognition.start();
  }

  function handleSubmit(event) {
    event.preventDefault();
    sendVoiceTranscript(transcript);
  }

  function handleConfirmWithCode(codeToSend) {
    const code = (codeToSend || confirmInput).trim();
    if (!code) return;
    sendVoiceTranscript('Confirm action', code);
  }

  return (
    <section className="team-card voice-panel" aria-labelledby="voice-heading">
      <div className="section-heading">
        <span className="section-icon"><Volume2 size={18} aria-hidden="true" /></span>
        <div>
          <p className="eyebrow">VOICE ASSISTANT</p>
          <h2 id="voice-heading">Talk or type commands</h2>
        </div>
        {sessionId && <span className="agent-label">Session ready</span>}
      </div>

      <p className="card-description">
        Try: “Plan a birthday party for 12, budget 15000 INR”, “search venues”, or “send the invitations”.
      </p>

      <form className="voice-form" onSubmit={handleSubmit}>
        <label className="sr-only" htmlFor="voice-transcript">Voice command</label>
        <div className="voice-input-row">
          <input
            id="voice-transcript"
            type="text"
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder="Type or speak a command…"
            maxLength={2000}
            disabled={busy}
          />
          <button
            className="poster-action"
            type="button"
            onClick={toggleMic}
            disabled={!speechSupported || busy}
            title={speechSupported ? 'Speak command' : 'Speech recognition unavailable in this browser'}
            aria-pressed={listening}
          >
            {listening ? <><MicOff size={15} /> Stop</> : <><Mic size={15} /> Speak</>}
          </button>
          <button
            className="poster-primary-button inline-cta"
            type="submit"
            disabled={busy || !transcript.trim()}
          >
            {busy ? <LoaderCircle className="spinning" size={14} /> : <Send size={14} />} Send
          </button>
        </div>
      </form>

      {progressNote && <p className="setup-hint" aria-live="polite">{progressNote}</p>}

      {replyText && (
        <div className="guest-message voice-reply" aria-live="polite">
          {replyText}
        </div>
      )}

      {actions.length > 0 && (
        <div className="voice-actions-list" aria-live="polite">
          {actions.map((action, idx) => (
            <span className="agent-label agent-planner" key={`${action.type}-${idx}`}>
              {action.type}
            </span>
          ))}
        </div>
      )}

      {pendingConfirm && (
        <div className="confirmation-banner" role="alert" aria-live="polite">
          <p>
            <strong>Confirmation required.</strong> Code:{' '}
            <code className="code-badge">{pendingConfirm.code}</code>
          </p>
          <div className="voice-input-row">
            <input
              aria-label="Enter voice confirmation code"
              type="text"
              value={confirmInput}
              onChange={(e) => setConfirmInput(e.target.value)}
              placeholder="Enter confirmation code"
              disabled={busy}
              autoComplete="off"
            />
            <button
              className="poster-primary-button inline-cta"
              type="button"
              disabled={busy || !confirmInput.trim()}
              onClick={() => handleConfirmWithCode(confirmInput)}
            >
              <CheckCircle2 size={14} /> Confirm code
            </button>
            {pendingConfirm.code && (
              <button
                className="poster-action"
                type="button"
                disabled={busy}
                onClick={() => handleConfirmWithCode(pendingConfirm.code)}
              >
                Confirm
              </button>
            )}
          </div>
        </div>
      )}

      {error && <div className="error-message" role="alert">{error}</div>}
    </section>
  );
}
