/** Presence telemetry only; never used as authorization, fraud or wallet evidence. */
export async function coordinateHeartbeat(userId: string, send: () => Promise<void>) {
  const run = async () => {
    try {
      const key = `aiearn-presence-sent:${userId}`;
      const age = Date.now() - Number(localStorage.getItem(key));
      if (age >= 0 && age < 40_000) return;
      localStorage.setItem(key, String(Date.now()));
    } catch { /* Storage unavailable: retain each tab's existing frequency guard. */ }
    await send();
  };
  if (navigator.locks?.request) {
    try {
      await navigator.locks.request(`aiearn-presence:${userId}`, { ifAvailable: true }, async (lock) => {
        if (lock) await run();
      });
    } catch { await run(); }
  } else await run();
}
