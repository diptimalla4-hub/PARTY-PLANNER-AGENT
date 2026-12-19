import { useEffect, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { LiquidOverlay, useLiquidHover } from './LiquidGlass';

const POPPY_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

export type TileTone = 'coral' | 'periwinkle' | 'violet' | 'peach';

const TILE_GRADIENTS: Record<
  TileTone,
  { background: string; glow: string; shadow: string }
> = {
  coral: {
    background: 'linear-gradient(148deg, #FF9ACE 0%, #F874B8 48%, #EC4E9D 100%)',
    glow: 'radial-gradient(circle at 55% 100%, rgba(255, 224, 244, 0.78), rgba(236, 78, 157, 0) 68%)',
    shadow: 'inset 0 1.5px 1px rgba(255, 255, 255, 0.72), 0 14px 28px -12px rgba(236, 78, 157, 0.45)',
  },
  periwinkle: {
    background: 'linear-gradient(148deg, #BEB0FE 0%, #9E87FA 50%, #8368F4 100%)',
    glow: 'radial-gradient(circle at 55% 100%, rgba(237, 233, 254, 0.78), rgba(131, 104, 244, 0) 68%)',
    shadow: 'inset 0 1.5px 1px rgba(255, 255, 255, 0.72), 0 14px 28px -12px rgba(131, 104, 244, 0.45)',
  },
  violet: {
    background: 'linear-gradient(148deg, #DFA9FD 0%, #C683FA 50%, #AD5DF4 100%)',
    glow: 'radial-gradient(circle at 55% 100%, rgba(245, 225, 255, 0.78), rgba(173, 93, 244, 0) 68%)',
    shadow: 'inset 0 1.5px 1px rgba(255, 255, 255, 0.72), 0 14px 28px -12px rgba(173, 93, 244, 0.45)',
  },
  peach: {
    background: 'linear-gradient(148deg, #F996D2 0%, #E76BBF 50%, #D447A6 100%)',
    glow: 'radial-gradient(circle at 55% 100%, rgba(255, 220, 245, 0.78), rgba(212, 71, 166, 0) 68%)',
    shadow: 'inset 0 1.5px 1px rgba(255, 255, 255, 0.72), 0 14px 28px -12px rgba(212, 71, 166, 0.45)',
  },
};

interface GradientTileProps {
  tone: TileTone;
  index: number;
  icon: ReactNode;
  label: string;
  targetNumber: number;
  prefix?: string;
  subtitle: string;
  progressPercent?: number;
  replayKey: string | number;
  onClick?: () => void;
}

export function GradientTile({
  tone,
  index,
  icon,
  label,
  targetNumber,
  prefix = '',
  subtitle,
  progressPercent,
  replayKey,
  onClick,
}: GradientTileProps) {
  const prefersReducedMotion = useReducedMotion();
  const [displayValue, setDisplayValue] = useState(
    prefersReducedMotion ? targetNumber : 0
  );

  useEffect(() => {
    if (prefersReducedMotion) {
      setDisplayValue(targetNumber);
      return;
    }

    setDisplayValue(0);
    let rafId = 0;
    let startTime = 0;
    const delayMs = index * 45 + 30;
    const durationMs = 650;

    const timeoutId = window.setTimeout(() => {
      const tick = (now: number) => {
        if (!startTime) startTime = now;
        const elapsed = now - startTime;
        const progress = Math.min(elapsed / durationMs, 1);
        const eased = 1 - Math.pow(1 - progress, 3);
        setDisplayValue(Math.round(targetNumber * eased));
        if (progress < 1) {
          rafId = window.requestAnimationFrame(tick);
        }
      };
      rafId = window.requestAnimationFrame(tick);
    }, delayMs);

    return () => {
      window.clearTimeout(timeoutId);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [targetNumber, index, replayKey, prefersReducedMotion]);

  const formattedNumber = `${prefix}${displayValue.toLocaleString()}`;
  const styles = TILE_GRADIENTS[tone];
  const staggerDelay = index * 0.12;
  const { ripples, liquidHandlers } = useLiquidHover();

  return (
    <motion.button
      key={`${tone}-${replayKey}`}
      type="button"
      onClick={onClick}
      {...liquidHandlers}
      aria-label={`${label}: ${prefix}${targetNumber.toLocaleString()}, ${subtitle}`}
      className="liquid-interactive group relative flex min-h-[92px] min-[1280px]:min-h-[104px] min-[1440px]:min-h-[116px] w-full flex-col justify-between overflow-hidden rounded-[20px] min-[1280px]:rounded-[22px] border border-white/70 p-3 min-[1280px]:p-3.5 text-left text-white cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
      style={{ background: styles.background, boxShadow: styles.shadow }}
      initial={
        prefersReducedMotion
          ? false
          : { y: 8, opacity: 0.88 }
      }
      animate={{ y: 0, opacity: 1 }}
      whileHover={prefersReducedMotion ? undefined : { y: -2, scale: 1.015 }}
      whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
      transition={{
        duration: 0.28,
        delay: index * 0.04,
        ease: POPPY_EASE,
      }}
    >
      {/* Liquid caustic water refraction + soft ripple rings */}
      <LiquidOverlay ripples={ripples} variant="pastel" />

      {/* Blurred radial glow rising from bottom */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-5 left-1/2 h-24 w-[125%] -translate-x-1/2 blur-[18px]"
        style={{ background: styles.glow }}
      />

      {/* Top label row — wraps neatly without ellipsis truncation */}
      <div className="relative z-10 flex items-center gap-1.5 text-[11.5px] min-[1280px]:text-[12.5px] font-medium text-white drop-shadow-[0_1px_2px_rgba(68,24,78,0.2)]">
        <span className="flex h-5 w-5 min-[1280px]:h-6 min-[1280px]:w-6 shrink-0 items-center justify-center rounded-full bg-white/25">
          {icon}
        </span>
        <span className="leading-tight">{label}</span>
      </div>

      {/* Bottom metric + subtitle + optional progress bar */}
      <div className="relative z-10 mt-2 w-full drop-shadow-[0_1px_2px_rgba(68,24,78,0.2)]">
        <div className="text-[22px] min-[1280px]:text-[26px] font-semibold leading-none tracking-[-0.02em] tabular-nums">
          {formattedNumber}
        </div>
        <div className="mt-1 text-[11px] min-[1280px]:text-[12px] font-normal text-white/95 leading-tight">
          {subtitle}
        </div>

        {typeof progressPercent === 'number' && (
          <div
            className="mt-1.5 min-[1280px]:mt-2 h-[3px] w-full overflow-hidden rounded-full bg-white/30"
            role="progressbar"
            aria-valuenow={progressPercent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${label} progress`}
          >
            <motion.div
              className="h-full rounded-full bg-white"
              initial={
                prefersReducedMotion ? { width: `${progressPercent}%` } : { width: '0%' }
              }
              animate={{ width: `${progressPercent}%` }}
              transition={{
                duration: prefersReducedMotion ? 0 : 0.75,
                delay: prefersReducedMotion ? 0 : staggerDelay * 0.4,
                ease: POPPY_EASE,
              }}
            />
          </div>
        )}
      </div>
    </motion.button>
  );
}
