import { useReducedMotion } from 'framer-motion';
import bgShapesImg from '../assets/bg-3d-shapes.jpg';

/**
 * Full-bleed studio off-white 3D floating shapes video canvas.
 * Loops the party shapes video behind the frosted glass panels.
 */
export function FloatingShapesBg() {
  const prefersReducedMotion = useReducedMotion();

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#F7F4FB]"
    >
      <video
        src="/bg-party.mp4"
        poster={bgShapesImg}
        autoPlay={!prefersReducedMotion}
        loop
        muted
        playsInline
        preload="auto"
        className="h-full w-full object-cover object-center select-none"
      />
    </div>
  );
}
