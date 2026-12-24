// Simple rule-based computer players. They only look at their own cards and
// public information. Step 2 of the plan replaces the card play with PIMC
// search; these heuristics remain as the "Anfänger" level and as a fallback.
import { Card, SUITS, Suit, createDeck, points, sameCard } from '../engine/cards';
import { Game } from '../engine/game';
import { BASE_VALUE, GameKind, beats, effectiveSuit, isTrump, strength } from '../engine/rules';
import { Declaration, matadors, nullValue } from '../engine/scoring';

type Kind = Exclude<GameKind, 'R'>;

const JACK_WEIGHT: Record<Suit, number> = { C: 3, S: 2.5, H: 2, D: 1.5 };

/** Rough hand strength for a suit game or Grand (higher is better). */
export function trumpStrength(hand: readonly Card[], kind: Suit | 'G'): number {
  let s = 0;
  const trumps = hand.filter((c) => isTrump(c, kind));
  for (const c of trumps) {
    if (c.rank === 'J') s += JACK_WEIGHT[c.suit];
    else if (c.rank === 'A') s += 1.5;
    else if (c.rank === 'T') s += 1.2;
    else s += 0.8;
  }
  for (const suit of SUITS) {
    if (suit === kind) continue;
    const cards = hand.filter((c) => c.suit === suit && c.rank !== 'J');
    const hasA = cards.some((c) => c.rank === 'A');
    const hasT = cards.some((c) => c.rank === 'T');
    if (hasA) s += kind === 'G' ? 2 : 1.2;
    if (hasT && hasA) s += kind === 'G' ? 1.5 : 0.8;
    else if (hasT && cards.length >= 2) s += 0.3;
    if (cards.length === 0 && kind !== 'G' && trumps.length >= 5) s += 0.5;
    // Long weak side suits are a liability in Grand.
    if (kind === 'G' && !hasA && cards.length >= 2) s -= 0.7;
  }
  if (kind !== 'G') {
    if (trumps.length < 5) s -= 3 * (5 - trumps.length);
  } else {
    const jacks = trumps.length;
    if (jacks < 2) s -= 4;
  }
  return s;
}

/** Danger score for Null: 0 means practically safe. */
export function nullDanger(hand: readonly Card[]): number {
  const order = ['7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
  let danger = 0;
  for (const suit of SUITS) {
    const ranks = hand
      .filter((c) => c.suit === suit)
      .map((c) => order.indexOf(c.rank))
      .sort((a, b) => a - b);
    // Each of our cards must be covered by enough lower cards held by
    // opponents. Card at position i (0-based among ours) with rank r is
    // safe if r <= 2*i ... approximated: rank index minus how many own
    // lower cards we hold, so 7-8-9 or 7-9-J is safe.
    ranks.forEach((r, i) => {
      const exposed = r - 2 * i;
      if (exposed > 0) danger += exposed > 2 ? 2 : 1;
    });
  }
  return danger;
}

const SUIT_THRESHOLD = 9;
const GRAND_THRESHOLD = 11;

export interface HandPlan {
  kind: Kind;
  strength: number;
  maxBid: number;
}

/** What the bot would like to play and up to which value it bids. */
export function planFromHand(hand: readonly Card[]): HandPlan | null {
  const options: HandPlan[] = [];
  for (const suit of SUITS) {
    const st = trumpStrength(hand, suit) + 1; // expected improvement from the Skat
    if (st < SUIT_THRESHOLD) continue;
    const m = matadors(hand, suit);
    options.push({ kind: suit, strength: st, maxBid: (m.count + 1) * BASE_VALUE[suit] });
  }
  const gs = trumpStrength(hand, 'G') + 1;
  if (gs >= GRAND_THRESHOLD) {
    const m = matadors(hand, 'G');
    options.push({ kind: 'G', strength: gs, maxBid: (m.count + 1) * 24 });
  }
  if (nullDanger(hand) <= 1) options.push({ kind: 'N', strength: 10, maxBid: 23 });
  if (options.length === 0) return null;
  return options.sort((a, b) => b.maxBid - a.maxBid || b.strength - a.strength)[0];
}

export function botBidding(game: Game, seat: number): void {
  const turn = game.bidding.turn()!;
  const plan = planFromHand(game.hands[seat]);
  const limit = plan?.maxBid ?? 0;
  if (turn.action === 'respond') {
    if (limit >= turn.value) game.hold(seat);
    else game.pass(seat);
  } else if (turn.action === 'bid') {
    if (limit >= turn.value) game.bid(seat, turn.value);
    else game.pass(seat);
  } else {
    if (limit >= 18) game.bid(seat);
    else game.pass(seat);
  }
}

/** Choose the best game for 12 (or 10) cards, honouring the bid. */
export function chooseGame(cards: readonly Card[], bid: number): Kind {
  let best: { kind: Kind; score: number } | null = null;
  for (const suit of SUITS) {
    const value = (matadors(cards, suit).count + 1) * BASE_VALUE[suit];
    const score = trumpStrength(cards, suit) + (value >= bid ? 0 : -50);
    if (!best || score > best.score) best = { kind: suit, score };
  }
  const gValue = (matadors(cards, 'G').count + 1) * 24;
  const gScore = trumpStrength(cards, 'G') - 1.5 + (gValue >= bid ? 0 : -50);
  if (best && gScore > best.score) best = { kind: 'G', score: gScore };
  if (bid <= 23 && nullDanger(cards) <= 1 && (!best || best.score < SUIT_THRESHOLD)) {
    best = { kind: 'N', score: 99 };
  }
  return best!.kind;
}

function bestTrumpGame(cards: readonly Card[]): Suit | 'G' {
  const kinds: (Suit | 'G')[] = [...SUITS, 'G'];
  return highestBy(kinds, (k) => trumpStrength(cards, k));
}

/** Pick two cards to put away for the chosen game. */
export function chooseDiscard(cards: readonly Card[], kind: Kind): [Card, Card] {
  const rest = cards.slice();
  const picked: Card[] = [];
  for (let n = 0; n < 2; n++) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    rest.forEach((c, i) => {
      const s = discardScore(c, rest, kind);
      if (s > bestScore) {
        bestScore = s;
        bestIdx = i;
      }
    });
    picked.push(rest.splice(bestIdx, 1)[0]);
  }
  return [picked[0], picked[1]];
}

