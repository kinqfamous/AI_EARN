import type { CoinFace } from './rules.ts';

/** Proposed v1 protocol. Publish commitment BEFORE the client chooses its seed.
 * Commitment = SHA256(secret bytes); result = low bit of byte zero of
 * HMAC-SHA256(secret, UTF8("diamond-flip:v1:" + round UUID + ":" + client seed)).
 * Each commitment is single-use. Only reveal after financial settlement.
 */
export type FlipProof = {
  roundId: string; commitment: string; serverSeed: string;
  clientSeed: string; outcome: CoinFace;
};
export type AcceptedFlipReceipt = {
  id:string; commitment:string; protocol:'diamond-flip:v1'; clientSeed:string;
  choice:CoinFace; wager:string; fee:string; feeBps:number; netWager:string; acceptedAt?:string;
};
export type SettledFlipProof = FlipProof & { choice:CoinFace; wager:string; fee:string; feeBps:number; payout:string };

/** A self-consistent proof alone never establishes continuity with an earlier receipt. */
export async function verifyAcceptedFlip(proof:SettledFlipProof,receipt?:AcceptedFlipReceipt|null):Promise<'verified'|'receipt-missing'|'invalid'> {
  if(!await verifyFlip(proof))return 'invalid';
  if(!receipt)return 'receipt-missing';
  try {
    if(receipt.protocol!=='diamond-flip:v1'||receipt.id!==proof.roundId||receipt.commitment!==proof.commitment||receipt.clientSeed!==proof.clientSeed||receipt.choice!==proof.choice||receipt.wager!==String(proof.wager)||receipt.fee!==String(proof.fee)||receipt.feeBps!==proof.feeBps)return 'invalid';
    const wager=BigInt(receipt.wager),fee=BigInt(receipt.fee),net=BigInt(receipt.netWager);
    if(wager<=0n||fee<0n||net<=0n||fee+net!==wager||!Number.isInteger(receipt.feeBps)||receipt.feeBps<0||receipt.feeBps>9900||fee!==wager*BigInt(receipt.feeBps)/10000n)return 'invalid';
    return BigInt(proof.payout)===(proof.choice===proof.outcome?2n*net:0n)?'verified':'invalid';
  }catch{return 'invalid';}
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hex32 = /^[0-9a-f]{64}$/;
const encodeHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export async function verifyFlip(proof: FlipProof): Promise<boolean> {
  if (!uuid.test(proof.roundId) || !hex32.test(proof.commitment) || !hex32.test(proof.serverSeed)
    || !hex32.test(proof.clientSeed) || !['heads', 'tails'].includes(proof.outcome)) return false;
  const seed = Uint8Array.from(proof.serverSeed.match(/../g)!, (part) => parseInt(part, 16));
  const commitment = new Uint8Array(await crypto.subtle.digest('SHA-256', seed));
  if (encodeHex(commitment) !== proof.commitment) return false;
  const key = await crypto.subtle.importKey('raw', seed, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const message = new TextEncoder().encode(`diamond-flip:v1:${proof.roundId}:${proof.clientSeed}`);
  const result = new Uint8Array(await crypto.subtle.sign('HMAC', key, message));
  return (result[0] & 1 ? 'tails' : 'heads') === proof.outcome;
}
