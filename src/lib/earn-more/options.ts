/** The persisted round range is authoritative, including legacy zero-based rounds. */
export function predictionOptions(round: { number_min: number; number_max: number; number_options?: number }): number[] {
  const { number_min: first, number_max: last } = round;
  const count = last - first + 1;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || count < 2 || count > 30 ||
      (round.number_options !== undefined && round.number_options !== count)) return [];
  return Array.from({ length: count }, (_, index) => first + index);
}
