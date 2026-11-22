import type { PromptAccount, PromptCard } from './catalog';

export class PromptAccountDataError extends Error {
  constructor() { super('Prompt account data is invalid.'); }
}

export function promptAccessLabel(account: PromptAccount | undefined, authReady: boolean, signedIn: boolean, unavailable: boolean, failed: boolean) {
  if (unavailable) return 'Library temporarily unavailable';
  if (account) return account.paid
    ? 'Paid membership · Full prompt access'
    : `Free plan · ${account.unlocked.length}/${account.limit} used · Resets at 00:00 UTC`;
  if (!authReady) return 'Checking prompt access…';
  if (!signedIn) return 'Sign in to view your prompt access';
  return failed ? 'Prompt access details temporarily unavailable' : 'Checking prompt access…';
}

export function normalizePromptAccount(value: unknown): PromptAccount {
  const data = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
  if (!data || typeof data.paid !== 'boolean' || typeof data.limit !== 'number'
    || !Number.isSafeInteger(data.limit) || typeof data.day !== 'string') {
    throw new PromptAccountDataError();
  }
  return {
    paid: data.paid,
    paidUntil: typeof data.paidUntil === 'string' ? data.paidUntil : null,
    limit: data.limit,
    day: data.day,
    unlocked: Array.isArray(data.unlocked) ? data.unlocked.filter((id): id is string => typeof id === 'string') : [],
    favorites: Array.isArray(data.favorites) ? data.favorites.filter((item): item is PromptCard => Boolean(
      item && typeof item === 'object' && typeof (item as PromptCard).id === 'string'
      && typeof (item as PromptCard).slug === 'string' && typeof (item as PromptCard).title === 'string'
      && typeof (item as PromptCard).description === 'string' && typeof (item as PromptCard).category === 'string'
      && typeof (item as PromptCard).publishedAt === 'string' && typeof (item as PromptCard).updatedAt === 'string'
      && typeof (item as PromptCard).featured === 'boolean' && typeof (item as PromptCard).indexable === 'boolean'
    )) : [],
  };
}
