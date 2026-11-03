export function retryDelaySeconds(attempts) {
  return Math.min(3600, 30 * (2 ** Math.min(Number(attempts), 7)));
}

export function isPermanentEmailFailure(attempts) {
  return Number(attempts) >= 8;
}
