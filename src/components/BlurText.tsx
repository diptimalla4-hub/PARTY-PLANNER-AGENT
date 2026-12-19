import { Fragment } from 'react';
import { motion, useReducedMotion } from 'framer-motion';

const POPPY_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

interface BlurTextProps {
  text: string;
  as?: 'h1' | 'h2' | 'h3' | 'p' | 'span' | 'div';
  className?: string;
  delay?: number;
  stagger?: number;
  replayKey?: string | number;
}

export function BlurText({
  text,
  as = 'p',
  className = '',
  delay = 0,
  stagger = 0.075,
  replayKey = 'default',
}: BlurTextProps) {
  const prefersReducedMotion = useReducedMotion();
  const words = text.trim().split(/\s+/);
  const Tag = as;

  if (prefersReducedMotion) {
    return <Tag className={className}>{text}</Tag>;
  }

  return (
    <Tag className={className} aria-label={text}>
      {words.map((word, index) => (
        <Fragment key={`${replayKey}-${index}-${word}`}>
          <motion.span
            aria-hidden="true"
            className="inline-block will-change-[transform,opacity]"
            initial={{ opacity: 0.72, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{
              duration: 0.28,
              delay: delay * 0.4 + index * Math.min(0.03, stagger),
              ease: POPPY_EASE,
            }}
          >
            {word}
          </motion.span>
          {index < words.length - 1 ? ' ' : null}
        </Fragment>
      ))}
    </Tag>
  );
}
