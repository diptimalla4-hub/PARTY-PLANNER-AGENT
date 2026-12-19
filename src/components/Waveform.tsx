import { useReducedMotion } from 'framer-motion';

interface WaveformProps {
  variant: 'dotted' | 'line';
  levels: number[];
  active: boolean;
  className?: string;
}

const ENVELOPE_26 = [
  0.14, 0.2, 0.28, 0.42, 0.56, 0.44, 0.68, 0.85, 0.96, 0.78, 0.62, 0.88, 1,
  0.92, 0.72, 0.84, 0.95, 0.74, 0.55, 0.65, 0.48, 0.36, 0.26, 0.2, 0.16, 0.12,
];

const ENVELOPE_40 = [
  0.08, 0.1, 0.14, 0.18, 0.24, 0.36, 0.28, 0.46, 0.62, 0.4, 0.58, 0.82, 0.94,
  0.72, 0.52, 0.86, 1, 0.88, 0.66, 0.78, 0.92, 0.74, 0.56, 0.84, 0.95, 0.7,
  0.54, 0.68, 0.8, 0.52, 0.44, 0.58, 0.38, 0.3, 0.22, 0.18, 0.14, 0.12, 0.09,
  0.08,
];

export function Waveform({
  variant,
  levels,
  active,
  className = '',
}: WaveformProps) {
  const prefersReducedMotion = useReducedMotion();

  if (variant === 'dotted') {
    const maxDots = 7;
    return (
      <div
        className={`flex h-11 items-center justify-center gap-[5px] ${className}`}
        aria-hidden="true"
      >
        {ENVELOPE_26.map((base, idx) => {
          const level = levels[idx % levels.length] ?? 0;
          const intensity = active
            ? prefersReducedMotion
              ? base * 0.65
              : Math.min(1, base * (0.28 + level * 1.15))
            : base * 0.22;
          const visibleDots = Math.max(1, Math.round(intensity * maxDots));

          return (
            <div
              key={idx}
              className="flex flex-col items-center justify-center gap-[3px]"
            >
              {Array.from({ length: maxDots }).map((_, dotIdx) => {
                const center = (maxDots - 1) / 2;
                const dist = Math.abs(dotIdx - center);
                const threshold = (visibleDots - 1) / 2;
                const lit = dist <= threshold;

                return (
                  <span
                    key={dotIdx}
                    className="h-[2.5px] w-[2.5px] rounded-full transition-opacity duration-150"
                    style={{
                      backgroundColor: 'rgba(31, 24, 43, 0.68)',
                      opacity: lit ? 0.85 : 0.16,
                    }}
                  />
                );
              })}
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div
      className={`flex h-16 w-full items-center justify-center gap-[3.5px] ${className}`}
      aria-hidden="true"
    >
      {ENVELOPE_40.map((base, idx) => {
        const level = levels[idx % levels.length] ?? 0;
        const heightPct = active
          ? prefersReducedMotion
            ? Math.max(10, base * 65)
            : Math.max(8, Math.min(100, base * (20 + level * 110)))
          : 6;

        return (
          <span
            key={idx}
            className="w-[1.8px] rounded-full transition-[height,opacity] duration-150 ease-out"
            style={{
              height: `${heightPct}%`,
              backgroundColor: 'var(--ink)',
              opacity: active ? 0.78 : 0.26,
            }}
          />
        );
      })}
    </div>
  );
}
