import { motion, useReducedMotion } from 'framer-motion';

interface OrbProps {
  thinking?: boolean;
  size?: 'md' | 'sm';
}

export function Orb({ thinking = false, size = 'md' }: OrbProps) {
  const prefersReducedMotion = useReducedMotion();
  const dimensions = size === 'sm' ? 'h-8 w-8' : 'h-[68px] w-[68px] min-[1280px]:h-[76px] min-[1280px]:w-[76px]';

  return (
    <div className={`relative flex items-center justify-center ${dimensions}`} aria-hidden="true">
      {/* Ambient pastel pink & lavender glow underneath */}
      <div
        className="pointer-events-none absolute inset-0 rounded-full blur-[18px]"
        style={{
          background:
            'radial-gradient(circle, rgba(244, 114, 182, 0.45) 0%, rgba(196, 181, 253, 0.25) 55%, transparent 75%)',
          transform: 'scale(1.25) translateY(6px)',
        }}
      />

      {/* Expanding pulse ring while Poppy is thinking */}
      {thinking && !prefersReducedMotion && (
        <>
          <motion.span
            className="pointer-events-none absolute inset-0 rounded-full border border-[#F472B6]/55"
            initial={{ scale: 0.95, opacity: 0.6 }}
            animate={{ scale: 1.65, opacity: 0 }}
            transition={{
              duration: 1.4,
              repeat: Infinity,
              ease: [0.2, 0.8, 0.2, 1],
            }}
          />
          <motion.span
            className="pointer-events-none absolute inset-0 rounded-full bg-[#C4B5FD]/30"
            initial={{ scale: 0.95, opacity: 0.45 }}
            animate={{ scale: 1.45, opacity: 0 }}
            transition={{
              duration: 1.4,
              delay: 0.45,
              repeat: Infinity,
              ease: [0.2, 0.8, 0.2, 1],
            }}
          />
        </>
      )}

      {/* Floating glossy 3D orb */}
      <motion.div
        className="relative h-full w-full overflow-hidden rounded-full shadow-[0_14px_30px_-8px_rgba(232,121,198,0.52),inset_0_-4px_12px_rgba(192,132,252,0.4)]"
        style={{
          background:
            'radial-gradient(circle at 30% 26%, #FFFFFF 0%, #FCE7F3 18%, #F9A8D4 46%, #F472B6 76%, #C084FC 100%)',
        }}
        animate={
          prefersReducedMotion
            ? undefined
            : {
                y: [-5, 5, -5],
              }
        }
        transition={
          prefersReducedMotion
            ? undefined
            : {
                duration: 6,
                repeat: Infinity,
                ease: 'easeInOut',
              }
        }
      >
        {/* Organic glossy ribbon swirl */}
        <div
          className="absolute -left-2 -top-2 h-[82%] w-[82%] rounded-full opacity-80 blur-[2px]"
          style={{
            background:
              'radial-gradient(circle at 32% 32%, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.35) 38%, transparent 66%)',
          }}
        />
        <div
          className="absolute bottom-[-18%] right-[-14%] h-[78%] w-[78%] rounded-full opacity-70 blur-[3px]"
          style={{
            background:
              'radial-gradient(circle at 50% 50%, rgba(255, 255, 255, 0.72) 0%, rgba(221, 214, 254, 0.35) 48%, transparent 72%)',
          }}
        />
        {/* Crisp top specular highlight */}
        <div
          className="absolute left-[18%] top-[14%] h-[22%] w-[36%] -rotate-24 rounded-full bg-white/85 blur-[1.5px]"
        />
      </motion.div>
    </div>
  );
}
