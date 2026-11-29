type Attribution = {
  userId: string;
  code: string;
  terminal: boolean;
  requests: Map<string, Promise<void>>;
};

export function createReferralAttribution() {
  let active: Attribution | undefined;

  return {
    reset() { active = undefined; },
    submit(userId: string, token: string, code: string): Promise<void> {
      if (!active || active.userId !== userId || active.code !== code) {
        active = { userId, code, terminal: false, requests: new Map() };
      }
      const entry = active;
      if (entry.terminal) return Promise.resolve();
      const pending = entry.requests.get(token);
      if (pending) return pending;
      const request = fetch('/api/referrals/attribute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ referralCode: code }),
      }).then(async response => {
        if (!response.ok) return;
        const result = await response.json();
        entry.terminal = result?.attributed === true ||
          result?.reason === 'ALREADY_ATTRIBUTED' || result?.reason === 'ATTRIBUTION_LOCKED' ||
          entry.terminal;
      }).catch(() => {
        // A later navigation can retry a transient failure.
      }).finally(() => { entry.requests.delete(token); });
      entry.requests.set(token, request);
      return request;
    },
  };
}
