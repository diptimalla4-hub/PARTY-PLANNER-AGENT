import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  createVoiceSession,
  getEventStatus,
  getHealth,
  getVenues,
  readEventData,
  readSessionValue,
  storeVenueResults,
  voiceCommand,
  writeEventData,
  writeSessionValue,
  type ApiError,
  type EventIntake,
  type EventStatus,
  type VoiceResult,
} from '../api/client';
import {
  computePollDelayMs,
  executeWithSessionRetry,
  nextHealthState,
  type HealthStatus,
  type HealthTrackerState,
} from '../lib/plannerHelpers';

interface PlannerContextValue {
  eventId: string;
  setEventId: (value: string) => void;
  eventData: EventIntake | null;
  setEventData: (value: EventIntake | null) => void;
  sessionId: string;
  venues: Record<string, unknown> | null;
  setVenues: (value: Record<string, unknown> | null) => void;
  selectedVenueId: string;
  setSelectedVenueId: (value: string) => void;
  refreshVersion: number;
  health: HealthStatus;
  mailConfigured: boolean | null;
  eventStatus: EventStatus | null;
  statusLoading: boolean;
  statusError: string;
  pollerStopped: boolean;
  retryPolling: () => void;
  lastVoiceActions: VoiceResult['actions'];
  commandProgress: string;
  refreshPlanner: () => void;
  pendingVoiceConfirmation: { code: string; expiresAt?: string } | null;
  runVoiceCommand: (transcript: string, confirmationCode?: string, clientMessageId?: string) => Promise<VoiceResult>;
}

const PlannerContext = createContext<PlannerContextValue | null>(null);