export function discardScore(card: Card, hand: readonly Card[], kind: Kind): number {
  if (kind === 'N') {
    // Throw the most dangerous card: high cards in suits without low cover.
    const without = hand.filter((c) => !sameCard(c, card));
    return nullDanger(hand) - nullDanger(without) + strength(card, 'N') * 0.1;
  }
  if (isTrump(card, kind)) return -100;
  const suitCards = hand.filter((c) => c.suit === card.suit && !isTrump(c, kind));
  const hasA = suitCards.some((c) => c.rank === 'A');
  let s = 0;
  if (card.rank === 'A') return -20 + (suitCards.length === 1 ? 5 : 0);
  if (card.rank === 'T' && !hasA) s += 8; // bank the ten
  s += points(card) * 0.3;
  s += (4 - suitCards.length) * 1.5; // shortening a suit, creating voids
  if (hasA && card.rank === 'T') s -= 6;
  return s;
}

export function botSkat(game: Game, seat: number): void {
  const plan = planFromHand(game.hands[seat]);
  // Play Hand only with an overwhelming hand.
  if (plan && plan.kind !== 'N' && plan.strength >= 16 && plan.maxBid >= game.bidValue) {
    game.playHand(seat);
  } else {
    game.takeSkat(seat);
  }
}

export function botDiscard(game: Game, seat: number): void {
  const kind = chooseGame(game.hands[seat], game.bidValue);
  game.discard(seat, chooseDiscard(game.hands[seat], kind));
}

export function botDeclare(game: Game, seat: number): void {
  const cards = [...game.hands[seat], ...game.discarded];
  const kind = game.pickedUpSkat ? chooseGame(cards, game.bidValue) : (planFromHand(game.hands[seat])?.kind ?? chooseGame(game.hands[seat], game.bidValue));
  const decl: Declaration = {
    kind,
    hand: !game.pickedUpSkat,
    schneiderAnnounced: false,
    schwarzAnnounced: false,
    ouvert: false,
  };
  if (kind === 'N' && game.bidValue > nullValue(decl)) {
    // Null is worth less than the bid: fall back to the best trump game.
    decl.kind = bestTrumpGame(cards);
  }
  game.declare(seat, decl);
}

