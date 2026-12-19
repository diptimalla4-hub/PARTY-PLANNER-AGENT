import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { importGuests } from '../api/client';
import { buildSpeechUtterance } from '../lib/plannerHelpers';
import { usePlanner } from './PlannerContext';
import type { Message, PartyEvent, ScreenId } from '../types/party';

type SpeechStatus = 'idle' | 'speaking' | 'paused';

const CANNED_LOCAL_REPLIES = {
  greeting: [
    'Hi! Share your event type, future date, guest count, budget, and city to start.',
    'Hello! Tell me the occasion, date, headcount, budget, and city when ready.',
    'Hey there! Give me your occasion, date, guests, budget, and city and I will find venues.',
  ],
  thanks: [
    'Anytime! What part should we handle next?',
    'Glad to help—want to check venues, guests, or invites next?',
    'Happy to help! Ready whenever you want to take the next step.',
  ],
  busy: [
    'Poppy is busy catching up—try sending again in a few seconds.',
    'Traffic is high right now; please try your request in a moment.',
    'Poppy is clearing the queue right now. Retry in a few seconds.',
  ],
  error: [
    'Could not finish that step. Try rephrasing or picking another action.',
    'Hit a temporary snag with that request. Try again shortly.',
    'Something got interrupted—try once more or pick a quick suggestion below.',
  ],
};

function nextVariant(ref: { current: Record<string, number> }, kind: keyof typeof CANNED_LOCAL_REPLIES): string {
  const options = CANNED_LOCAL_REPLIES[kind];
  const prev = typeof ref.current[kind] === 'number' ? ref.current[kind] : -1;
  const next = (prev + 1) % options.length;
  ref.current[kind] = next;
  return options[next];
}

const INITIAL_MESSAGES: Message[] = [
  {
    id: 'welcome-1',
    role: 'assistant',
    content: 'Ready to help plan your celebration. Share the event date, guest count, location, and budget in INR when you are ready.',
    createdAt: formatClockTime(),
  },
];

interface EventContextValue {
  activeScreen: ScreenId;
  setActiveScreen: (screen: ScreenId) => void;
  currentEvent: PartyEvent;
  messages: Message[];
  isThinking: boolean;
  commandProgress: string;
  speechStatus: SpeechStatus;
  voiceError: string;
  sendMessage: (text: string, attachmentName?: string) => Promise<void>;
  sendVoiceTranscript: (text: string, confirmationCode?: string) => Promise<void>;
  confirmVoiceAction: (confirmationCode: string, speakBack?: boolean) => Promise<void>;
  importGuestFile: (file: File) => Promise<void>;
  pauseSpeaking: () => void;
  resumeSpeaking: () => void;
  stopSpeaking: () => void;
  clearVoiceError: () => void;
  clearMessages: () => void;
  voiceAutoStartTick: number;
  openVoiceAndListen: () => void;
  composerDraft: string;
  setComposerDraft: (value: string) => void;
}

const EventContext = createContext<EventContextValue | null>(null);

