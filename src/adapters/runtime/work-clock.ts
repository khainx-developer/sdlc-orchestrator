export interface WorkClock { pause(): void; resume(): void; stop(): void }

export function workClock(limitMs: number, onExpire: () => void): WorkClock {
  let remaining = limitMs;
  let startedAt: number | null = null;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  const arm = () => {
    startedAt = Date.now();
    timer = setTimeout(() => {
      timer = null;
      startedAt = null;
      remaining = 0;
      if (!stopped) { stopped = true; onExpire(); }
    }, remaining);
  };

  arm();
  return {
    pause() {
      if (stopped || timer === null || startedAt === null) return;
      clearTimeout(timer);
      timer = null;
      remaining = Math.max(0, remaining - (Date.now() - startedAt));
      startedAt = null;
    },
    resume() {
      if (stopped || timer !== null) return;
      arm();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
