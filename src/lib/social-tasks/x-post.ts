export type XPost = { postId: string; username: string | null; url: string };
const allowedHosts = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
/** Only a concrete user status URL is evidence. Queries and fragments are discarded. */
export function parseXPostUrl(raw: string): XPost | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname.toLowerCase()) || url.username || url.password || url.port) return null;
    const parts = url.pathname.split('/').filter(Boolean);
    const share = (parts.length === 3 && parts[0] === 'i' && parts[1] === 'status') || (parts.length === 4 && parts[0] === 'i' && parts[1] === 'web' && parts[2] === 'status');
    const username = share ? null : parts.length === 3 && parts[1].toLowerCase() === 'status' && /^[A-Za-z0-9_]{1,15}$/.test(parts[0]) ? parts[0] : null;
    const rawId = share ? parts[parts.length - 1] : parts[2];
    if ((!share && !username) || !/^[0-9]{1,30}$/.test(rawId ?? '')) return null;
    const postId = BigInt(rawId).toString();
    if (postId === '0') return null;
    return { username, postId, url: `https://x.com/${username ?? 'i'}/status/${postId}` };
  } catch { return null; }
}
