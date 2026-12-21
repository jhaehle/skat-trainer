// Card play rules: trumps, following suit, trick winner.
import { Card, Rank, Suit, SUITS, sameCard } from './cards';

export type GameKind = Suit | 'G' | 'N' | 'R'; // Farbspiel, Grand, Null, Ramsch

export const GAME_NAMES: Record<GameKind, string> = {
  C: 'Eichel',
  S: 'Grün',
  H: 'Rot',
  D: 'Schellen',
  G: 'Grand',
  N: 'Null',
  R: 'Ramsch',
};

/** Base values (Grundwerte) per ISkO. Null has fixed values, see scoring.ts. */
export const BASE_VALUE: Record<Suit | 'G', number> = {
  D: 9,
  H: 10,
  S: 11,
  C: 12,
  G: 24,
};

const JACK_ORDER: Suit[] = ['C', 'S', 'H', 'D'];
// Rank strength within a suit (higher = stronger), Jacks handled separately.
const SUIT_ORDER: Rank[] = ['7', '8', '9', 'Q', 'K', 'T', 'A'];
const NULL_ORDER: Rank[] = ['7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];

export function isTrump(card: Card, kind: GameKind): boolean {
  if (kind === 'N') return false;
  if (card.rank === 'J') return true;
  return card.suit === kind; // only true for suit games
}

/** The "effective suit" a card belongs to for following: 'T' means trump. */
export function effectiveSuit(card: Card, kind: GameKind): Suit | 'T' {
  return isTrump(card, kind) ? 'T' : card.suit;
}

/**
 * Strength of a card within its effective suit. Trumps beat everything,
 * so they get an offset of 100.
 */
export function strength(card: Card, kind: GameKind): number {
  if (kind === 'N') return NULL_ORDER.indexOf(card.rank);
  if (card.rank === 'J') return 100 + 20 + (3 - JACK_ORDER.indexOf(card.suit));
  const base = SUIT_ORDER.indexOf(card.rank);
  return isTrump(card, kind) ? 100 + base : base;
}

export function legalMoves(hand: readonly Card[], trick: readonly Card[], kind: GameKind): Card[] {
  if (trick.length === 0) return hand.slice();
  const led = effectiveSuit(trick[0], kind);
  const follow = hand.filter((c) => effectiveSuit(c, kind) === led);
  return follow.length > 0 ? follow : hand.slice();
}

export function isLegal(card: Card, hand: readonly Card[], trick: readonly Card[], kind: GameKind): boolean {
  return legalMoves(hand, trick, kind).some((c) => sameCard(c, card));
}

/** Index (0..2) of the winning card within the trick. */
export function trickWinnerIndex(trick: readonly Card[], kind: GameKind): number {
  const led = effectiveSuit(trick[0], kind);
  let best = 0;
  for (let i = 1; i < trick.length; i++) {
    if (beats(trick[i], trick[best], led, kind)) best = i;
  }
  return best;
}

/** Does `a` beat the currently winning card `b`, given the led suit? */
export function beats(a: Card, b: Card, led: Suit | 'T', kind: GameKind): boolean {
  const ea = effectiveSuit(a, kind);
  const eb = effectiveSuit(b, kind);
  if (ea === eb) return strength(a, kind) > strength(b, kind);
  if (ea === 'T') return true;
  if (eb === 'T') return false;
  return ea === led && eb !== led;
}

/** Sort a hand for display: trumps first, then suits; strongest left. */
export function sortHand(hand: readonly Card[], kind: GameKind | null): Card[] {
  const k: GameKind = kind ?? 'G';
  const suitRank = (c: Card) => {
    const e = effectiveSuit(c, k);
    return e === 'T' ? -1 : SUITS.indexOf(e);
  };
  return hand.slice().sort((a, b) => {
    const d = suitRank(a) - suitRank(b);
    if (d !== 0) return d;
    return strength(b, k) - strength(a, k);
  });
}
