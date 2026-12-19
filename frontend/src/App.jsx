import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Clock3,
  LoaderCircle,
  MapPin,
  MessageCircle,
  PartyPopper,
  RotateCcw,
  Sparkles,
  Wallet,
  XCircle,
} from 'lucide-react';
import {
  getHealth,
  getRsvpSummary,
  getStoredEventData,
  getStoredEventId,
  getStoredSelectedVenueId,
  getStoredSessionId,
  getVenues,
  listGuests,
  planPartyRequest,
  searchVenues,
  setStoredEventId,
  setStoredEventData,
  setStoredSelectedVenueId,
  setStoredSessionId,
} from './api/client.js';
import EventIntakeSection from './components/EventIntakeSection.jsx';
import GuestsSection from './components/GuestsSection.jsx';
import InvitationSection from './components/InvitationSection.jsx';
import PosterPanel from './components/PosterPanel.jsx';
import RsvpDashboardSection from './components/RsvpDashboardSection.jsx';
import VenuesSection from './components/VenuesSection.jsx';
import VoiceAdapterPanel from './components/VoiceAdapterPanel.jsx';

const examples = [
  'A relaxed garden birthday for 12 next Saturday, budget ₹15,000.',
  'A cozy housewarming for 25 people with vegetarian food, under ₹30,000.',
  'A small office farewell dinner for 18 people in Bengaluru.',
];

const FLOW_STEPS = [
  { id: 'intake', number: '01', label: 'Event & budget' },
  { id: 'venues', number: '02', label: 'Venues & outreach' },
  { id: 'guests', number: '03', label: 'Guests' },
  { id: 'invitation', number: '04', label: 'Invitation' },
  { id: 'rsvps', number: '05', label: 'RSVP dashboard' },
];

const agentDetails = {
  researcher: { label: 'Researcher', icon: MapPin },
  planner: { label: 'Planner', icon: Clock3 },
  writer: { label: 'Writer', icon: MessageCircle },
  reviewer: { label: 'Reviewer', icon: CheckCircle2 },
  orchestrator: { label: 'Orchestrator', icon: Sparkles },
};

function formatCurrency(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Not estimated';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(value);
}

function TaskStatus({ status }) {
  if (status === 'running') {
    return <LoaderCircle aria-label="Running" className="status-icon spinning" size={17} />;
  }
  if (status === 'done') {
    return <Check aria-label="Done" className="status-icon done" size={17} />;
  }
  if (status === 'failed') {
    return <XCircle aria-label="Failed" className="status-icon failed" size={17} />;
  }
  return <Circle aria-label="Pending" className="status-icon pending" size={17} />;
}

function AgentLabel({ agent }) {
  const details = agentDetails[agent] || agentDetails.orchestrator;
  const Icon = details.icon;
  return (
    <span className={`agent-label agent-${agent}`}>
      <Icon size={14} aria-hidden="true" />
      {details.label}
    </span>
  );
}

function getAgentStatus(taskPlan, agent) {
  const tasks = taskPlan.filter((task) => task.agent === agent);
  if (tasks.some((task) => task.status === 'running')) return 'running';
  if (tasks.some((task) => task.status === 'failed')) return 'failed';
  if (tasks.some((task) => task.status === 'done')) return 'done';
  return 'pending';
}

function SectionHeading({ eyebrow, title, agent, icon: Icon }) {
  return (
    <div className="section-heading">
      <span className="section-icon"><Icon size={18} aria-hidden="true" /></span>
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h2>{title}</h2>
      </div>
      <AgentLabel agent={agent} />
    </div>
  );
}

const initialInvitationState = {
  design: null,
  previewHtml: '',
  approved: false,
  confirmationCode: '',
  expiresAt: '',
  sendResult: null,
};

