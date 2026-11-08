export type PredictionLifecycle = {
  title: string;
  statusLabel: string;
  countdownLabel: string;
  countdownTarget: string | null;
  canEnter: boolean;
};

type RoundLifecycleInput = {
  status: string;
  opens_at: string;
  closes_at: string;
  winning_number?: number | null;
};

export function predictionLifecycle(round: RoundLifecycleInput, now: number): PredictionLifecycle {
  const opensAt = new Date(round.opens_at).getTime();
  const closesAt = new Date(round.closes_at).getTime();

  if (round.status === 'completed') {
    return { title: `Winning number: ${round.winning_number ?? '—'}`, statusLabel: 'Completed', countdownLabel: 'Completed', countdownTarget: null, canEnter: false };
  }
  if (round.status === 'cancelled') {
    return { title: 'Round cancelled', statusLabel: 'Cancelled', countdownLabel: 'Refund status', countdownTarget: null, canEnter: false };
  }
  if (round.status === 'settlement_failed') {
    return { title: 'Result processing failed', statusLabel: 'Admin review required', countdownLabel: 'Result status', countdownTarget: null, canEnter: false };
  }
  if (round.status === 'settling') {
    return { title: 'Finalizing result', statusLabel: 'Finalizing', countdownLabel: 'Result status', countdownTarget: null, canEnter: false };
  }
  if (round.status === 'scheduled') {
    if (now >= closesAt) {
      return { title: 'Finalizing result', statusLabel: 'Result pending', countdownLabel: 'Result status', countdownTarget: null, canEnter: false };
    }
    if (now >= opensAt) {
      return { title: 'Opening delayed', statusLabel: 'Waiting for round activation', countdownLabel: 'Round activation', countdownTarget: null, canEnter: false };
    }
    return { title: 'Next round scheduled', statusLabel: 'Scheduled', countdownLabel: 'Opens in', countdownTarget: round.opens_at, canEnter: false };
  }
  if (round.status === 'entries_closed') {
    if (now >= closesAt) {
      return { title: 'Finalizing result', statusLabel: 'Result pending', countdownLabel: 'Result status', countdownTarget: null, canEnter: false };
    }
    return { title: 'Pool full · entries closed', statusLabel: 'Entries closed', countdownLabel: 'Results in', countdownTarget: round.closes_at, canEnter: false };
  }
  if (round.status === 'open' && now >= closesAt) {
    return { title: 'Finalizing result', statusLabel: 'Result pending', countdownLabel: 'Result status', countdownTarget: null, canEnter: false };
  }
  if (round.status === 'open' && now < opensAt) {
    return { title: 'Next round scheduled', statusLabel: 'Scheduled', countdownLabel: 'Opens in', countdownTarget: round.opens_at, canEnter: false };
  }
  if (round.status === 'open') {
    return { title: 'Entries open', statusLabel: 'Open', countdownLabel: 'Results in', countdownTarget: round.closes_at, canEnter: true };
  }
  return { title: 'Round status unavailable', statusLabel: 'Status unavailable', countdownLabel: 'Result status', countdownTarget: null, canEnter: false };
}