export function PlannerProvider({ children }: { children: ReactNode }) {
  const [eventId, setEventIdState] = useState(() => readSessionValue('eventId'));
  const [eventData, setEventDataState] = useState<EventIntake | null>(readEventData);
  const [sessionId, setSessionId] = useState(() => readSessionValue('sessionId'));
  const [venues, setVenues] = useState<Record<string, unknown> | null>(() =>
    getVenues(readSessionValue('eventId')),
  );
  const [selectedVenueId, setSelectedVenueIdState] = useState(() => {
    try {
      return sessionStorage.getItem('poppy.selectedVenueId') || '';
    } catch {
      return '';
    }
  });
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [healthState, setHealthState] = useState<HealthTrackerState>({
    status: 'checking',
    consecutiveFailures: 0,
  });
  const [mailConfigured, setMailConfigured] = useState<boolean | null>(null);
  const [eventStatus, setEventStatus] = useState<EventStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [statusError, setStatusError] = useState('');
  const [pollerStopped, setPollerStopped] = useState(false);
  const [pollEpoch, setPollEpoch] = useState(0);
  const [lastVoiceActions, setLastVoiceActions] = useState<VoiceResult['actions']>([]);
  const [commandProgress, setCommandProgress] = useState('');
  const [pendingVoiceConfirmation, setPendingVoiceConfirmation] =
    useState<{ code: string; expiresAt?: string } | null>(null);
  const sessionPromiseRef = useRef<Promise<string> | null>(null);
  const pollFailuresRef = useRef(0);

  const setEventId = useCallback((value: string) => {
    setEventIdState(value);
    writeSessionValue('eventId', value);
  }, []);

  const setEventData = useCallback((value: EventIntake | null) => {
    setEventDataState(value);
    writeEventData(value);
  }, []);

  const setSelectedVenueId = useCallback((value: string) => {
    setSelectedVenueIdState(value);
    try {
      if (value) sessionStorage.setItem('poppy.selectedVenueId', value);
      else sessionStorage.removeItem('poppy.selectedVenueId');
    } catch {
      // Storage can be unavailable in private browsing modes.
    }
  }, []);

  const refreshPlanner = useCallback(() => {
    pollFailuresRef.current = 0;
    setPollerStopped(false);
    setRefreshVersion((version) => version + 1);
  }, []);

  const retryPolling = useCallback(() => {
    pollFailuresRef.current = 0;
    setPollerStopped(false);
    setStatusError('');
    setHealthState((current) => ({ ...current, status: 'checking', consecutiveFailures: 0 }));
    setPollEpoch((epoch) => epoch + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;

    const runCycle = async () => {
      if (cancelled || document.visibilityState !== 'visible') return;
      if (pollFailuresRef.current >= 5) {
        setPollerStopped(true);
        return;
      }

      let cycleRetryAfter: number | undefined;
      let cycleFailed = false;

      try {
        const result = await getHealth();
        if (cancelled) return;
        setMailConfigured(result.brevoConfigured === true);
        setHealthState((current) => nextHealthState(current, { ok: true }));
      } catch (error) {
        if (cancelled) return;
        const apiError = error as ApiError;
        cycleFailed = true;
        if (apiError.retryAfterSeconds && apiError.retryAfterSeconds > 0) {
          cycleRetryAfter = apiError.retryAfterSeconds;
        }
        setHealthState((current) =>
          nextHealthState(current, {
            ok: false,
            status: apiError.status,
            retryAfterSeconds: apiError.retryAfterSeconds,
          }),
        );
      }

      if (eventId) {
        setStatusLoading(true);
        try {
          const status = await getEventStatus(eventId);
          if (cancelled) return;
          setEventStatus(status);
          setStatusError('');
        } catch (error) {
          if (cancelled) return;
          const apiError = error as ApiError;
          cycleFailed = true;
          if (apiError.status === 429) {
            setHealthState((current) =>
              nextHealthState(current, {
                ok: false,
                status: 429,
                retryAfterSeconds: apiError.retryAfterSeconds,
              }),
            );
            if (apiError.retryAfterSeconds && (!cycleRetryAfter || apiError.retryAfterSeconds > cycleRetryAfter)) {
              cycleRetryAfter = apiError.retryAfterSeconds;
            }
          }
          const rawMessage = apiError instanceof Error ? apiError.message : 'Could not refresh event status.';
          setStatusError(
            apiError.status === 429 || /too many requests/i.test(rawMessage)
              ? (apiError.retryAfterSeconds
                  ? `Poppy is busy, retrying in ${apiError.retryAfterSeconds}s`
                  : 'Poppy is busy right now. Please wait a moment.')
              : rawMessage,
          );
        } finally {
          if (!cancelled) setStatusLoading(false);
        }
      } else {
        setEventStatus(null);
        setStatusError('');
        setStatusLoading(false);
      }

      if (cancelled) return;
      if (cycleFailed) {
        pollFailuresRef.current += 1;
      } else {
        pollFailuresRef.current = 0;
        setPollerStopped(false);
      }

      const nextDelay = computePollDelayMs({
        failures: pollFailuresRef.current,
        retryAfterSeconds: cycleRetryAfter,
      });
      if (nextDelay === null) {
        setPollerStopped(true);
        return;
      }
      if (document.visibilityState === 'visible') {
        timer = window.setTimeout(() => {
          void runCycle();
        }, nextDelay);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && pollFailuresRef.current < 5) {
        window.clearTimeout(timer);
        void runCycle();
      } else if (document.visibilityState !== 'visible') {
        window.clearTimeout(timer);
      }
    };

    void runCycle();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [eventId, refreshVersion, pollEpoch]);

  const runVoiceCommand = useCallback(async (
    transcript: string,
    confirmationCode?: string,
    clientMessageId?: string,
  ): Promise<VoiceResult> => {
    const newSession = async () => {
      if (!sessionPromiseRef.current) {
        sessionPromiseRef.current = createVoiceSession(eventId)
          .then((session) => {
            setSessionId(session.sessionId);
            writeSessionValue('sessionId', session.sessionId);
            setPendingVoiceConfirmation(null);
            return session.sessionId;
          })
          .finally(() => {
            sessionPromiseRef.current = null;
          });
      }
      return sessionPromiseRef.current;
    };
    const progress = (value: Record<string, unknown>) => {
      if (value.status === 'retrying') {
        setCommandProgress(typeof value.message === 'string' ? value.message : 'Poppy is busy, retrying…');
      } else if (value.step === 'venues' && value.status === 'running') {
        setCommandProgress('Searching nearby venues…');
      } else if (value.step === 'thinking' && value.status === 'running') {
        setCommandProgress('Thinking…');
      }
    };
    const command = (activeId: string) => voiceCommand({
      sessionId: activeId,
      transcript,
      ...(eventId ? { eventId } : {}),
      ...(confirmationCode ? { confirmationCode } : {}),
      ...(clientMessageId ? { clientMessageId } : {}),
    }, progress);
    setCommandProgress('Thinking…');
    let result: VoiceResult;
    try {
      result = await executeWithSessionRetry({
        sessionId,
        createSession: () => {
          writeSessionValue('sessionId', '');
          return newSession();
        },
        runCommand: command,
        hasConfirmationCode: Boolean(confirmationCode),
      });
    } catch (error) {
      if ((error as ApiError).status === 404 && confirmationCode) {
        setPendingVoiceConfirmation(null);
        writeSessionValue('sessionId', '');
        setSessionId('');
        throw new Error('This confirmation session expired. Preview the action again to get a new code.');
      }
      throw error;
    } finally {
      setCommandProgress('');
    }

    if (result.needsConfirmation && result.confirmationCode) {
      setPendingVoiceConfirmation({
        code: result.confirmationCode,
        ...(result.expiresAt ? { expiresAt: result.expiresAt } : {}),
      });
    } else {
      setPendingVoiceConfirmation(null);
    }

    for (const action of result.actions || []) {
      const actionResult = action.result;
      const actionEventId = actionResult && typeof actionResult.eventId === 'string'
        ? actionResult.eventId
        : eventId;
      if (actionEventId && actionEventId !== eventId) {
        setEventId(actionEventId);
      }
      if (action.type === 'create_or_update_event' && actionResult?.eventData
        && typeof actionResult.eventData === 'object') {
        setEventData(actionResult.eventData as EventIntake);
      }
      if (action.type === 'set_budget' && actionResult?.budget
        && typeof actionResult.budget === 'object' && eventData) {
        const budget = actionResult.budget as EventIntake['budget'];
        setEventData({ ...eventData, budget });
      }
      if (actionResult?.venueResults && typeof actionResult.venueResults === 'object' && actionEventId) {
        const venueResults = actionResult.venueResults as Record<string, unknown>;
        setVenues(venueResults);
        storeVenueResults(actionEventId, venueResults);
      } else if (action.type === 'search_venues' && actionResult && actionEventId) {
        setVenues(actionResult);
        storeVenueResults(actionEventId, actionResult);
      }
      if (action.type === 'pick_venue' && actionResult && actionResult.venue
        && typeof actionResult.venue === 'object') {
        const venue = actionResult.venue as Record<string, unknown>;
        if (typeof venue.venueId === 'string') setSelectedVenueId(venue.venueId);
      }
    }
    setLastVoiceActions(result.actions || []);
    if (result.actions?.length) refreshPlanner();
    return result;
  }, [eventData, eventId, refreshPlanner, sessionId, setEventData, setEventId]);

  const value = useMemo<PlannerContextValue>(() => ({
    eventId,
    setEventId,
    eventData,
    setEventData,
    sessionId,
    venues,
    setVenues,
    selectedVenueId,
    setSelectedVenueId,
    refreshVersion,
    health: healthState.status,
    mailConfigured,
    eventStatus,
    statusLoading,
    statusError,
    pollerStopped,
    retryPolling,
    lastVoiceActions,
    commandProgress,
    refreshPlanner,
    pendingVoiceConfirmation,
    runVoiceCommand,
  }), [
    eventId,
    setEventId,
    eventData,
    setEventData,
    sessionId,
    venues,
    selectedVenueId,
    setSelectedVenueId,
    refreshVersion,
    healthState.status,
    mailConfigured,
    eventStatus,
    statusLoading,
    statusError,
    pollerStopped,
    retryPolling,
    lastVoiceActions,
    commandProgress,
    refreshPlanner,
    pendingVoiceConfirmation,
    runVoiceCommand,
  ]);

  return <PlannerContext.Provider value={value}>{children}</PlannerContext.Provider>;
}

export function usePlanner(): PlannerContextValue {
  const context = useContext(PlannerContext);
  if (!context) throw new Error('usePlanner must be used within a PlannerProvider');
  return context;
}
