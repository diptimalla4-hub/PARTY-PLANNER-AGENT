import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { AudioLines, Home as HomeIcon, MessageCircle, Sparkles } from 'lucide-react';
import type { ScreenId } from '../types/party';
import { LiquidButton } from './LiquidGlass';

const POPPY_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

interface BottomNavProps {
  activeScreen: ScreenId;
  onSelectScreen: (screen: ScreenId) => void;
}

const NAV_ITEMS: Array<{ id: ScreenId; label: string; icon: typeof HomeIcon }> = [
  { id: 'home', label: 'Home', icon: HomeIcon },
  { id: 'chat', label: 'Chat', icon: MessageCircle },
  { id: 'voice', label: 'Voice', icon: AudioLines },
];

export function BottomNav({ activeScreen, onSelectScreen }: BottomNavProps) {
  const prefersReducedMotion = useReducedMotion();

  return (
    <nav
      aria-label="Primary navigation"
      className="safe-bottom-nav fixed left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 min-[1024px]:hidden"
    >
      <div className="glass-card flex items-center gap-1 rounded-full p-1.5 shadow-[var(--shadow-nav)]">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeScreen === item.id;

          return (
            <motion.button
              key={item.id}
              type="button"
              onClick={() => onSelectScreen(item.id)}
              aria-label={item.label}
              aria-current={isActive ? 'page' : undefined}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
              transition={{ duration: 0.18, ease: POPPY_EASE }}
              className="relative flex h-10 items-center justify-center rounded-full px-3.5 text-[13px] font-medium"
            >
              {isActive && (
                <motion.span
                  layoutId="bottom-nav-active"
                  transition={{
                    duration: prefersReducedMotion ? 0 : 0.35,
                    ease: POPPY_EASE,
                  }}
                  className="absolute inset-0 rounded-full bg-[var(--ink)]"
                />
              )}
              <span
                className={`relative z-10 flex items-center gap-1.5 transition-colors duration-200 ${
                  isActive ? 'text-[var(--ink-inverse)]' : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <AnimatePresence initial={false} mode="popLayout">
                  {isActive && (
                    <motion.span
                      key={item.id}
                      initial={
                        prefersReducedMotion
                          ? false
                          : { width: 0, opacity: 0 }
                      }
                      animate={{ width: 'auto', opacity: 1 }}
                      exit={
                        prefersReducedMotion
                          ? undefined
                          : { width: 0, opacity: 0 }
                      }
                      transition={{
                        duration: prefersReducedMotion ? 0 : 0.28,
                        ease: POPPY_EASE,
                      }}
                      className="overflow-hidden whitespace-nowrap"
                    >
                      {item.label}
                    </motion.span>
                  )}
                </AnimatePresence>
              </span>
            </motion.button>
          );
        })}
      </div>

      {/* Separate glossy pastel circular sparkle button opening Chat */}
      <LiquidButton
        type="button"
        variant="pastel"
        onClick={() => onSelectScreen('chat')}
        aria-label="Open Poppy chat"
        whileHover={prefersReducedMotion ? undefined : { rotate: 90, scale: 1.05 }}
        whileTap={prefersReducedMotion ? undefined : { scale: 0.94 }}
        transition={{ duration: 0.3, ease: POPPY_EASE }}
        className="flex h-[52px] w-[52px] items-center justify-center rounded-full border border-white/75 text-white cursor-pointer"
        style={{
          background: 'linear-gradient(145deg, #F472B6 0%, #C084FC 100%)',
          boxShadow:
            'inset 0 1.5px 1px rgba(255,255,255,0.75), 0 16px 34px -8px rgba(217, 108, 198, 0.55)',
        }}
      >
        <Sparkles className="h-5 w-5" />
      </LiquidButton>
    </nav>
  );
}
