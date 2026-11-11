export type TermsGame = 'predict_number' | 'diamond_flip';
export type GameTerms = { version: string; body: string };
export type GameTermsStatus = { terms: GameTerms; termsAccepted: boolean };
export type TermsRequest = (path: string, init?: RequestInit) => Promise<unknown>;

const snapshotPath = (game: TermsGame) => game === 'diamond_flip' ? '/api/diamond-flip' : '/api/earn-more';

/** Read fresh server state on entry; acceptance for one game never unlocks another. */
export async function readGameTerms(game: TermsGame, request: TermsRequest): Promise<GameTermsStatus> {
  const result = await request(snapshotPath(game)) as Partial<GameTermsStatus> | null;
  if (typeof result?.terms?.version !== 'string' || !result.terms.version || typeof result.terms.body !== 'string' || typeof result.termsAccepted !== 'boolean') {
    throw new Error('Current game terms are unavailable. Please try again.');
  }
  return { terms: result.terms, termsAccepted: result.termsAccepted };
}

/** Existing authenticated endpoints record the version and server timestamp. No financial action. */
export async function acceptGameTerms(game: TermsGame, version: string, request: TermsRequest): Promise<GameTermsStatus> {
  await request(game === 'diamond_flip' ? '/api/diamond-flip' : '/api/earn-more/terms', {
    method: 'POST',
    body: JSON.stringify(game === 'diamond_flip' ? { action: 'terms', version } : { accepted: true, version }),
  });
  // A publication while the dialog was open must not unlock a newer, unaccepted version.
  return readGameTerms(game, request);
}
