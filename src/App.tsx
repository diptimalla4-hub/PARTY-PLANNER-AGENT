import { useEffect, useState } from 'react';
import {
  AnimatePresence,
  MotionConfig,
  motion,
  useReducedMotion,
} from 'framer-motion';
import { BottomNav } from './components/BottomNav';
import { Chat } from './components/Chat';
import { FloatingShapesBg } from './components/FloatingShapesBg';
import { Home } from './components/Home';
import { LiquidSvgDefs } from './components/LiquidGlass';
import { Voice } from './components/Voice';
import { EventProvider, useEvent } from './context/EventContext';
import { PlannerProvider } from './context/PlannerContext';
import type { ScreenId } from './types/party';

const POPPY_EASE: [number, number, number, number] = [0.2, 0.8, 0.2, 1];

type ViewportMode = 'phone' | 'tablet' | 'desktop';

function useViewportMode(): ViewportMode {
  const getMode = (): ViewportMode => {
    if (typeof window === 'undefined') return 'phone';
    if (window.matchMedia('(min-width: 1024px)').matches) return 'desktop';
    if (window.matchMedia('(min-width: 720px)').matches) return 'tablet';
    return 'phone';
  };

  const [mode, setMode] = useState<ViewportMode>(getMode);

  useEffect(() => {
    const mqDesktop = window.matchMedia('(min-width: 1024px)');
    const mqTablet = window.matchMedia('(min-width: 720px)');
    const onChange = () => setMode(getMode());
    onChange();
    mqDesktop.addEventListener('change', onChange);
    mqTablet.addEventListener('change', onChange);
    return () => {
      mqDesktop.removeEventListener('change', onChange);
      mqTablet.removeEventListener('change', onChange);
    };
  }, []);

  return mode;
}

function PoppyWorkspace() {
  const viewportMode = useViewportMode();
  const prefersReducedMotion = useReducedMotion();
  const { activeScreen, setActiveScreen } = useEvent();

  const [activationKeys, setActivationKeys] = useState<Record<ScreenId, number>>({
    home: 1,
    chat: 1,
    voice: 1,
  });

  useEffect(() => {
    setActivationKeys((prev) => ({
      ...prev,
      [activeScreen]: prev[activeScreen] + 1,
    }));
  }, [activeScreen]);

  if (viewportMode === 'desktop') {
    return (
      <main className="relative flex min-h-dvh w-full items-center justify-center p-4 min-[1280px]:p-6 overflow-hidden">
        <div className="relative z-10 grid h-[min(820px,calc(100dvh-32px))] min-[1280px]:h-[min(860px,calc(100dvh-48px))] w-full max-w-[1400px] grid-cols-[minmax(290px,1.04fr)_minmax(320px,1.14fr)_minmax(280px,0.96fr)] gap-4 min-[1280px]:gap-5">
          <div className="glass-panel h-full overflow-hidden rounded-[26px] min-[1280px]:rounded-[28px]">
            <Home activationKey={activationKeys.home} />
          </div>

          <div className="glass-panel h-full overflow-hidden rounded-[26px] min-[1280px]:rounded-[28px]">
            <Chat activationKey={activationKeys.chat} />
          </div>

          <div className="glass-panel h-full overflow-hidden rounded-[26px] min-[1280px]:rounded-[28px]">
            <Voice activationKey={activationKeys.voice} />
          </div>
        </div>
      </main>
    );
  }

  if (viewportMode === 'tablet') {
    const showVoicePair = activeScreen === 'voice';

    return (
      <main className="relative flex h-dvh w-full flex-col items-center justify-center px-4 pt-4 pb-[92px] overflow-hidden">
        <div className="relative z-10 grid h-[min(820px,100%)] w-full max-w-[960px] grid-cols-[minmax(300px,1fr)_minmax(320px,1.08fr)] gap-4">
          <div className="glass-panel h-full overflow-hidden rounded-[28px]">
            {showVoicePair ? (
              <Chat activationKey={activationKeys.chat} />
            ) : (
              <Home activationKey={activationKeys.home} />
            )}
          </div>

          <div className="glass-panel h-full overflow-hidden rounded-[28px]">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={showVoicePair ? 'tablet-voice' : 'tablet-chat'}
                className="h-full w-full"
                initial={
                  prefersReducedMotion
                    ? false
                    : { x: 22, filter: 'blur(8px)', opacity: 0 }
                }
                animate={{ x: 0, filter: 'blur(0px)', opacity: 1 }}
                exit={
                  prefersReducedMotion
                    ? undefined
                    : { opacity: 0, transition: { duration: 0.16, ease: POPPY_EASE } }
                }
                transition={{
                  duration: prefersReducedMotion ? 0 : 0.48,
                  ease: POPPY_EASE,
                }}
              >
                {showVoicePair ? (
                  <Voice activationKey={activationKeys.voice} />
                ) : (
                  <Chat activationKey={activationKeys.chat} />
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>

        <BottomNav
          activeScreen={activeScreen}
          onSelectScreen={setActiveScreen}
        />
      </main>
    );
  }

  return (
    <main className="relative flex h-dvh w-full justify-center min-[540px]:items-center min-[540px]:p-4 overflow-hidden">
      <div className="glass-panel relative z-10 h-full w-full max-w-[520px] overflow-hidden min-[540px]:h-[min(840px,calc(100dvh-32px))] min-[540px]:rounded-[32px]">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={activeScreen}
            className="h-full w-full"
            initial={
              prefersReducedMotion
                ? false
                : { x: 28, filter: 'blur(8px)', opacity: 0 }
            }
            animate={{ x: 0, filter: 'blur(0px)', opacity: 1 }}
            exit={
              prefersReducedMotion
                ? undefined
                : { opacity: 0, transition: { duration: 0.18, ease: POPPY_EASE } }
            }
            transition={{
              duration: prefersReducedMotion ? 0 : 0.55,
              ease: POPPY_EASE,
            }}
          >
            {activeScreen === 'home' && (
              <Home activationKey={activationKeys.home} />
            )}
            {activeScreen === 'chat' && (
              <Chat activationKey={activationKeys.chat} />
            )}
            {activeScreen === 'voice' && (
              <Voice activationKey={activationKeys.voice} />
            )}
          </motion.div>
        </AnimatePresence>

        <BottomNav
          activeScreen={activeScreen}
          onSelectScreen={setActiveScreen}
        />
      </div>
    </main>
  );
}

export function App() {
  return (
    <MotionConfig reducedMotion="user">
      <PlannerProvider>
        <EventProvider>
          <LiquidSvgDefs />
          <FloatingShapesBg />
          <PoppyWorkspace />
        </EventProvider>
      </PlannerProvider>
    </MotionConfig>
  );
}

export default App;
