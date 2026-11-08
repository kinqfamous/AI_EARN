/** Browser-side independent verification of the committed PostgreSQL draw. */
export type VerifiableRound = {
  id: string; number_min: number; number_max: number;
  seed_commitment: string; seed_reveal: string | null;
  draw_counter: number | null; winning_number: number | null;
};
const uuidBytes = (uuid: string) => Uint8Array.from((uuid.replaceAll('-', '').match(/../g) ?? []).map((value) => parseInt(value, 16)));
const hexBytes = (value: string) => Uint8Array.from((value.match(/../g) ?? []).map((part) => parseInt(part, 16)));
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const concat = (a: Uint8Array, b: Uint8Array) => { const value = new Uint8Array(a.length + b.length); value.set(a); value.set(b, a.length); return value; };
const hash = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer));
export async function verifyRound(round: VerifiableRound): Promise<boolean> {
  if (!round.seed_reveal || round.winning_number === null || round.draw_counter === null || !Number.isSafeInteger(round.draw_counter) || round.draw_counter < 0 || round.draw_counter > 10000) return false;
  if (!/^[0-9a-f]{64}$/.test(round.seed_reveal) || !/^[0-9a-f]{64}$/.test(round.seed_commitment) || !/^[0-9a-f-]{36}$/i.test(round.id)) return false;
  const seed = hexBytes(round.seed_reveal), id = uuidBytes(round.id);
  if (seed.length !== 32 || id.length !== 16) return false;
  if (hex(await hash(concat(seed, id))) !== round.seed_commitment) return false;
  const span = BigInt(round.number_max - round.number_min + 1);
  if (span < 2n || span > 1000n) return false;
  const max = 1n << 256n, limit = max - max % span;
  for (let counter = 0; counter <= round.draw_counter; counter++) {
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setInt32(0, counter);
    const sample = BigInt(`0x${hex(await hash(concat(concat(seed, id), bytes)))}`);
    if (sample < limit) return counter === round.draw_counter && Number(sample % span) + round.number_min === round.winning_number;
  }
  return false;
}
