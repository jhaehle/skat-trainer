// Game value (Spielwert) and settlement per ISkO, plus house rules for Ramsch.
import { Card, Suit } from './cards';
import { BASE_VALUE, GameKind } from './rules';

export interface Declaration {
  kind: Exclude<GameKind, 'R'>;
  hand: boolean;
  schneiderAnnounced: boolean;
  schwarzAnnounced: boolean;
  ouvert: boolean;
}

export const NULL_VALUES = {
  plain: 23,
  hand: 35,
  ouvert: 46,
  ouvertHand: 59,
};

export function nullValue(d: Pick<Declaration, 'hand' | 'ouvert'>): number {
  if (d.ouvert) return d.hand ? NULL_VALUES.ouvertHand : NULL_VALUES.ouvert;
  return d.hand ? NULL_VALUES.hand : NULL_VALUES.plain;
}

/** All reizbare values in ascending order (18, 20, 22, 23, 24, 27, ...). */
export const BID_VALUES: number[] = (() => {
  const set = new Set<number>(Object.values(NULL_VALUES));
  for (const base of Object.values(BASE_VALUE)) {
    // Highest possible level: Grand with 4 matadors + all extras = 11; suit up to 18.
    for (let m = 2; m <= 18; m++) set.add(base * m);
  }
  return [...set].filter((v) => v >= 18).sort((a, b) => a - b);
})();

export function nextBid(current: number): number {
  const v = BID_VALUES.find((b) => b > current);
  if (v === undefined) throw new Error('Kein höheres Reizgebot möglich');
  return v;
}

/**
 * Matadors ("mit"/"ohne") for a suit game or Grand.
 * `cards` must be the declarer's 10 cards plus the Skat (12 cards).
 * Returns a positive count; `with` tells whether it is "mit" or "ohne".
 */
export function matadors(cards: readonly Card[], kind: Suit | 'G'): { count: number; with: boolean } {
  const order: Card[] = [
    { suit: 'C', rank: 'J' },
    { suit: 'S', rank: 'J' },
    { suit: 'H', rank: 'J' },
    { suit: 'D', rank: 'J' },
  ];
  if (kind !== 'G') {
    for (const rank of ['A', 'T', 'K', 'Q', '9', '8', '7'] as const) order.push({ suit: kind, rank });
  }
  const has = (c: Card) => cards.some((x) => x.suit === c.suit && x.rank === c.rank);
  const first = has(order[0]);
  let count = 0;
  for (const c of order) {
    if (has(c) === first) count++;
    else break;
  }
  return { count, with: first };
}

export interface PlayOutcome {
  declarerPoints: number; // including Skat
  declarerTricks: number;
  defenderTricks: number;
}

export interface GameResult {
  won: boolean;
  /** Spielwert before Kontra/Re/Bock multipliers. */
  baseGameValue: number;
  /** Positive score change for the declarer if won, negative if lost (incl. multipliers). */
  score: number;
  overbid: boolean;
  levels: string[];
  multiplier: number;
  reason: string;
}

export interface Multipliers {
  kontra: boolean;
  re: boolean;
  bock: boolean;
}

export function multiplierOf(m: Multipliers): number {
  return (m.kontra ? 2 : 1) * (m.re ? 2 : 1) * (m.bock ? 2 : 1);
}

/** Settle a declared game (Farbspiel, Grand or Null). */
export function settleGame(
  decl: Declaration,
  bid: number,
  declarerCardsWithSkat: readonly Card[],
  outcome: PlayOutcome,
  mult: Multipliers,
): GameResult {
  const m = multiplierOf(mult);
  if (decl.kind === 'N') {
    const value = nullValue(decl);
    const won = outcome.declarerTricks === 0;
    const overbid = bid > value;
    const lost = !won || overbid;
    const base = value;
    return {
      won: !lost,
      baseGameValue: base,
      score: (lost ? -2 : 1) * base * m,
      overbid,
      levels: [`Null${decl.ouvert ? ' Ouvert' : ''}${decl.hand ? ' Hand' : ''} = ${value}`],
      multiplier: m,
      reason: overbid ? 'überreizt' : won ? 'keinen Stich bekommen' : 'Stich bekommen',
    };
  }

  const kind = decl.kind;
  const base = BASE_VALUE[kind];
  const mat = matadors(declarerCardsWithSkat, kind);
  const p = outcome.declarerPoints;
  const declSchwarz = outcome.defenderTricks === 0;
  const declGotSchwarz = outcome.declarerTricks === 0;
  const schneider = p >= 90 || p <= 30;
  const schwarz = declSchwarz || declGotSchwarz;
  const schneiderAnn = decl.schneiderAnnounced || decl.schwarzAnnounced || decl.ouvert;
  const schwarzAnn = decl.schwarzAnnounced || decl.ouvert;

  const levels: string[] = [`${mat.with ? 'mit' : 'ohne'} ${mat.count}`, 'Spiel'];
  let level = mat.count + 1;
  if (decl.hand) {
    level++;
    levels.push('Hand');
  }
  if (schneider || schneiderAnn) {
    level++;
    levels.push('Schneider');
  }
  if (schneiderAnn) {
    level++;
    levels.push('Schneider angesagt');
  }
  if (schwarz || schwarzAnn) {
    level++;
    levels.push('Schwarz');
  }
  if (schwarzAnn) {
    level++;
    levels.push('Schwarz angesagt');
  }
  if (decl.ouvert) {
    level++;
    levels.push('Ouvert');
  }

  let value = level * base;
  let won = p >= 61;
  let reason = won ? `${p} Augen` : `nur ${p} Augen`;
  if (won && schneiderAnn && p < 90) {
    won = false;
    reason = 'angesagter Schneider nicht erreicht';
  }
  if (won && schwarzAnn && !declSchwarz) {
    won = false;
    reason = 'angesagtes Schwarz nicht erreicht';
  }
  let overbid = false;
  if (value < bid) {
    overbid = true;
    won = false;
    value = Math.ceil(bid / base) * base;
    reason = `überreizt (Spielwert unter ${bid})`;
  }
  return {
    won,
    baseGameValue: value,
    score: (won ? 1 : -2) * value * m,
    overbid,
    levels,
    multiplier: m,
    reason,
  };
}

export interface RamschResult {
  /** Score change per seat. */
  scores: [number, number, number];
  losers: number[];
  points: [number, number, number];
}

/** House rule: loser(s) with most points pay a flat 120, Jacks not doubled. */
export function settleRamsch(points: [number, number, number], flat = 120): RamschResult {
  const max = Math.max(...points);
  const losers = [0, 1, 2].filter((i) => points[i] === max);
  const scores = [0, 1, 2].map((i) => (losers.includes(i) ? -flat : 0)) as [number, number, number];
  return { scores, losers, points };
}