export function botKontra(game: Game, seat: number): void {
  const kind = game.kind!;
  const hand = game.hands[seat];
  let yes = false;
  if (kind !== 'N' && kind !== 'R') {
    const trumps = hand.filter((c) => isTrump(c, kind));
    const highJacks = hand.filter((c) => c.rank === 'J' && (c.suit === 'C' || c.suit === 'S')).length;
    const aces = hand.filter((c) => c.rank === 'A' && !isTrump(c, kind)).length;
    yes = trumps.length >= 4 && highJacks >= 1 && aces >= 2;
  }
  game.sayKontra(seat, yes);
}

export function botRe(game: Game, seat: number): void {
  const kind = game.kind!;
  const cards = game.hands[seat];
  const yes = kind !== 'N' && kind !== 'R' && trumpStrength(cards, kind) >= 13;
  game.sayRe(seat, yes);
}

// ---- Card play -------------------------------------------------------

/** What the rule-based card play looks at. A Game fits, and so does a simulated deal. */
export type PlayView = Pick<Game, 'kind' | 'declarer' | 'legalMoves'> & {
  readonly hands: readonly Card[][];
  readonly discarded: readonly Card[];
  readonly tricks: readonly { cards: Card[] }[];
  readonly currentTrick: { cards: Card[]; seats: number[] } | null;
};

function playedCards(game: PlayView): Card[] {
  const out: Card[] = [];
  for (const t of game.tricks) out.push(...t.cards);
  if (game.currentTrick) out.push(...game.currentTrick.cards);
  return out;
}

function unseenCards(game: PlayView, seat: number): Card[] {
  const known = [...playedCards(game), ...game.hands[seat]];
  if (seat === game.declarer) known.push(...game.discarded);
  return createDeck().filter((c) => !known.some((k) => sameCard(k, c)));
}

function lowest(cards: readonly Card[], kind: GameKind): Card {
  return cards.slice().sort((a, b) => points(a) - points(b) || strength(a, kind) - strength(b, kind))[0];
}

function highestBy<T>(items: readonly T[], f: (x: T) => number): T {
  return items.slice().sort((a, b) => f(b) - f(a))[0];
}

export function botPlay(game: PlayView, seat: number): Card {
  const legal = game.legalMoves(seat);
  if (legal.length === 1) return legal[0];
  const kind = game.kind!;
  const trick = game.currentTrick!;
  if (kind === 'N') return playNull(game, seat, legal);
  if (kind === 'R') return ramschCard(trick.cards, legal);

  const isDecl = seat === game.declarer;
  const unseen = unseenCards(game, seat);
  const outstandingTrumps = unseen.filter((c) => isTrump(c, kind));

  if (trick.cards.length === 0) {
    if (isDecl) {
      const myTrumps = legal.filter((c) => isTrump(c, kind)).sort((a, b) => strength(b, kind) - strength(a, kind));
      if (myTrumps.length > 0 && outstandingTrumps.length > 0) {
        const top = myTrumps[0];
        const isTop = outstandingTrumps.every((o) => strength(top, kind) > strength(o, kind));
        if (isTop) return top;
      }
      const aces = legal.filter((c) => c.rank === 'A' && !isTrump(c, kind));
      if (aces.length) return aces[0];
      if (myTrumps.length > 0 && outstandingTrumps.length > 0) return myTrumps[myTrumps.length - 1];
      const tens = legal.filter((c) => c.rank === 'T' && !isTrump(c, kind) && !unseen.some((u) => u.suit === c.suit && u.rank === 'A'));
      if (tens.length) return tens[0];
      return lowest(legal, kind);
    }
    // Defender leading: side aces first, then a short side suit.
    const aces = legal.filter((c) => c.rank === 'A' && !isTrump(c, kind));
    if (aces.length) return aces[0];
    const side = legal.filter((c) => !isTrump(c, kind));
    if (side.length) {
      const bySuit = (s: Suit) => side.filter((c) => c.suit === s).length;
      const shortest = side.slice().sort((a, b) => bySuit(a.suit) - bySuit(b.suit) || points(a) - points(b));
      // Don't lead an unguarded ten.
      const safe = shortest.filter((c) => c.rank !== 'T');
      return (safe[0] ?? shortest[0]);
    }
    return lowest(legal, kind);
  }

  const led = effectiveSuit(trick.cards[0], kind);
  let wIdx = 0;
  for (let i = 1; i < trick.cards.length; i++) if (beats(trick.cards[i], trick.cards[wIdx], led, kind)) wIdx = i;
  const winCard = trick.cards[wIdx];
  const winSeat = trick.seats[wIdx];
  const partnerWinning = !isDecl && winSeat !== game.declarer;
  const last = trick.cards.length === 2;
  const trickPts = trick.cards.reduce((s, c) => s + points(c), 0);
  const winners = legal.filter((c) => beats(c, winCard, led, kind));
  const trumpCost = (c: Card) => (isTrump(c, kind) ? 10 + strength(c, kind) - 100 : 0);

  if (partnerWinning) {
    const partnerSafe = last || unbeatable(winCard, led, kind, unseen);
    if (partnerSafe) {
      // Schmieren: give partner points, but keep trumps.
      return highestBy(legal, (c) => points(c) - trumpCost(c) * 2);
    }
    return lowest(legal, kind);
  }

  if (winners.length > 0) {
    if (last) {
      // Win as cheaply as possible, but take points with a led-suit A/10.
      return highestBy(winners, (c) => points(c) - trumpCost(c));
    }
    if (trickPts >= 10 || isDecl) {
      const sure = winners.filter((c) => unbeatable(c, led, kind, unseen));
      if (sure.length) return highestBy(sure, (c) => points(c) - trumpCost(c));
    }
  }
  return lowest(legal, kind);
}

