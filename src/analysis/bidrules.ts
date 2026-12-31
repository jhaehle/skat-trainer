// Bidding by the usual rules of thumb. Looks only at the ten cards in the
// player's own hand and the seat, never at the Skat or the other hands.
//
// Suit games: "8.5 point rule", Grand: "5 point rule", both from "Mein
// Skat-Kompendium" (Skatclub Alter Peter, p. 28-29). Four trumps are too few
// for a suit game, and five need a side ace: W. Rui, "Besser Skat spielen"
// (published by the Deutscher Skatverband, p. 38). A long standing suit counts
// in a Grand because Joerg's collection says "Länge schlägt oft Buben".
import { Card, RANK_LABELS, SUITS, SUIT_NAMES, Suit } from '../engine/cards';
import { BASE_VALUE, GameKind } from '../engine/rules';
import { NULL_VALUES, matadors } from '../engine/scoring';

type Kind = Exclude<GameKind, 'R'>;

/** play: bid up to the game value; border: a close call; pass: too weak. */
export type Verdict = 'play' | 'border' | 'pass';

export interface HandRating {
  kind: Kind;
  verdict: Verdict;
  /** Highest bid the game covers with these ten cards. */
  value: number;
  /** Points by the rule and points needed to bid; for Null the number of weak cards. */
  points: number;
  need: number;
  /** What the points consist of, ready to show. */
  parts: string[];
  /** Why the verdict is lower than the points suggest. */
  note?: string;
}

export const SUIT_NEED = 8.5;
export const SUIT_BORDER = 7.5;
export const GRAND_NEED = 6;
export const GRAND_BORDER = 5;

const num = (x: number) => String(x).replace('.', ',');

/** Jack tricks that are safe when leading them: each higher one still out beats one of ours. */
export function sureJackTricks(hand: readonly Card[]): number {
  let higherOut = 0;
  let sure = 0;
  for (const s of SUITS) {
    if (!hand.some((c) => c.rank === 'J' && c.suit === s)) higherOut++;
    else if (higherOut > 0) higherOut--;
    else sure++;
  }
  return sure;
}

function sideSuit(cards: readonly Card[]): number {
  const has = (r: Card['rank']) => cards.some((c) => c.rank === r);
  if (has('A')) return has('T') ? (has('K') ? 2.5 : 2) : 1;
  if (has('T')) return has('K') ? 1 : 0.5;
  return has('K') && has('Q') && cards.length >= 3 ? 0.5 : 0;
}

const plain = (hand: readonly Card[], s: Suit) => hand.filter((c) => c.suit === s && c.rank !== 'J');

function rateSuit(hand: readonly Card[], kind: Suit, isForehand: boolean): HandRating {
  const jacks = hand.filter((c) => c.rank === 'J').length;
  const own = plain(hand, kind);
  const trumps = jacks + own.length;
  const full = own.filter((c) => c.rank === 'A' || c.rank === 'T').length;
  const sure = sureJackTricks(hand);
  let points = trumps + full + sure;
  const parts = [`${trumps} Trümpfe = ${trumps}`];
  if (full) parts.push(`${own.some((c) => c.rank === 'A') ? (full === 2 ? 'Trumpf-Ass und -10' : 'Trumpf-Ass') : 'Trumpf-10'} = ${full}`);
  if (sure) parts.push(`${sure === 1 ? 'sicherer Unterstich' : 'sichere Unterstiche'} = ${sure}`);
  for (const s of SUITS) {
    if (s === kind) continue;
    const cards = plain(hand, s);
    const p = sideSuit(cards);
    if (!p) continue;
    points += p;
    const names = cards.filter((c) => 'ATK'.includes(c.rank) || (p === 0.5 && c.rank === 'Q' && !cards.some((x) => x.rank === 'T')));
    const order = 'ATKQ';
    names.sort((a, b) => order.indexOf(a.rank) - order.indexOf(b.rank));
    parts.push(`${SUIT_NAMES[s]} ${names.map((c) => (c.rank === 'A' ? 'Ass' : c.rank === 'K' ? 'König' : c.rank === 'Q' ? 'Ober' : RANK_LABELS[c.rank])).join('-')} = ${num(p)}`);
  }
  if (isForehand) {
    points += 0.5;
    parts.push('Vorhand = 0,5');
  }
  const sideAce = SUITS.some((s) => s !== kind && plain(hand, s).some((c) => c.rank === 'A'));
  let verdict: Verdict = points < SUIT_BORDER ? 'pass' : points < SUIT_NEED ? 'border' : 'play';
  let note: string | undefined;
  if (trumps < 5 && verdict !== 'pass') {
    verdict = 'pass';
    note = `${trumps} Trümpfe sind zu wenig`;
  } else if (trumps === 5 && !sideAce && verdict !== 'pass') {
    verdict = 'border';
    note = 'nur 5 Trümpfe und kein Ass daneben';
  }
  return { kind, verdict, value: (matadors(hand, kind).count + 1) * BASE_VALUE[kind], points, need: SUIT_NEED, parts, note };
}

function rateGrand(hand: readonly Card[], isForehand: boolean): HandRating {
  const jacks = hand.filter((c) => c.rank === 'J').length;
  const aces = hand.filter((c) => c.rank === 'A').length;
  // Without jacks to get in, a long suit does not help.
  const long = jacks >= 2 ? SUITS.find((s) => plain(hand, s).length >= 4 && sideSuit(plain(hand, s)) === 2.5) : undefined;
  const points = jacks + aces + (long ? 1 : 0) + (isForehand ? 1 : 0);
  const parts = [`${jacks} Unter = ${jacks}`, `${aces} ${aces === 1 ? 'Ass' : 'Asse'} = ${aces}`];
  if (long) parts.push(`lange Farbe ${SUIT_NAMES[long]} = 1`);
  if (isForehand) parts.push('Vorhand = 1');
  const verdict: Verdict = points >= GRAND_NEED ? 'play' : points >= GRAND_BORDER ? 'border' : 'pass';
  return { kind: 'G', verdict, value: (matadors(hand, 'G').count + 1) * BASE_VALUE.G, points, need: GRAND_NEED, parts };
}

/**
 * Null: a suit is safe if every card can be ducked under, e.g. 7-9-Unter or
 * 7-8-Unter-König. The Skat exchange can repair one weak card, rarely two.
 */
function rateNull(hand: readonly Card[]): HandRating {
  const order: Card['rank'][] = ['7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
  const weak: Card[] = [];
  for (const s of SUITS) {
    hand
      .filter((c) => c.suit === s)
      .sort((a, b) => order.indexOf(a.rank) - order.indexOf(b.rank))
      .forEach((c, i) => order.indexOf(c.rank) > 2 * i && weak.push(c));
  }
  const verdict: Verdict = weak.length <= 1 ? 'play' : weak.length === 2 ? 'border' : 'pass';
  return { kind: 'N', verdict, value: NULL_VALUES.plain, points: weak.length, need: 1, parts: [] };
}

const RANKING: Record<Verdict, number> = { play: 2, border: 1, pass: 0 };

/** All games rated by the rules, best first. */
export function rateHand(hand: readonly Card[], isForehand: boolean): HandRating[] {
  const margin = (r: HandRating) => (r.kind === 'N' ? r.need - r.points : r.points - r.need);
  return [...SUITS.map((s) => rateSuit(hand, s, isForehand)), rateGrand(hand, isForehand), rateNull(hand)].sort(
    (a, b) => RANKING[b.verdict] - RANKING[a.verdict] || (a.verdict === 'play' ? b.value - a.value : 0) || margin(b) - margin(a),
  );
}
