export function pollScheduledJobs(intervalMs: number, runDue: () => Promise<void>, onError: () => void) {
  let running: Promise<void> | undefined;
  const tick = () => {
    running ??= runDue().catch(onError).finally(() => { running = undefined; });
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  tick();
  return async () => {
    clearInterval(timer);
    await running;
  };
}
