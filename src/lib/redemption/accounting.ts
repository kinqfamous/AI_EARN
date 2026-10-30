export type DiamondBalance = Readonly<{
  available: bigint;
  reserved: bigint;
  burned: bigint;
}>;

export type DiamondSupply = Readonly<{
  issued: bigint;
  burned: bigint;
  otherPermanentRetirements: bigint;
  reserved: bigint;
}>;

function requirePositive(amount: bigint): void {
  if (amount <= 0n) throw new RangeError('Diamond amount must be positive');
}

/** Pure accounting models for a future transactional server implementation. */
export function reserveDiamonds(balance: DiamondBalance, amount: bigint): DiamondBalance {
  requirePositive(amount);
  if (balance.available < amount) throw new RangeError('Insufficient available diamonds');
  return { ...balance, available: balance.available - amount, reserved: balance.reserved + amount };
}

export function releaseReservedDiamonds(balance: DiamondBalance, amount: bigint): DiamondBalance {
  requirePositive(amount);
  if (balance.reserved < amount) throw new RangeError('Insufficient reserved diamonds');
  return { ...balance, available: balance.available + amount, reserved: balance.reserved - amount };
}

export function burnReservedDiamonds(balance: DiamondBalance, amount: bigint): DiamondBalance {
  requirePositive(amount);
  if (balance.reserved < amount) throw new RangeError('Insufficient reserved diamonds');
  return { ...balance, reserved: balance.reserved - amount, burned: balance.burned + amount };
}

export function outstandingDiamonds(supply: DiamondSupply): bigint {
  const result = supply.issued - supply.burned - supply.otherPermanentRetirements;
  if (result < 0n || supply.reserved < 0n || supply.reserved > result) throw new RangeError('Inconsistent diamond supply');
  return result;
}
