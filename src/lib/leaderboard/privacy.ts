/** Mirrors public.mask_public_username in migration 004 for deterministic privacy rules. */
export function maskPublicUsername(username: string): string {
  const length = [...username].length;
  if (length <= 2) return '*'.repeat(length);
  if (length <= 5) return `${[...username][0]}***`;
  return `${[...username].slice(0, 2).join('')}***${[...username].slice(-2).join('')}`;
}
