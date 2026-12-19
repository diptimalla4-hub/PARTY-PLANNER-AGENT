import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  ArrowLeft,
  MoreVertical,
  Pause,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import { useEvent } from '../context/EventContext';
import { BlurText } from './BlurText';
import { LiquidButton, LiquidOverlay, useLiquidHover } from './LiquidGlass';
import { Waveform } from './Waveform';

const POPPY_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];
const ZERO_LEVELS = Array.from({ length: 40 }, () => 0);

type VoiceStatus = 'idle' | 'listening' | 'paused';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorLike {
  error?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

interface SpeechWindow extends Window {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
}

function formatDuration(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatSavedTime(): string {
  return `Saved at ${new Date().toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  })}`;
}

interface VoiceProps {
  activationKey: number;
}

export function Voice({ activationKey }: VoiceProps) {
  const prefersReducedMotion = useReducedMotion();
  const voiceCardLiquid = useLiquidHover();
  const {
    setActiveScreen,
    sendVoiceTranscript,
    voiceAutoStartTick,
    messages,
    speechStatus,
    voiceError,
    clearVoiceError,
    pauseSpeaking,
    resumeSpeaking,
    stopSpeaking,
  } = useEvent();
  const latestReply = [...messages].reverse().find((msg) => msg.role === 'assistant' && msg.id !== 'welcome-1');

  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [savedLabel, setSavedLabel] = useState('Saved at 8:42 AM');
  const [elapsedSeconds, setElapsedSeconds] = useState(11);
  const [levels, setLevels] = useState<number[]>(ZERO_LEVELS);
  const [transcript, setTranscript] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [inputError, setInputError] = useState('');

  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const rafRef = useRef<number>(0);
  const transcriptRef = useRef('');
  const lastAutoStartTick = useRef(voiceAutoStartTick);

  const stopAudioPipeline = useCallback(() => {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors if already stopped
      }
      recognitionRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close();
      audioCtxRef.current = null;
    }
    analyserRef.current = null;
    setLevels(ZERO_LEVELS);
  }, []);

  const startSpeechRecognition = useCallback(() => {
    const win = window as SpeechWindow;
    const Recognition = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!Recognition) {
      setInputError('Speech recognition is not supported in this browser. You can continue in chat.');
      return false;
    }

    try {
      const recognition = new Recognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = 'en-US';

      recognition.onresult = (event) => {
        let combined = '';
        for (let i = 0; i < event.results.length; i += 1) {
          combined += event.results[i][0].transcript;
        }
        const cleaned = combined.trim();
        transcriptRef.current = cleaned;
        setTranscript(cleaned);
      };

      recognition.onerror = (event) => {
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setInputError('Microphone access was blocked. You can continue by typing in chat.');
          stopAudioPipeline();
          setStatus('idle');
        }
      };

      recognition.start();
      recognitionRef.current = recognition;
      return true;
    } catch {
      recognitionRef.current = null;
      setInputError('Voice input could not start. You can continue by typing in chat.');
      return false;
    }
  }, [stopAudioPipeline]);

  const startListening = useCallback(
    async (resetTimer = true) => {
      stopAudioPipeline();
      stopSpeaking();
      clearVoiceError();
      setInputError('');

      if (resetTimer) {
        setElapsedSeconds(0);
        transcriptRef.current = '';
        setTranscript('');
      }

      if (!startSpeechRecognition()) {
        setStatus('idle');
        return;
      }
      setStatus('listening');

      try {
        if (navigator.mediaDevices?.getUserMedia) {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          streamRef.current = stream;

          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext })
              .webkitAudioContext;
          const ctx = new AudioCtx();
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 128;
          analyser.smoothingTimeConstant = 0.78;
          source.connect(analyser);

          audioCtxRef.current = ctx;
          analyserRef.current = analyser;
          return;
        }
      } catch (error) {
        const denied = error instanceof DOMException
          && (error.name === 'NotAllowedError' || error.name === 'SecurityError');
        if (denied) {
          setInputError('Microphone access was blocked. You can continue by typing in chat.');
          stopAudioPipeline();
          setStatus('idle');
          return;
        }
      }
    },
    [clearVoiceError, startSpeechRecognition, stopAudioPipeline, stopSpeaking]
  );

  // Sample audio levels at ~60fps while listening
  useEffect(() => {
    if (status !== 'listening') {
      setLevels(ZERO_LEVELS);
      return;
    }

    let active = true;
    const freqData = new Uint8Array(64);

    const tick = () => {
      if (!active) return;

      if (analyserRef.current) {
        analyserRef.current.getByteFrequencyData(freqData);
        const next = Array.from({ length: 40 }, (_, i) => {
          const bin = freqData[i % 32] ?? 0;
          return Math.min(1, bin / 180);
        });
        setLevels(next);
      } else {
        setLevels(ZERO_LEVELS);
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);

    return () => {
      active = false;
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [status]);

  // Increment recording timer every second while listening
  useEffect(() => {
    if (status !== 'listening') return;
    const id = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [status]);

  // Auto-start listening when triggered from Chat mic button
  useEffect(() => {
    if (voiceAutoStartTick !== lastAutoStartTick.current) {
      lastAutoStartTick.current = voiceAutoStartTick;
      void startListening(true);
    }
  }, [voiceAutoStartTick, startListening]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopAudioPipeline();
    };
  }, [stopAudioPipeline]);

  const handleTogglePause = () => {
    if (status === 'idle' && speechStatus === 'speaking') {
      pauseSpeaking();
      return;
    }
    if (status === 'idle' && speechStatus === 'paused') {
      resumeSpeaking();
      return;
    }
    if (status === 'idle') {
      void startListening(true);
      return;
    }

    if (status === 'listening') {
      stopAudioPipeline();
      setStatus('paused');
      return;
    }

    // Resume from paused
    void startListening(false);
  };

  const handleStop = () => {
    if (status === 'idle' && speechStatus !== 'idle') {
      stopSpeaking();
      return;
    }
    const wasActive = status === 'listening' || status === 'paused';
    const captured = transcriptRef.current.trim();
    stopAudioPipeline();
    setStatus('idle');
    setSavedLabel(formatSavedTime());

    if (wasActive) {
      if (!captured) {
        setInputError('No transcript was captured. Please try again or type in chat.');
        return;
      }
      setActiveScreen('chat');
      void sendVoiceTranscript(captured);
    }
  };

  const statusText =
    status === 'listening'
      ? 'Listening'
      : status === 'paused'
        ? 'Paused'
        : speechStatus === 'speaking'
          ? 'Poppy is speaking'
          : speechStatus === 'paused'
            ? 'Reply paused'
            : savedLabel;

  return (
    <section
      aria-label="Voice assistant"
      className="safe-top flex h-full flex-col justify-between overflow-y-auto px-4 min-[1280px]:px-5 pb-[92px] min-[720px]:pb-4 min-[720px]:pt-3.5 min-[1280px]:pt-5 poppy-scroll"
    >
      {/* Header */}
      <header className="relative flex shrink-0 items-center justify-between">
        <LiquidButton
          type="button"
          onClick={() => {
            stopAudioPipeline();
            setStatus('idle');
            setActiveScreen('home');
          }}
          aria-label="Back to home"
          whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
          transition={{ duration: 0.15, ease: POPPY_EASE }}
          className="glass-pill flex h-9 w-9 min-[1280px]:h-10 min-[1280px]:w-10 items-center justify-center rounded-full text-[var(--ink)] hover:bg-white/90 min-[720px]:opacity-75 cursor-pointer"
        >
          <ArrowLeft className="h-4 w-4" />
        </LiquidButton>

        <h2 className="text-[15.5px] min-[1280px]:text-[16px] font-medium tracking-[-0.01em] text-[var(--ink)]">
          Voice
        </h2>

        <LiquidButton
          type="button"
          onClick={() => setMoreOpen((prev) => !prev)}
          aria-label="Voice options"
          aria-expanded={moreOpen}
          whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
          transition={{ duration: 0.15, ease: POPPY_EASE }}
          className="glass-pill flex h-9 w-9 min-[1280px]:h-10 min-[1280px]:w-10 items-center justify-center rounded-full text-[var(--ink)] hover:bg-white/90 cursor-pointer"
        >
          <MoreVertical className="h-4 w-4" />
        </LiquidButton>

        <AnimatePresence>
          {moreOpen && (
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0, y: -6, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={prefersReducedMotion ? undefined : { opacity: 0, y: -6, scale: 0.97 }}
              transition={{ duration: 0.2, ease: POPPY_EASE }}
              role="menu"
              aria-label="Voice options"
              className="glass-card absolute right-0 top-12 z-30 w-48 rounded-[20px] p-1.5 shadow-[var(--shadow-panel)]"
              style={{ backgroundColor: 'var(--card-popover)' }}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  stopAudioPipeline();
                  setStatus('idle');
                  setElapsedSeconds(11);
                  setSavedLabel('Saved at 8:42 AM');
                  setTranscript('');
                  transcriptRef.current = '';
                  setMoreOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-2xl px-3 py-2 text-left text-[13px] font-medium text-[var(--ink)] transition-colors hover:bg-[#FBCFE8]/35 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5 text-[var(--muted)]" />
                Reset voice note
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      {/* Large Voice frosted pastel gradient card */}
      <motion.div
        key={`voice-card-${activationKey}`}
        {...voiceCardLiquid.liquidHandlers}
        initial={
          prefersReducedMotion
            ? false
            : { y: 6, opacity: 0.88 }
        }
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.3, ease: POPPY_EASE }}
        className="voice-gradient-card liquid-interactive relative mt-3 min-[1280px]:mt-4 flex min-h-[240px] min-[1280px]:min-h-[310px] flex-1 flex-col justify-between overflow-hidden rounded-[28px] min-[1280px]:rounded-[34px] p-4 min-[1280px]:p-6 text-[#1F182B]"
      >
        <LiquidOverlay ripples={voiceCardLiquid.ripples} variant="pastel" />

        <div className="relative z-10">
          <p className="text-[13.5px] min-[1280px]:text-[14px] font-medium text-[#1F182B]/70">Poppy</p>

          <BlurText
            text="Hey, what are we celebrating today?"
            as="h1"
            replayKey={activationKey}
            className="headline-type mt-2 min-[1280px]:mt-3 text-[#1F182B]"
          />

          <p
            aria-live="polite"
            className="mt-2 min-[1280px]:mt-2.5 text-[12.5px] min-[1280px]:text-[13px] font-medium text-[#1F182B]/70"
          >
            {statusText}
          </p>

          {transcript && (
            <p className="mt-2 line-clamp-2 rounded-xl bg-white/45 px-2.5 py-1 text-[13px] text-[#1F182B]">
              &ldquo;{transcript}&rdquo;
            </p>
          )}
          {latestReply && (status === 'idle' || transcript) && (
            <div className="mt-2 rounded-xl bg-white/55 px-2.5 py-2 text-[12px] text-[#1F182B]" aria-live="polite">
              <p className="line-clamp-3">{latestReply.content}</p>
              {latestReply.needsConfirmation && latestReply.confirmationCode && (
                <p className="mt-1 font-medium">Code: <code>{latestReply.confirmationCode}</code></p>
              )}
            </div>
          )}
          {(inputError || voiceError) && (
            <div className="mt-2 rounded-xl bg-white/45 px-2.5 py-2 text-[12px] text-[#1F182B]" role="alert">
              <p>{inputError || voiceError}</p>
              <button
                type="button"
                className="glass-pill mt-2 rounded-full px-3 py-1 font-medium"
                onClick={() => setActiveScreen('chat')}
              >
                Type in chat
              </button>
            </div>
          )}
        </div>

        {/* Dotted waveform + frosted glass timer pill */}
        <div className="relative z-10 mt-3 flex flex-col items-center gap-3 min-[1280px]:gap-4">
          <Waveform
            variant="dotted"
            levels={levels}
            active={status === 'listening'}
          />

          <LiquidButton
            type="button"
            onClick={handleTogglePause}
            aria-label={
              status === 'idle' && speechStatus === 'speaking'
                ? 'Pause spoken reply'
                : status === 'idle' && speechStatus === 'paused'
                  ? 'Resume spoken reply'
                  : status === 'listening' ? 'Pause listening' : 'Start listening'
            }
            whileHover={prefersReducedMotion ? undefined : { scale: 1.03 }}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
            transition={{ duration: 0.15, ease: POPPY_EASE }}
            className="glass-pill flex items-center gap-2 rounded-full px-5 py-2 min-[1280px]:py-2.5 text-[14px] font-medium text-[#1F182B] hover:bg-white/85 cursor-pointer"
          >
            {status === 'listening' || (status === 'idle' && speechStatus === 'speaking') ? (
              <Pause className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )}
            <span className={status === 'idle' && speechStatus !== 'idle' ? '' : 'tabular-nums'}>
              {status === 'idle' && speechStatus !== 'idle'
                ? speechStatus === 'paused' ? 'Resume reply' : 'Pause reply'
                : formatDuration(elapsedSeconds)}
            </span>
          </LiquidButton>
        </div>
      </motion.div>

      {/* Large thin-line waveform + Stop / Pause controls */}
      <div className="mt-3 min-[1280px]:mt-4 shrink-0">
        <Waveform
          variant="line"
          levels={levels}
          active={status === 'listening'}
        />

        <div className="mt-3 min-[1280px]:mt-4 flex items-center justify-center gap-3">
          <LiquidButton
            type="button"
            onClick={handleStop}
            aria-label={status === 'idle' && speechStatus !== 'idle' ? 'Stop spoken reply' : 'Stop and send to chat'}
            whileHover={prefersReducedMotion ? undefined : { y: -1.5 }}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
            transition={{ duration: 0.15, ease: POPPY_EASE }}
            className="glass-pill flex items-center gap-2 rounded-full px-5 min-[1280px]:px-6 py-2 min-[1280px]:py-2.5 text-[13.5px] min-[1280px]:text-[14px] font-medium text-[var(--ink)] hover:bg-white/90 cursor-pointer"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
            <span>{status === 'idle' && speechStatus !== 'idle' ? 'Stop reply' : 'Stop'}</span>
          </LiquidButton>

          <LiquidButton
            type="button"
            onClick={handleTogglePause}
            aria-label={
              status === 'idle' && speechStatus !== 'idle'
                ? speechStatus === 'paused' ? 'Resume spoken reply' : 'Pause spoken reply'
                : status === 'paused' ? 'Resume listening' : 'Pause listening'
            }
            whileHover={prefersReducedMotion ? undefined : { y: -1.5 }}
            whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
            transition={{ duration: 0.15, ease: POPPY_EASE }}
            className="glass-pill flex items-center gap-2 rounded-full px-5 min-[1280px]:px-6 py-2 min-[1280px]:py-2.5 text-[13.5px] min-[1280px]:text-[14px] font-medium text-[var(--ink)] hover:bg-white/90 cursor-pointer"
          >
            {status === 'idle' && speechStatus !== 'idle'
              ? speechStatus === 'paused' ? (
                <>
                  <Play className="h-3.5 w-3.5 fill-current" />
                  <span>Resume reply</span>
                </>
              ) : (
                <>
                  <Pause className="h-3.5 w-3.5 fill-current" />
                  <span>Pause reply</span>
                </>
              )
              : status === 'paused' ? (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Resume</span>
              </>
            ) : (
              <>
                <Pause className="h-3.5 w-3.5 fill-current" />
                <span>Pause</span>
              </>
            )}
          </LiquidButton>
        </div>
      </div>
    </section>
  );
}
