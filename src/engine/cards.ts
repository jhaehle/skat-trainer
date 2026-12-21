// Cards, deck and deterministic shuffling.
//
// Internally suits use the international order and base values
// (Kreuz 12 > Pik 11 > Herz 10 > Karo 9). The UI shows them as the German deck:
// Kreuz = Eichel, Pik = Grün, Herz = Rot, Karo = Schellen.

export type Suit = 'C' | 'S' | 'H' | 'D';
export type Rank = '7' | '8' | '9' | 'Q' | 'K' | 'T' | 'A' | 'J';

export interface Card {
  suit: Suit;
  rank: Rank;
}

export const SUITS: readonly Suit[] = ['C', 'S', 'H', 'D'];
export const RANKS: readonly Rank[] = ['7', '8', '9', 'Q', 'K', 'T', 'A', 'J'];

export const SUIT_NAMES: Record<Suit, string> = {
  C: 'Eichel',
  S: 'Grün',
  H: 'Rot',
  D: 'Schellen',
};

export const RANK_LABELS: Record<Rank, string> = {
  '7': '7',
  '8': '8',
  '9': '9',
  T: '10',
  J: 'U',
  Q: 'O',
  K: 'K',
  A: 'A',
};

export const RANK_NAMES: Record<Rank, string> = {
  '7': 'Sieben',
  '8': 'Acht',
  '9': 'Neun',
  T: 'Zehn',
  J: 'Unter',
  Q: 'Ober',
  K: 'König',
  A: 'Ass',
};

export const CARD_POINTS: Record<Rank, number> = {
  '7': 0,
  '8': 0,
  '9': 0,
  Q: 3,
  K: 4,
  T: 10,
  A: 11,
  J: 2,
};

export function points(card: Card): number {
  return CARD_POINTS[card.rank];
}

export function sumPoints(cards: readonly Card[]): number {
  return cards.reduce((s, c) => s + points(c), 0);
}

export function cardId(card: Card): string {
  return card.suit + card.rank;
}

export function parseCard(id: string): Card {
  const suit = id[0] as Suit;
  const rank = id[1] as Rank;
  if (!SUITS.includes(suit) || !RANKS.includes(rank)) {
    throw new Error(`Ungültige Karte: ${id}`);
  }
  return { suit, rank };
}

export function parseCards(ids: string): Card[] {
  return ids.trim().split(/\s+/).filter(Boolean).map(parseCard);
}

export function sameCard(a: Card, b: Card): boolean {
  return a.suit === b.suit && a.rank === b.rank;
}

export function cardName(card: Card): string {
  return `${SUIT_NAMES[card.suit]}-${RANK_NAMES[card.rank]}`;
}

export function createDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) deck.push({ suit, rank });
  }
  return deck;
}

/** Small, fast, seedable PRNG (mulberry32). Returns floats in [0, 1). */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export interface Deal {
  hands: [Card[], Card[], Card[]];
  skat: Card[];
}

/**
 * Deals like at the table: 3-(Skat 2)-4-3 starting with Vorhand.
 * `forehand` is the seat index of Vorhand; hands are returned by seat.
 */
export function deal(deck: readonly Card[], forehand: number): Deal {
  if (deck.length !== 32) throw new Error('Ein Skatblatt hat 32 Karten');
  const hands: [Card[], Card[], Card[]] = [[], [], []];
  const skat: Card[] = [];
  let pos = 0;
  const give = (n: number) => {
    for (let i = 0; i < 3; i++) {
      const seat = (forehand + i) % 3;
      hands[seat].push(...deck.slice(pos, pos + n));
      pos += n;
    }
  };
  give(3);
  skat.push(deck[pos], deck[pos + 1]);
  pos += 2;
  give(4);
  give(3);
  return { hands, skat };
}