function formatClockTime(): string {
  return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function EventProvider({ children }: { children: ReactNode }) {
  const { eventData, eventId, runVoiceCommand, refreshPlanner, commandProgress } = usePlanner();
  const [activeScreen, setActiveScreen] = useState<ScreenId>('home');
  const [messages, setMessages] = useState<Message[]>(INITIAL_MESSAGES);
  const [isThinking, setIsThinking] = useState(false);
  const [voiceAutoStartTick, setVoiceAutoStartTick] = useState(0);
  const [composerDraft, setComposerDraft] = useState('');
  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>('idle');
  const [voiceError, setVoiceError] = useState('');
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const commandInFlightRef = useRef(false);
  const lastCommandRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  const cannedVariantRef = useRef<Record<string, number>>({});

  const currentEvent = { name: eventData?.eventType || 'your celebration' };

  useEffect(() => {
    if (!('speechSynthesis' in window)) return undefined;
    const updateVoices = () => {
      voicesRef.current = window.speechSynthesis.getVoices();
    };
    updateVoices();
    window.speechSynthesis.addEventListener('voiceschanged', updateVoices);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', updateVoices);
  }, []);

  const stopSpeaking = useCallback(() => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    setSpeechStatus('idle');
  }, []);

  const pauseSpeaking = useCallback(() => {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.pause();
    setSpeechStatus('paused');
  }, []);

  const resumeSpeaking = useCallback(() => {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.resume();
    setSpeechStatus('speaking');
  }, []);

  const speakReply = useCallback((text: string) => {
    if (!('speechSynthesis' in window)) {
      setVoiceError('Spoken replies are not supported in this browser. You can read the reply in chat.');
      return;
    }
    const voices = window.speechSynthesis.getVoices();
    voicesRef.current = voices;
    const utterance = buildSpeechUtterance(text, voices, SpeechSynthesisUtterance) as SpeechSynthesisUtterance;
    stopSpeaking();
    utterance.onstart = () => setSpeechStatus('speaking');
    utterance.onend = () => setSpeechStatus('idle');
    utterance.onerror = (event) => {
      setSpeechStatus('idle');
      if (event.error === 'not-allowed') {
        setVoiceError('Your browser blocked spoken playback. You can read the reply in chat.');
      }
    };
    window.speechSynthesis.speak(utterance);
  }, [stopSpeaking]);

  const performCommand = useCallback(async (
    text: string,
    confirmationCode?: string,
    speakBack = false,
    attachmentName?: string,
  ) => {
    const trimmed = text.trim();
    if (!trimmed || isThinking || commandInFlightRef.current) return;
    const now = Date.now();
    const commandKey = `${trimmed}::${confirmationCode || ''}`;
    if (!confirmationCode && lastCommandRef.current.key === commandKey && now - lastCommandRef.current.at < 300) {
      return;
    }
    lastCommandRef.current = { key: commandKey, at: now };
    commandInFlightRef.current = true;
    const clientMessageId = typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `msg-${now}-${Math.random().toString(36).slice(2, 8)}`;
    const userMessage: Message = {
      id: `user-${clientMessageId}`,
      role: 'user',
      content: trimmed,
      createdAt: formatClockTime(),
      attachmentName,
    };
    setMessages((prev) => [...prev, userMessage]);
    setIsThinking(true);

    try {
      const localReply = !confirmationCode
        ? (() => {
            if (/^(hi|hello|hey|good (?:morning|afternoon|evening))(?:\s+poppy)?[!. ]*$/i.test(trimmed)) {
              return nextVariant(cannedVariantRef, 'greeting');
            }
            if (/^(thanks|thank you)[!. ]*$/i.test(trimmed)) {
              return nextVariant(cannedVariantRef, 'thanks');
            }
            return '';
          })()
        : '';
      const result = localReply
        ? { replyText: localReply, spokenText: localReply, actions: [], needsConfirmation: false }
        : await runVoiceCommand(trimmed, confirmationCode, clientMessageId);
      setMessages((prev) => [...prev, {
          id: `assistant-${Date.now()}`,
          role: 'assistant' as const,
          content: result.replyText,
          createdAt: formatClockTime(),
          actions: result.actions,
          needsConfirmation: result.needsConfirmation,
          confirmationCode: result.confirmationCode,
        }]);
      if (speakBack && result.spokenText) speakReply(result.spokenText);
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : nextVariant(cannedVariantRef, 'error');
      const safeMessage = /too many requests/i.test(rawMessage)
        ? nextVariant(cannedVariantRef, 'busy')
        : rawMessage;
      setMessages((prev) => [...prev, {
          id: `error-${Date.now()}`,
          role: 'assistant' as const,
          content: safeMessage,
          createdAt: formatClockTime(),
          isError: true,
        }]);
    } finally {
      commandInFlightRef.current = false;
      setIsThinking(false);
    }
  }, [isThinking, runVoiceCommand, speakReply]);

  const sendMessage = useCallback(
    (text: string, attachmentName?: string) => performCommand(text, undefined, false, attachmentName),
    [performCommand],
  );

  const sendVoiceTranscript = useCallback(
    (text: string, confirmationCode?: string) => performCommand(text, confirmationCode, !confirmationCode),
    [performCommand],
  );

  const confirmVoiceAction = useCallback(
    (confirmationCode: string, speakBack = false) => performCommand('Confirm action', confirmationCode, speakBack),
    [performCommand],
  );

  const importGuestFile = useCallback(async (file: File) => {
    if (!eventId || isThinking) {
      if (!eventId) {
        setMessages((prev) => [...prev, {
          id: `error-${Date.now()}`,
          role: 'assistant',
          content: 'Create an event from chat before importing guests.',
          createdAt: formatClockTime(),
          isError: true,
        }]);
      }
      return;
    }
    setMessages((prev) => [...prev, {
      id: `user-${Date.now()}`,
      role: 'user',
      content: 'Import this guest list',
      attachmentName: file.name,
      createdAt: formatClockTime(),
    }]);
    setIsThinking(true);
    try {
      const result = await importGuests(eventId, file);
      refreshPlanner();
      setMessages((prev) => [...prev, {
        id: `assistant-${Date.now()}`,
        role: 'assistant',
        content: `${result.added.length} guest${result.added.length === 1 ? '' : 's'} imported. ${result.duplicates.length} duplicate${result.duplicates.length === 1 ? '' : 's'} skipped.`,
        createdAt: formatClockTime(),
        actions: [{ type: 'import_guests', result }],
      }]);
    } catch (error) {
      setMessages((prev) => [...prev, {
        id: `error-${Date.now()}`,
        role: 'assistant',
        content: error instanceof Error ? error.message : 'Guest import failed. Please try again.',
        createdAt: formatClockTime(),
        isError: true,
      }]);
    } finally {
      setIsThinking(false);
    }
  }, [eventId, isThinking, refreshPlanner]);

  const clearVoiceError = useCallback(() => setVoiceError(''), []);
  const clearMessages = useCallback(() => {
    setMessages([
      {
        id: `welcome-${Date.now()}`,
        role: 'assistant',
        content: 'Ready to help plan your celebration. Share the event date, guest count, location, and budget in INR when you are ready.',
        createdAt: formatClockTime(),
      },
    ]);
  }, []);

  const openVoiceAndListen = useCallback(() => {
    setActiveScreen('voice');
    setVoiceAutoStartTick((tick) => tick + 1);
  }, []);

  const value = useMemo<EventContextValue>(
    () => ({
      activeScreen,
      setActiveScreen,
      currentEvent,
      messages,
      isThinking,
      commandProgress,
      speechStatus,
      voiceError,
      sendMessage,
      sendVoiceTranscript,
      confirmVoiceAction,
      importGuestFile,
      pauseSpeaking,
      resumeSpeaking,
      stopSpeaking,
      clearVoiceError,
      clearMessages,
      voiceAutoStartTick,
      openVoiceAndListen,
      composerDraft,
      setComposerDraft,
    }),
    [
      activeScreen,
      currentEvent,
      messages,
      isThinking,
      commandProgress,
      speechStatus,
      voiceError,
      sendMessage,
      sendVoiceTranscript,
      confirmVoiceAction,
      importGuestFile,
      pauseSpeaking,
      resumeSpeaking,
      stopSpeaking,
      clearVoiceError,
      clearMessages,
      voiceAutoStartTick,
      openVoiceAndListen,
      composerDraft,
    ]
  );

  return <EventContext.Provider value={value}>{children}</EventContext.Provider>;
}

export function useEvent(): EventContextValue {
  const ctx = useContext(EventContext);
  if (!ctx) {
    throw new Error('useEvent must be used within an EventProvider');
  }
  return ctx;
}
