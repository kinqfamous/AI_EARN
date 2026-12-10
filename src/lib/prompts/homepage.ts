import type { PromptCard } from './catalog';

const DAY_MS = 24 * 60 * 60 * 1000;

export function currentHomepagePicks(picks: PromptCard[], now = Date.now(), limit = 3) {
  return picks.filter(prompt => {
    const publishedAt = Date.parse(prompt.publishedAt);
    const age = now - publishedAt;
    return Number.isFinite(publishedAt) && age >= 0 && age < DAY_MS;
  }).slice(0, limit);
}
