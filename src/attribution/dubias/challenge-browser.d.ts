// Types for challenge-browser.js, copied verbatim from Dubias (see ../NOTICE.md).

export interface DubiasChallenge {
  id: string;
  expected_count: number;
  prompt: string;
}

/** `count` challenges, each in a language drawn on its own, asking for distinct counts from 292 to 332. */
export function generateChallenges(count?: number, usedLengths?: number[]): DubiasChallenge[];
