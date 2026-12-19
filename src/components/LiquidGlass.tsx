import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { motion, useReducedMotion, type HTMLMotionProps } from 'framer-motion';

interface RippleWave {
  id: number;
  x: number;
  y: number;
}

/**
 * Global hidden SVG filter providing gentle fractal water wave displacement
 * for glass refraction overlays (never applied to crisp foreground text).
 */
export function LiquidSvgDefs() {
  const prefersReducedMotion = useReducedMotion();

  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none fixed h-0 w-0 overflow-hidden opacity-0"
      focusable="false"
    >
      <defs>
        <filter
          id="poppy-liquid-caustic"
          x="-15%"
          y="-15%"
          width="130%"
          height="130%"
          colorInterpolationFilters="sRGB"
        >
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.016 0.024"
            numOctaves={2}
            seed={9}
            result="waterNoise"
          >
            {!prefersReducedMotion && (
              <animate
                attributeName="baseFrequency"
                dur="11s"
                values="0.014 0.022;0.022 0.032;0.014 0.022"
                repeatCount="indefinite"
              />
            )}
          </feTurbulence>
          <feDisplacementMap
            in="SourceGraphic"
            in2="waterNoise"
            scale={14}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
    </svg>
  );
}

/**
 * Pointer-tracked water caustic & soft ripple wave controller for any
 * interactive frosted glass card, gradient tile, or pill button.
 */
export function useLiquidHover() {
  const prefersReducedMotion = useReducedMotion();
  const [ripples, setRipples] = useState<RippleWave[]>([]);
  const nextIdRef = useRef(1);
  const lastHoverRippleAt = useRef(0);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current = [];
    };
  }, []);

  const spawnRipple = useCallback(
    (el: HTMLElement, clientX: number, clientY: number) => {
      if (prefersReducedMotion) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = clientX - rect.left;
      const y = clientY - rect.top;
      const id = nextIdRef.current++;

      setRipples((prev) => [...prev.slice(-2), { id, x, y }]);
      const timer = window.setTimeout(() => {
        setRipples((prev) => prev.filter((item) => item.id !== id));
      }, 900);
      timersRef.current.push(timer);
    },
    [prefersReducedMotion],
  );

  const updatePointerVars = useCallback((el: HTMLElement, clientX: number, clientY: number) => {
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const xPct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    const yPct = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100));
    el.style.setProperty('--lx', `${xPct.toFixed(1)}%`);
    el.style.setProperty('--ly', `${yPct.toFixed(1)}%`);
  }, []);

  const onPointerEnter = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const el = e.currentTarget;
      updatePointerVars(el, e.clientX, e.clientY);
      const now = performance.now();
      if (now - lastHoverRippleAt.current > 360) {
        lastHoverRippleAt.current = now;
        spawnRipple(el, e.clientX, e.clientY);
      }
    },
    [spawnRipple, updatePointerVars],
  );

  const onPointerMove = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      updatePointerVars(e.currentTarget, e.clientX, e.clientY);
    },
    [updatePointerVars],
  );

  const onPointerDown = useCallback(
    (e: PointerEvent<HTMLElement>) => {
      const el = e.currentTarget;
      updatePointerVars(el, e.clientX, e.clientY);
      spawnRipple(el, e.clientX, e.clientY);
    },
    [spawnRipple, updatePointerVars],
  );

  return {
    ripples,
    liquidHandlers: {
      onPointerEnter,
      onPointerMove,
      onPointerDown,
    },
  };
}

/**
 * Renders the refracted water-caustic overlay and expanding soft ripple rings
 * inside any `relative overflow-hidden` card or button with `.liquid-interactive`.
 */
export function LiquidOverlay({
  ripples,
  variant = 'light',
}: {
  ripples: RippleWave[];
  variant?: 'light' | 'pastel' | 'dark';
}) {
  const prefersReducedMotion = useReducedMotion();

  const causticClass =
    variant === 'dark'
      ? 'liquid-caustic liquid-caustic-dark'
      : variant === 'pastel'
        ? 'liquid-caustic liquid-caustic-pastel'
        : 'liquid-caustic';

  const ringBorder =
    variant === 'dark'
      ? 'border-white/40 bg-white/10'
      : variant === 'pastel'
        ? 'border-white/70 bg-white/20'
        : 'border-[#F48AD0]/45 bg-white/30';

  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
    >
      {/* Fluid refracted caustic sheen driven by CSS --lx/--ly + SVG turbulence filter */}
      <span className={causticClass} />

      {/* Expanding water-ripple rings on hover entry / pointer tap */}
      {!prefersReducedMotion &&
        ripples.map((wave) => (
          <span
            key={wave.id}
            className={`liquid-ripple-ring ${ringBorder}`}
            style={{
              left: `${wave.x}px`,
              top: `${wave.y}px`,
            }}
          />
        ))}
    </span>
  );
}

interface LiquidButtonProps extends Omit<HTMLMotionProps<'button'>, 'children'> {
  children: ReactNode;
  variant?: 'light' | 'pastel' | 'dark';
}

/**
 * Reusable interactive motion button with pointer-tracked water refraction
 * and ripple wave on hover or press.
 */
export function LiquidButton({
  children,
  className = '',
  variant = 'light',
  onPointerEnter,
  onPointerMove,
  onPointerDown,
  ...rest
}: LiquidButtonProps) {
  const { ripples, liquidHandlers } = useLiquidHover();

  return (
    <motion.button
      {...rest}
      onPointerEnter={(e) => {
        liquidHandlers.onPointerEnter(e);
        onPointerEnter?.(e);
      }}
      onPointerMove={(e) => {
        liquidHandlers.onPointerMove(e);
        onPointerMove?.(e);
      }}
      onPointerDown={(e) => {
        liquidHandlers.onPointerDown(e);
        onPointerDown?.(e);
      }}
      className={`liquid-interactive overflow-hidden ${className}`}
    >
      <LiquidOverlay ripples={ripples} variant={variant} />
      <span className="relative z-10 inline-flex items-center justify-center gap-2">
        {children}
      </span>
    </motion.button>
  );
}

