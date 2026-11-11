export const REQUEST_DEADLINES = { auth: 6000, read: 10000, mutation: 20000, browserRead: 15000, browserMutation: 25000 } as const;

/** Aborting HTTP cannot undo a committed transaction. Callers keep original operation IDs. */
export function deadlineSignal(milliseconds: number, original?: AbortSignal | null): AbortSignal {
  const timeout = AbortSignal.timeout(milliseconds);
  return original ? AbortSignal.any([original,timeout]) : timeout;
}