/** True if no unseen card could beat `card` in this trick. */
function unbeatable(card: Card, led: Suit | 'T', kind: GameKind, unseen: Card[]): boolean {
  return !unseen.some((u) => beats(u, card, led, kind));
}

function playNull(game: PlayView, seat: number, legal: Card[]): Card {
  const trick = game.currentTrick!;
  const isDecl = seat === game.declarer;
  const st = (c: Card) => strength(c, 'N');
  if (trick.cards.length === 0) {
    return legal.slice().sort((a, b) => st(a) - st(b))[0];
  }
  const led = effectiveSuit(trick.cards[0], 'N');
  let wIdx = 0;
  for (let i = 1; i < trick.cards.length; i++) if (beats(trick.cards[i], trick.cards[wIdx], led, 'N')) wIdx = i;
  const winCard = trick.cards[wIdx];
  const under = legal.filter((c) => !beats(c, winCard, led, 'N'));
  if (isDecl) {
    if (under.length) return under.sort((a, b) => st(b) - st(a))[0];
    return legal.sort((a, b) => st(b) - st(a))[0];
  }
  // Defender: if the declarer is currently winning, stay under him.
  if (trick.seats[wIdx] === game.declarer && under.length) return under.sort((a, b) => st(b) - st(a))[0];
  return legal.sort((a, b) => st(a) - st(b))[0];
}

/** Rule-based Ramsch play. Also used by the trainer to play out sampled deals. */
export function ramschCard(trick: readonly Card[], legal: readonly Card[]): Card {
  const kind: GameKind = 'R';
  if (trick.length === 0) {
    const nonJ = legal.filter((c) => c.rank !== 'J');
    return lowest(nonJ.length ? nonJ : legal, kind);
  }
  const led = effectiveSuit(trick[0], kind);
  let wIdx = 0;
  for (let i = 1; i < trick.length; i++) if (beats(trick[i], trick[wIdx], led, kind)) wIdx = i;
  const winCard = trick[wIdx];
  const under = legal.filter((c) => !beats(c, winCard, led, kind));
  if (under.length) return highestBy(under, (c) => points(c) * 2 + strength(c, kind) * 0.1);
  // Must take the trick: if last, at least get rid of a strong card.
  if (trick.length === 2) return highestBy(legal, (c) => strength(c, kind));
  return lowest(legal, kind);
}

/** Let a bot make whatever decision the game needs from `seat`. */
export function botAct(game: Game, seat: number): void {
  switch (game.phase) {
    case 'bidding':
      return botBidding(game, seat);
    case 'skat':
      return botSkat(game, seat);
    case 'discard':
      return botDiscard(game, seat);
    case 'declare':
      return botDeclare(game, seat);
    case 'kontra':
      return botKontra(game, seat);
    case 're':
      return botRe(game, seat);
    case 'play':
      game.play(seat, botPlay(game, seat));
      return;
    case 'done':
      return;
  }
}
