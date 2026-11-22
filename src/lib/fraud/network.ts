import { Buffer } from 'node:buffer';
import { createHmac, timingSafeEqual } from 'node:crypto';

export const networkEvidenceHeader = 'x-aiearn-network-evidence';
export const networkEvidencePath = '/api/activity/heartbeat';

function parseAddress(value: string) {
  if (/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)) {
    const octets = value.split('.').map(Number);
    return octets.every(octet => octet <= 255) ? { bits: 32, address: value, number: BigInt(octets.reduce((n, octet) => n * 256 + octet, 0)) } : null;
  }
  if (!value.includes(':') || !/^[a-f0-9:.]+$/i.test(value)) return null;
  try {
    const canonical = new URL(`http://[${value}]/`).hostname.slice(1, -1);
    const [left, right] = canonical.split('::');
    const start = left ? left.split(':') : [], end = right ? right.split(':') : [];
    const words = [...start, ...Array(8 - start.length - end.length).fill('0'), ...end];
    const number = BigInt(`0x${words.map(word => word.padStart(4, '0')).join('')}`);
    if (number >> 32n === 0xffffn) {
      const octets = [24n, 16n, 8n, 0n].map(shift => Number((number >> shift) & 255n));
      return { bits: 32, address: octets.join('.'), number: number & 0xffffffffn };
    }
    return { bits: 128, address: canonical, number };
  } catch { return null; }
}

const specialUse = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15',
  '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3',
  '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20',
].map(parseRange);

function parseRange(value: string) {
  const [host, prefix, extra] = value.split('/');
  const parsed = parseAddress(host);
  if (!parsed || extra !== undefined) return null;
  if (prefix === undefined) return { ...parsed, prefix: parsed.bits };
  if (!/^\d{1,3}$/.test(prefix)) return null;
  // Express mapped IPv4 infrastructure ranges as IPv4 CIDRs.
  if (host.includes(':') && parsed.bits === 32) return null;
  const length = Number(prefix);
  return length <= parsed.bits ? { ...parsed, prefix: length } : null;
}

export function publicNetworkAddress(value: string, infrastructure = '') {
  const ip = parseAddress(value);
  if (!ip || (ip.bits === 128 && ip.number >> 125n !== 1n)) return null;
  const exclusions = infrastructure.trim() ? infrastructure.split(',').map(entry => parseRange(entry.trim())) : [];
  if (exclusions.includes(null)) return null;
  const excluded = [...specialUse, ...exclusions].some(range => {
    if (!range || range.bits !== ip.bits) return false;
    const shift = BigInt(ip.bits - range.prefix);
    return (range.number >> shift) === (ip.number >> shift);
  });
  return excluded ? null : ip.address;
}

export function validNetworkKey(key: string) { return /^[0-9a-f]{64}$/i.test(key); }

function mac(key: string, text: string) {
  return createHmac('sha256', Buffer.from(key, 'hex')).update(text).digest('hex');
}

export function signNetworkEvidence(key: string, address: string, authorization: string, now = Date.now()) {
  const digest = mac(key, `aiearn-network-address-v1\n${address}`);
  const payload = `${now}.${digest}`;
  return `${payload}.${mac(key, `aiearn-network-request-v1\n${payload}\n${authorization}`)}`;
}

export function verifiedNetworkEvidence(request: Request, key: string, now = Date.now()) {
  if (!validNetworkKey(key) || request.method !== 'POST' || new URL(request.url).pathname !== networkEvidencePath) return null;
  const evidence = request.headers.get(networkEvidenceHeader) ?? '';
  const match = /^(\d{13})\.([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(evidence);
  const authorization = request.headers.get('authorization');
  if (!match || !authorization || Math.abs(now - Number(match[1])) > 60_000) return null;
  const expected = mac(key, `aiearn-network-request-v1\n${match[1]}.${match[2]}\n${authorization}`);
  return timingSafeEqual(Buffer.from(match[3], 'hex'), Buffer.from(expected, 'hex')) ? match[2] : null;
}