function App() {
  const [goal, setGoal] = useState('');
  const [taskPlan, setTaskPlan] = useState([]);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [isPlanning, setIsPlanning] = useState(false);
  const [backendStatus, setBackendStatus] = useState('checking');
  const [storageLabel, setStorageLabel] = useState('');
  const [poster, setPoster] = useState(null);
  const [clarificationQuestion, setClarificationQuestion] = useState('');
  const [clarificationAnswer, setClarificationAnswer] = useState('');
  const [clarificationHistory, setClarificationHistory] = useState([]);
  const [savedEventId, setSavedEventId] = useState(() => getStoredEventId());
  const [voiceSessionId, setVoiceSessionId] = useState(() => getStoredSessionId());
  const [activeStep, setActiveStep] = useState('intake');
  const [eventData, setEventData] = useState(getStoredEventData);
  const [allowEmail, setAllowEmail] = useState(() => Boolean(getStoredEventData()?.contactPreferences?.allowEmail));
  const [allowWhatsApp, setAllowWhatsApp] = useState(() => Boolean(getStoredEventData()?.contactPreferences?.allowWhatsApp));
  const [venuesResult, setVenuesResult] = useState(null);
  const [selectedVenueId, setSelectedVenueId] = useState(() => getStoredSelectedVenueId(getStoredEventId()));
  const [guests, setGuests] = useState([]);
  const [invitationState, setInvitationState] = useState(initialInvitationState);
  const [rsvpSummary, setRsvpSummary] = useState(null);

  const syncEventId = useCallback((nextId) => {
    setSavedEventId(nextId);
    setStoredEventId(nextId);
    if (!nextId || nextId !== savedEventId) {
      setEventData(null);
      setStoredEventData(null);
      setAllowEmail(false);
      setAllowWhatsApp(false);
      setSelectedVenueId('');
      setVenuesResult(null);
      setGuests([]);
      setInvitationState(initialInvitationState);
      setRsvpSummary(null);
    }
  }, [savedEventId]);

  const syncVoiceSessionId = useCallback((nextSessionId) => {
    setVoiceSessionId(nextSessionId);
    setStoredSessionId(nextSessionId);
  }, []);

  const syncSelectedVenueId = useCallback((venueId) => {
    setSelectedVenueId(venueId);
    if (savedEventId) setStoredSelectedVenueId(savedEventId, venueId);
  }, [savedEventId]);

  useEffect(() => {
    let active = true;
    getHealth()
      .then((health) => {
        if (!active) return;
        setBackendStatus(health.geminiConfigured ? 'ready' : 'no-key');
        setStorageLabel(health.dataStore === 'supabase'
          ? health.supabaseConfigured ? 'Supabase storage' : 'Supabase setup needed'
          : 'Local event storage');
      })
      .catch(() => {
        if (active) setBackendStatus('offline');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!savedEventId) return;
    let active = true;
    getVenues(savedEventId).then((cached) => {
      if (active && cached) setVenuesResult(cached);
    });
    listGuests(savedEventId)
      .then((data) => {
        if (active) setGuests(data.guests || []);
      })
      .catch(() => {});
    getRsvpSummary(savedEventId)
      .then((data) => {
        if (active) setRsvpSummary(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [savedEventId]);

  async function runPlanParty(body, isClarifying = false) {
    if (isPlanning) return;
    setIsPlanning(true);
    setError('');
    setResult(null);
    setTaskPlan([]);
    setPoster(null);
    if (!isClarifying && body.goal && !body.eventId) syncEventId('');

    try {
      const payload = await planPartyRequest(body, (eventName, data) => {
        if (eventName === 'progress') setTaskPlan(data.taskPlan);
        if (eventName === 'event_saved' && data.eventId) syncEventId(data.eventId);
      });

      if (payload?.needsClarification && typeof payload.question === 'string') {
        if (clarificationQuestion && clarificationAnswer.trim()) {
          setClarificationHistory((history) => [
            ...history,
            { question: clarificationQuestion, answer: clarificationAnswer.trim() },
          ]);
        }
        setClarificationQuestion(payload.question);
        setClarificationAnswer('');
        return;
      }
      if (!payload || !Array.isArray(payload.taskPlan)) {
        throw new Error('The server returned an invalid party plan.');
      }
      setTaskPlan(payload.taskPlan);
      setResult(payload);
      if (payload.eventId) syncEventId(payload.eventId);
      setClarificationQuestion('');
      setClarificationAnswer('');
      setClarificationHistory([]);
    } catch (requestError) {
      setError(requestError.message || 'Unable to create the party plan.');
      setTaskPlan((current) =>
        current.map((task) =>
          task.status === 'running' ? { ...task, status: 'failed' } : task,
        ),
      );
    } finally {
      setIsPlanning(false);
    }
  }

  async function planParty(event) {
    event.preventDefault();
    const trimmedGoal = goal.trim();
    const answer = clarificationAnswer.trim();
    const clarifications = clarificationQuestion
      ? [...clarificationHistory, { question: clarificationQuestion, answer }]
      : [];
    if (!trimmedGoal || isPlanning || (clarificationQuestion && !answer)) return;
    await runPlanParty({
      goal: trimmedGoal,
      ...(clarifications.length ? { clarifications } : {}),
      contactPreferences: { allowEmail, allowWhatsApp },
    }, Boolean(clarificationQuestion));
  }

  function resetForm() {
    setGoal('');
    setTaskPlan([]);
    setResult(null);
    setError('');
    setPoster(null);
    setClarificationQuestion('');
    setClarificationAnswer('');
    setClarificationHistory([]);
    syncEventId('');
  }

  async function handleVoiceActions(voiceActions) {
    for (const action of voiceActions) {
      const res = action.result || {};
      if (action.type === 'create_or_update_event' && res.eventId) {
        syncEventId(res.eventId);
        setActiveStep('venues');
      }
      if (action.type === 'set_budget' && res.budget && eventData) {
        const updatedEvent = {
          ...eventData,
          budget: { ...eventData.budget, ...res.budget },
        };
        setEventData(updatedEvent);
        setStoredEventData(updatedEvent);
      }
      if (action.type === 'search_venues') {
        const targetId = res.eventId || savedEventId;
        if (targetId) {
          const fullVenues = await searchVenues(targetId).catch(() => null);
          if (fullVenues) setVenuesResult(fullVenues);
          setActiveStep('venues');
        }
      }
      if (action.type === 'pick_venue' && res.venue?.venueId) {
        if (res.eventId && res.eventId !== savedEventId) syncEventId(res.eventId);
        setSelectedVenueId(res.venue.venueId);
        setStoredSelectedVenueId(res.eventId || savedEventId, res.venue.venueId);
        setActiveStep('venues');
      }
      if (['add_guest', 'delete_guest'].includes(action.type) && savedEventId) {
        const data = await listGuests(savedEventId).catch(() => null);
        if (data?.guests) setGuests(data.guests);
        setActiveStep('guests');
      }
      if (['design_invitation', 'preview_invitation', 'approve_invitation'].includes(action.type)) {
        setInvitationState((prev) => ({
          ...prev,
          design: res.designId ? res : prev.design,
          previewHtml: res.preview?.html || prev.previewHtml,
          approved: typeof res.approved === 'boolean' ? res.approved : prev.approved,
          confirmationCode: res.confirmationCode || prev.confirmationCode,
          expiresAt: res.expiresAt || prev.expiresAt,
        }));
        setActiveStep('invitation');
      }
      if (action.type === 'send_invitations') {
        setInvitationState((prev) => ({ ...prev, sendResult: res, confirmationCode: '' }));
        if (savedEventId) {
          const data = await listGuests(savedEventId).catch(() => null);
          if (data?.guests) setGuests(data.guests);
        }
        setActiveStep('invitation');
      }
      if (action.type === 'get_rsvp_summary') {
        setRsvpSummary(res);
        setActiveStep('rsvps');
      }
      if (action.type === 'design_poster' && res.variants) {
        setPoster(res);
        if (!result) setActiveStep('invitation');
      }
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Gatherwell home">
          <span className="brand-mark"><PartyPopper size={20} /></span>
          <span>gatherwell<span className="brand-period">.</span></span>
        </a>
        <div className={`connection connection-${backendStatus}`} aria-live="polite">
          <span className="connection-dot" />
          {backendStatus === 'checking' && 'Connecting'}
          {backendStatus === 'ready' && 'AI planner ready'}
          {backendStatus === 'no-key' && 'Add Gemini API key'}
          {backendStatus === 'offline' && 'Backend offline'}
          {backendStatus === 'ready' && storageLabel && <span className="storage-label">· {storageLabel}</span>}
        </div>
      </header>

      <main>
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow hero-eyebrow"><Sparkles size={14} /> YOUR EVENT, THOUGHTFULLY PLANNED</p>
            <h1>Good times<br />start <span>right here.</span></h1>
            <p className="hero-description">
              Tell us what you’re celebrating. Your own little planning team will take it from there.
            </p>
          </div>
          <div className="hero-doodle" aria-hidden="true">
            <span className="doodle-sun">✳</span>
            <div className="doodle-card">
              <span className="doodle-tag">LET’S CELEBRATE</span>
              <span className="doodle-title">Make it<br />memorable.</span>
              <span className="doodle-squiggle">〰</span>
            </div>
            <span className="doodle-spark">✦</span>
          </div>
        </section>

        <section className="planner-grid" aria-label="Party planner">
          <div className="request-card">
            <div className="card-kicker"><span>01</span> THE OCCASION</div>
            <h2>What are we celebrating?</h2>
            <p className="card-description">A few details help your team make a plan that feels like yours.</p>
            <form onSubmit={planParty}>
              <label className="sr-only" htmlFor="party-goal">Describe your party</label>
              <textarea
                id="party-goal"
                maxLength={2000}
                placeholder="e.g. A relaxed outdoor birthday for Sarah next Saturday. 12 guests, good food, a little music, and a budget of ₹15,000…"
                value={goal}
                onChange={(event) => {
                  setGoal(event.target.value);
                  if (clarificationQuestion) {
                    setClarificationQuestion('');
                    setClarificationAnswer('');
                    setClarificationHistory([]);
                  }
                }}
                required
                minLength={10}
              />
              <div className="textarea-meta">
                <span>Include a date, guest count, location or budget if you know them.</span>
                <span>{goal.length}/2000</span>
              </div>
              {clarificationQuestion && (
                <div className="clarification-box" role="status">
                  <label htmlFor="party-clarification">{clarificationQuestion}</label>
                  <input
                    id="party-clarification"
                    value={clarificationAnswer}
                    onChange={(event) => setClarificationAnswer(event.target.value)}
                    maxLength={500}
                    disabled={isPlanning}
                    autoComplete="off"
                  />
                </div>
              )}
              <div className="consent-options">
                <label>
                  <input type="checkbox" checked={allowEmail} onChange={(event) => setAllowEmail(event.target.checked)} />
                  <span>Allow email invitations for this event</span>
                </label>
                <label>
                  <input type="checkbox" checked={allowWhatsApp} onChange={(event) => setAllowWhatsApp(event.target.checked)} />
                  <span>Allow WhatsApp invitations for this event</span>
                </label>
                <p>Messages are never sent without invitation preview and your explicit confirmation.</p>
              </div>
              <div className="example-prompts">
                <span>NEED A START?</span>
                {examples.map((example, index) => (
                  <button
                    className="example-chip"
                    key={example}
                    onClick={() => {
                      setGoal(example);
                      setClarificationQuestion('');
                      setClarificationAnswer('');
                      setClarificationHistory([]);
                    }}
                    type="button"
                    title={example}
                  >
                    {['Birthday', 'Housewarming', 'Office'][index]}
                  </button>
                ))}
              </div>
              <button
                className="submit-button"
                type="submit"
                disabled={isPlanning || goal.trim().length < 10 || (Boolean(clarificationQuestion) && !clarificationAnswer.trim())}
              >
                {isPlanning ? (
                  <><LoaderCircle className="spinning" size={18} /> Your team is on it</>
                ) : (
                  <>Plan my party <ArrowRight size={18} /></>
                )}
              </button>
            </form>
            {savedEventId && (
              <p className="setup-hint" role="status">Saved event: <code>{savedEventId}</code></p>
            )}
            {error && <div className="error-message" role="alert">{error}</div>}
            {!error && backendStatus === 'no-key' && (
              <p className="setup-hint">Add your Gemini API key to <code>backend/.env</code> to start planning.</p>
            )}
            {!error && backendStatus === 'offline' && (
              <p className="setup-hint">Start the backend with <code>npm.cmd run dev</code> inside the backend folder.</p>
            )}
          </div>

          <aside className="team-card">
            <div className="card-kicker"><span>02</span> YOUR PLANNING CREW</div>
            <h2>Four minds, one great party.</h2>
            <div className="team-list">
              {[
                ['researcher', 'Finds options', 'Venues, food & thoughtful details'],
                ['planner', 'Maps it out', 'A practical timeline & budget'],
                ['writer', 'Sets the tone', 'An invitation your guests will love'],
                ['reviewer', 'Checks the plan', 'Feasibility, gaps & a final polish'],
              ].map(([agent, title, description]) => (
                <div className="team-member" key={agent}>
                  <span className={`team-avatar avatar-${agent}`}>
                    {agent === 'researcher' && <MapPin size={17} />}
                    {agent === 'planner' && <Clock3 size={17} />}
                    {agent === 'writer' && <MessageCircle size={17} />}
                    {agent === 'reviewer' && <CheckCircle2 size={17} />}
                  </span>
                  <div className="team-member-copy">
                    <strong>{title}</strong>
                    <span>{description}</span>
                  </div>
                  <TaskStatus status={getAgentStatus(taskPlan, agent)} />
                </div>
              ))}
            </div>
            <div className="crew-note">
              <Sparkles size={15} />
              <span>Your plan is reviewed for practicality and budget fit before it’s ready.</span>
            </div>
          </aside>
        </section>

        <section className="workflow-section" aria-label="Guided event workflow">
          <div className="workflow-header">
            <div>
              <p className="eyebrow">STEP-BY-STEP EVENT WORKSPACE</p>
              <h2>Intake, venues, guests, invites &amp; RSVPs</h2>
            </div>
            <nav className="stepper-nav" aria-label="Event steps">
              {FLOW_STEPS.map((step) => (
                <button
                  key={step.id}
                  type="button"
                  className={`example-chip stepper-chip ${activeStep === step.id ? 'stepper-chip-active' : ''}`}
                  aria-current={activeStep === step.id ? 'step' : undefined}
                  onClick={() => setActiveStep(step.id)}
                >
                  <span>{step.number}</span> {step.label}
                </button>
              ))}
            </nav>
          </div>

          <div className="workflow-grid">
            <div className="workflow-main">
              {activeStep === 'intake' && (
                <EventIntakeSection
                  eventId={savedEventId}
                  initialAllowEmail={allowEmail}
                  initialAllowWhatsApp={allowWhatsApp}
                  onEventCreated={(newEventId, payload) => {
                    syncEventId(newEventId);
                    const savedEvent = { ...payload, eventId: newEventId };
                    setEventData(savedEvent);
                    setStoredEventData(savedEvent);
                    setAllowEmail(Boolean(payload.contactPreferences?.allowEmail));
                    setAllowWhatsApp(Boolean(payload.contactPreferences?.allowWhatsApp));
                  }}
                  onGoToVenues={() => setActiveStep('venues')}
                />
              )}

              {activeStep === 'venues' && (
                <VenuesSection
                  eventId={savedEventId}
                  eventData={eventData}
                  venuesResult={venuesResult}
                  selectedVenueId={selectedVenueId}
                  onVenuesLoaded={(data) => setVenuesResult(data)}
                  onVenueSelected={(venueId) => syncSelectedVenueId(venueId)}
                  planningVenue={isPlanning}
                  onGenerateVenuePlan={() => {
                    if (savedEventId && selectedVenueId) {
                      runPlanParty({ eventId: savedEventId, venueId: selectedVenueId }, true);
                    }
                  }}
                />
              )}

              {activeStep === 'guests' && (
                <GuestsSection
                  eventId={savedEventId}
                  guests={guests}
                  onGuestsChange={(nextGuests) => setGuests(nextGuests)}
                />
              )}

              {activeStep === 'invitation' && (
                <>
                  <InvitationSection
                    eventId={savedEventId}
                    selectedVenueId={selectedVenueId}
                    guests={guests}
                    invitationState={invitationState}
                    onInvitationChange={setInvitationState}
                    onGuestsUpdated={async () => {
                      if (!savedEventId) return;
                      const data = await listGuests(savedEventId).catch(() => null);
                      if (data?.guests) setGuests(data.guests);
                    }}
                  />
                  {!result && savedEventId && (
                    <PosterPanel
                      eventId={savedEventId}
                      eventType={eventData?.eventType}
                      poster={poster}
                      onPosterChange={setPoster}
                    />
                  )}
                </>
              )}

              {activeStep === 'rsvps' && (
                <RsvpDashboardSection
                  eventId={savedEventId}
                  rsvpSummary={rsvpSummary}
                  onRsvpLoaded={setRsvpSummary}
                />
              )}
            </div>

            <aside className="workflow-side">
              <VoiceAdapterPanel
                eventId={savedEventId}
                sessionId={voiceSessionId}
                onSessionIdChange={syncVoiceSessionId}
                onVoiceActions={handleVoiceActions}
              />
            </aside>
          </div>
        </section>

        {(taskPlan.length > 0 || result) && (
          <section className="results-section" aria-live="polite">
            <div className="results-title-row">
              <div>
                <p className="eyebrow">YOUR PARTY, COMING TOGETHER</p>
                <h2>
                  {result
                    ? 'The plan is in.'
                    : isPlanning
                      ? 'Your crew is on it…'
                      : 'Needs a quick setup'}
                </h2>
              </div>
              {result && (
                <button className="reset-button" type="button" onClick={resetForm}>
                  <RotateCcw size={15} /> Plan another
                </button>
              )}
            </div>

            {taskPlan.length > 0 && (
              <div className="task-card">
                <div className="task-card-heading">
                  <h3>Task Plan</h3>
                  <span>{taskPlan.filter((task) => task.status === 'done').length}/{taskPlan.length} steps</span>
                </div>
                <div className="task-list">
                  {taskPlan.map((task, index) => (
                    <div className="task-row" key={task.id}>
                      <TaskStatus status={task.status} />
                      <span className="task-number">{String(index + 1).padStart(2, '0')}</span>
                      <span className="task-title">{task.label}</span>
                      <AgentLabel agent={task.agent} />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {result && (
              <div className="result-grid">
                <section className="result-card research-result">
                  <SectionHeading eyebrow="THE OPTIONS" title="Researcher's Findings" agent="researcher" icon={MapPin} />
                  <p className="result-summary">{result.research.summary}</p>
                  <div className="venue-list">
                    {result.research.venueOptions.map((venue, index) => (
                      <article className="venue-item" key={`${venue.name}-${index}`}>
                        <div className="venue-heading">
                          <strong>{venue.name}</strong>
                          <span>{formatCurrency(venue.estimatedCost)}</span>
                        </div>
                        <span className="venue-type">{venue.type}</span>
                        <p>{venue.pros}</p>
                        {venue.caveats && <small>{venue.caveats}</small>}
                      </article>
                    ))}
                  </div>
                  <h3 className="subheading">Food & drink</h3>
                  <ul className="plain-list">
                    {result.research.foodAndDrink.map((item, index) => <li key={index}>{item}</li>)}
                  </ul>
                  <h3 className="subheading">Decor touches</h3>
                  <ul className="plain-list">
                    {result.research.decorIdeas.map((item, index) => <li key={index}>{item}</li>)}
                  </ul>
                </section>

                <section className="result-card timeline-result">
                  <SectionHeading eyebrow="THE GAME PLAN" title="Planner's Timeline" agent="planner" icon={Clock3} />
                  <div className="timeline">
                    {result.plan.timeline.map((item, index) => (
                      <div className="timeline-item" key={`${item.time}-${index}`}>
                        <span className="timeline-time">{item.time}</span>
                        <span className="timeline-dot" />
                        <div>
                          <strong>{item.task}</strong>
                          <span>{item.owner}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="budget-box">
                    <div className="budget-heading"><Wallet size={17} /> Estimated budget</div>
                    {result.plan.budgetBreakdown.map((item, index) => (
                      <div className="budget-line" key={`${item.item}-${index}`}>
                        <span>{item.item}</span><span>{formatCurrency(item.estimatedCost)}</span>
                      </div>
                    ))}
                    <div className="budget-total">
                      <span>Estimated total</span><strong>{formatCurrency(result.plan.estimatedTotal)}</strong>
                    </div>
                  </div>
                  <h3 className="subheading">A little checklist</h3>
                  <ul className="check-list">
                    {result.plan.checklist.map((item, index) => (
                      <li key={index}><Check size={15} /> {item}</li>
                    ))}
                  </ul>
                </section>

                <section className="result-card invitation-result">
                  <SectionHeading eyebrow="THE INVITE" title="Writer's Invitation" agent="writer" icon={MessageCircle} />
                  <div className="invitation-copy">{result.invitation.invitation}</div>
                  {result.invitation.guestMessage && (
                    <>
                      <h3 className="subheading">A quick guest message</h3>
                      <div className="guest-message">{result.invitation.guestMessage}</div>
                    </>
                  )}
                  {result.invitation.summary && <p className="result-summary">{result.invitation.summary}</p>}
                  <PosterPanel
                    eventId={result.eventId}
                    eventType={result.event?.eventType || eventData?.eventType}
                    poster={poster}
                    onPosterChange={setPoster}
                  />
                </section>

                <section className={`result-card review-result ${result.review.approved ? 'review-approved' : 'review-attention'}`}>
                  <SectionHeading eyebrow="THE FINAL CHECK" title="Reviewer's Critique" agent="reviewer" icon={CheckCircle2} />
                  <div className="review-verdict">
                    {result.review.approved ? <CheckCircle2 size={18} /> : <ArrowDown size={18} />}
                    <span>{result.review.approved ? 'Looking good' : 'A few things to keep in mind'}</span>
                  </div>
                  <p className="result-summary">{result.review.feedback}</p>
                  {result.review.issues.length > 0 && (
                    <ul className="plain-list issue-list">
                      {result.review.issues.map((issue, index) => <li key={index}>{issue}</li>)}
                    </ul>
                  )}
                  {result.reviewHistory.length > 1 && (
                    <p className="review-loops">
                      Reviewed {result.reviewHistory.length} times, with up to 2 revision rounds.
                    </p>
                  )}
                </section>

                <p className="planning-disclaimer">
                  These are AI-generated suggestions, not live availability or vendor quotes. Confirm prices,
                  opening hours, permissions and bookings directly before making plans.
                </p>
              </div>
            )}
          </section>
        )}
      </main>
      <footer className="footer">
        <span>Made for good gatherings.</span>
        <span>Thoughtful plans, less stress <span className="footer-heart">♥</span></span>
      </footer>
    </div>
  );
}

export default App;
