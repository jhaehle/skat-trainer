// PIMC analysis: sample card distributions consistent with what the viewer
// knows, solve each one double-dummy, and average the results per move.
import { PlayView, botPlay, discardScore, ramschCard } from '../bots/simple';
import { Card, cardId, createDeck, createRng, points, sameCard, shuffle, sumPoints } from '../engine/cards';
import { Game } from '../engine/game';
import { BASE_VALUE, GameKind, effectiveSuit, isTrump, legalMoves, strength as strengthOf, trickWinnerIndex } from '../engine/rules';
import { matadors, settleRamsch } from '../engine/scoring';
import { DoubleDummySolver, SolveState, cardIndex, indexCard, maskOf } from './dds';

type TrumpGame = Exclude<GameKind, 'R'>;

/** Everything a player legitimately knows at a decision point. Serializable. */
export interface Observation {
  /** In Ramsch, `declarer` is the viewer (everyone plays for himself). */
  kind: GameKind;
  declarer: number;
  viewer: number;
  /** Known hands (viewer's own, open Ouvert hands); null = unknown. */
  hands: (Card[] | null)[];
  handSizes: number[];
  tricks: { cards: Card[]; seats: number[]; winner: number }[];
  current: { leader: number; cards: Card[]; seats: number[] };
  /** Skat / discarded cards if the viewer knows them. */
  skat: Card[] | null;
  /** Points the declarer must reach (61, or 90 with Schneider announced). */
  target: number;
  /** Bid value and Hand flag, used to infer the declarer's hand. */
  bid: number;
  handGame: boolean;
}

export function observe(game: Game, viewer: number): Observation | null {
  const prePlay = game.phase === 'kontra' || game.phase === 're';
  if ((game.phase !== 'play' && !prePlay) || !game.kind) return null;
  const current = game.currentTrick ?? { leader: game.forehand, cards: [], seats: [] };
  if (game.kind === 'R') {
    if (game.phase !== 'play') return null;
    return {
      kind: 'R',
      declarer: viewer,
      viewer,
      hands: [0, 1, 2].map((s) => (s === viewer ? game.hands[viewer].slice() : null)),
      handSizes: game.hands.map((h) => h.length),
      tricks: game.tricks.map((t) => ({ cards: t.cards.slice(), seats: t.seats.slice(), winner: t.winner })),
      current: { leader: current.leader, cards: current.cards.slice(), seats: current.seats.slice() },
      skat: null,
      target: 0,
      bid: 0,
      handGame: false,
    };
  }
  if (game.declarer === null) return null;
  const hands: (Card[] | null)[] = [null, null, null];
  hands[viewer] = game.hands[viewer].slice();
  if (game.declaration?.ouvert) hands[game.declarer] = game.hands[game.declarer].slice();
  const viewerKnowsSkat = viewer === game.declarer && game.pickedUpSkat;
  return {
    kind: game.kind,
    declarer: game.declarer,
    viewer,
    hands,
    handSizes: game.hands.map((h) => h.length),
    tricks: game.tricks.map((t) => ({ cards: t.cards.slice(), seats: t.seats.slice(), winner: t.winner })),
    current: { leader: current.leader, cards: current.cards.slice(), seats: current.seats.slice() },
    skat: viewerKnowsSkat ? game.discarded.slice() : null,
    target: game.declaration?.schneiderAnnounced ? 90 : 61,
    bid: game.bidValue,
    handGame: !game.pickedUpSkat,
  };
}

export interface World {
  hands: [Card[], Card[], Card[]];
  skat: Card[];
}

/** Effective suits a seat has shown to be void in. */
function voids(obs: Observation): Set<string>[] {
  const v = [new Set<string>(), new Set<string>(), new Set<string>()];
  const scan = (cards: Card[], seats: number[]) => {
    if (cards.length === 0) return;
    const led = effectiveSuit(cards[0], obs.kind);
    for (let i = 1; i < cards.length; i++) {
      if (effectiveSuit(cards[i], obs.kind) !== led) v[seats[i]].add(led);
    }
  };
  for (const t of obs.tricks) scan(t.cards, t.seats);
  scan(obs.current.cards, obs.current.seats);
  return v;
}

export function sampleWorlds(obs: Observation, count: number, seed: number): World[] {
  const rng = createRng(seed);
  const known: Card[] = [];
  for (const h of obs.hands) if (h) known.push(...h);
  for (const t of obs.tricks) known.push(...t.cards);
  known.push(...obs.current.cards);
  if (obs.skat) known.push(...obs.skat);
  const unknown = createDeck().filter((c) => !known.some((k) => sameCard(k, c)));
  const vs = voids(obs);

  // Slots to fill: unknown hands and (maybe) the Skat (index 3).
  const slots: { slot: number; size: number }[] = [];
  for (let s = 0; s < 3; s++) if (!obs.hands[s]) slots.push({ slot: s, size: obs.handSizes[s] });
  if (!obs.skat) slots.push({ slot: 3, size: 2 });
  const total = slots.reduce((a, b) => a + b.size, 0);
  if (total !== unknown.length) throw new Error(`Inkonsistente Beobachtung: ${total} Plätze, ${unknown.length} Karten`);

  const declarerUnknown = !obs.hands[obs.declarer];
  const declarerPlayed = [...obs.tricks, obs.current].flatMap((t) => t.cards.filter((_, i) => t.seats[i] === obs.declarer));
  let budget = Math.max(4000, count * 30); // total attempts across all worlds
  const rediscard = obs.kind === 'G' && declarerUnknown && !obs.skat && !obs.handGame;
  const allowed = (c: Card, slot: number) => slot === 3 || !vs[slot].has(effectiveSuit(c, obs.kind));
  const worlds: World[] = [];
  for (let n = 0; n < count; n++) {
    let assignment: Map<number, Card[]> | null = null;
    let closest: { fill: Map<number, Card[]>; strength: number } | null = null;
    // Unfiltered deals would distort a large sample: rather return fewer.
    if (budget <= 0 && declarerUnknown && worlds.length >= 24) break;
    for (let attempt = 0; attempt < 200 && !assignment; attempt++) {
      const cards = shuffle(unknown, rng);
      // Most constrained cards first.
      cards.sort((a, b) => slots.filter((s) => allowed(a, s.slot)).length - slots.filter((s) => allowed(b, s.slot)).length);
      const fill = new Map<number, Card[]>(slots.map((s) => [s.slot, []]));
      let ok = true;
      for (const c of cards) {
        const open = slots.filter((s) => allowed(c, s.slot) && fill.get(s.slot)!.length < s.size);
        if (open.length === 0) {
          ok = false;
          break;
        }
        // Weight by free capacity so the distribution stays roughly uniform.
        const free = open.map((s) => s.size - fill.get(s.slot)!.length);
        let r = rng() * free.reduce((a, b) => a + b, 0);
        let k = 0;
        while (r >= free[k]) r -= free[k++];
        fill.get(open[k].slot)!.push(c);
      }
      // The filter is a preference, not a hard rule: if the declarer's play
      // contradicts it (bots and humans do misbid), fall back after 100 tries.
      if (ok && rediscard) discardLikeDeclarer(fill, obs.declarer, vs[obs.declarer]);
      if (ok && declarerUnknown && budget > 0 && attempt < 100) {
        // Bayesian shortcut: only keep worlds in which the declarer's cards
        // fit the bid and the announced game.
        budget--;
        const ten = [...declarerPlayed, ...fill.get(obs.declarer)!];
        const skat = obs.skat ?? fill.get(3)!;
        if (!plausibleDeclarer(ten, skat, obs)) {
          ok = false;
          if (obs.kind === 'G') {
            const strength = grandStrength(obs.handGame ? ten : [...ten, ...skat]);
            if (!closest || strength > closest.strength) closest = { fill, strength };
          }
        }
      }
      // Nothing fits (e.g. the viewer holds the aces himself): take the
      // strongest Grand hand seen instead of an arbitrary one.
      if (attempt === 99 && !ok && closest) {
        assignment = closest.fill;
        break;
      }
      if (ok) assignment = fill;
    }
    if (!assignment) continue;
    const hands = [0, 1, 2].map((s) => obs.hands[s]?.slice() ?? assignment!.get(s)!) as [Card[], Card[], Card[]];
    worlds.push({ hands, skat: obs.skat?.slice() ?? assignment.get(3)! });
  }
  return worlds;
}

/** Jacks + aces + tens backed by their ace: the usual yardstick for a Grand. */
export function grandStrength(cards: Card[]): number {
  const aces = cards.filter((c) => c.rank === 'A');
  const tens = cards.filter((c) => c.rank === 'T' && aces.some((a) => a.suit === c.suit));
  return cards.filter((c) => c.rank === 'J').length + aces.length + tens.length;
}

/** Let the sampled Grand declarer discard sensibly instead of at random. */
function discardLikeDeclarer(fill: Map<number, Card[]>, declarer: number, voidIn: Set<string>): void {
  const hand = [...fill.get(declarer)!, ...fill.get(3)!];
  const skat: Card[] = [];
  for (let n = 0; n < 2; n++) {
    // Suits the declarer has shown to be void in can only be in the Skat.
    const forced = hand.filter((c) => voidIn.has(effectiveSuit(c, 'G')));
    const from = forced.length ? forced : hand;
    const away = from.reduce((a, b) => (discardScore(b, hand, 'G') > discardScore(a, hand, 'G') ? b : a));
    skat.push(...hand.splice(hand.indexOf(away), 1));
  }
  fill.set(declarer, hand);
  fill.set(3, skat);
}

/**
 * Would a sensible player with these cards have bid this high and announced
 * this game? Deliberately permissive: it only removes clearly unrealistic
 * declarer hands, which otherwise make the declarer look far too weak.
 */
export function plausibleDeclarer(ten: Card[], skat: Card[], obs: Pick<Observation, 'kind' | 'bid' | 'handGame'>): boolean {
  const kind = obs.kind;
  if (kind === 'R') return true;
  const twelve = [...ten, ...skat];
  if (kind === 'N') {
    // Null: no more than one card above the Ober in a suit without cover.
    const high = ten.filter((c) => c.rank === 'A' || c.rank === 'K').length;
    return high <= 3;
  }
  const value = (matadors(twelve, kind).count + 1 + (obs.handGame ? 1 : 0)) * BASE_VALUE[kind];
  if (value < obs.bid) return false;
  const trumps = ten.filter((c) => isTrump(c, kind));
  const jacks = ten.filter((c) => c.rank === 'J').length;
  const sideAces = ten.filter((c) => c.rank === 'A' && !isTrump(c, kind)).length;
  if (kind === 'G') return jacks >= 1 && grandStrength(obs.handGame ? ten : twelve) >= 5;
  return trumps.length >= 5 && trumps.length + sideAces >= 6;
}

export interface MoveStat {
  card: Card;
  /** Probability (0..1) that the viewer's side wins after this move (Ramsch: does not lose). */
  win: number;
  /** Probability the declarer ends with >= 90 (Schneider). null for Null. */
  schneider: number | null;
  /** Probability the declarer ends with <= 30 (declarer is Schneider). */
  schneiderLost: number | null;
  /** Viewer's utility: win chance with small bonus/malus for Schneider. */
  utility: number;
  samples: number;
}

export interface Analysis {
  kind: GameKind;
  viewer: number;
  moves: MoveStat[];
  samples: number;
  /** joint[i][j]: number of deals in which both move i and move j win. */
  joint: number[][];
}

/**
 * Standard error of the win-chance difference between two moves. All moves are
 * evaluated on the same deals, so only deals where they differ add noise.
 */
export function differenceError(a: Analysis, i: number, j: number): number {
  if (!a.samples) return 1;
  const n = a.samples;
  const differ = (a.joint[i][i] + a.joint[j][j] - 2 * a.joint[i][j]) / n;
  const diff = (a.joint[i][i] - a.joint[j][j]) / n;
  return Math.sqrt(Math.max(0, differ - diff * diff) / n);
}

function addJoint(joint: number[][], won: boolean[]): void {
  won.forEach((x, i) => {
    if (x) won.forEach((y, j) => y && joint[i][j]++);
  });
}

const emptyJoint = (n: number): number[][] => Array.from({ length: n }, () => new Array(n).fill(0));

function declarerPointsSoFar(obs: Observation): number {
  return obs.tricks.filter((t) => t.winner === obs.declarer).reduce((s, t) => s + sumPoints(t.cards), 0);
}

/**
 * Evaluate every legal move of the player to move (the viewer).
 * Calls onProgress after each sampled world.
 */
export function analyzeMoves(
  obs: Observation,
  opts: { samples: number; seed?: number; timeBudgetMs?: number; minSamples?: number; onProgress?: (a: Analysis) => void },
): Analysis {
  const seat = (obs.current.leader + obs.current.cards.length) % 3;
  if (seat !== obs.viewer) throw new Error('Analyse nur für den Spieler am Zug');
  if (obs.kind === 'R') return analyzeRamsch(obs, opts);
  if (usesPlayouts(obs)) return analyzeGrandDefence(obs, opts);
  const kind: TrumpGame = obs.kind;
  const legal = legalMoves(obs.hands[seat]!, obs.current.cards, kind);
  const rep = equivalenceClasses(obs, legal);
  const worlds = sampleWorlds(obs, opts.samples, opts.seed ?? 1);
  const isDecl = seat === obs.declarer;
  const solver = new DoubleDummySolver(kind, obs.declarer);
  const wins = new Array(legal.length).fill(0);
  const schneiders = new Array(legal.length).fill(0);
  const schneiderLost = new Array(legal.length).fill(0);
  const joint = emptyJoint(legal.length);
  const already = declarerPointsSoFar(obs);
  const start = Date.now();
  let used = 0;
  const result = (): Analysis => ({
    kind: obs.kind,
    viewer: obs.viewer,
    samples: used,
    joint,
    moves: legal.map((card, i) => {
      const win = used ? wins[i] / used : 0;
      if (obs.kind === 'N' || !used) return { card, win, schneider: null, schneiderLost: null, utility: win, samples: used };
      const s = schneiders[i] / used;
      const l = schneiderLost[i] / used;
      const utility = win + (isDecl ? 0.25 * (s - l) : 0.25 * (l - s));
      return { card, win, schneider: s, schneiderLost: l, utility, samples: used };
    }),
  });

  for (const w of worlds) {
    const st: SolveState = {
      hands: [maskOf(w.hands[0]), maskOf(w.hands[1]), maskOf(w.hands[2])],
      trickCards: obs.current.cards.map(cardIndex),
      trickSeats: obs.current.seats.slice(),
      leader: obs.current.leader,
    };
    const base = already + sumPoints(w.skat);
    const before = wins.slice();
    legal.forEach((card, i) => {
      if (rep[i] !== i) return; // same result as its representative
      const after = afterMove(st, seat, card, kind, obs.declarer);
      if (obs.kind === 'N') {
        const declTakes = after.immediate > 0 || solver.reaches(after.state, 1);
        const declWins = !declTakes;
        if (declWins === isDecl) wins[i]++;
        return;
      }
      const need = obs.target - base - after.immediate;
      const declWins = need <= 0 || solver.reaches(after.state, need);
      if (declWins === isDecl) wins[i]++;
      // Secondary: Schneider either way (only one extra search per world).
      if (declWins) {
        const sNeed = 90 - base - after.immediate;
        if (sNeed <= 0 || solver.reaches(after.state, sNeed)) schneiders[i]++;
      } else {
        const lNeed = 31 - base - after.immediate;
        if (!(lNeed <= 0 || solver.reaches(after.state, lNeed))) schneiderLost[i]++;
      }
    });
    for (let i = 0; i < legal.length; i++) {
      if (rep[i] !== i) {
        wins[i] = wins[rep[i]];
        schneiders[i] = schneiders[rep[i]];
        schneiderLost[i] = schneiderLost[rep[i]];
      }
    }
    addJoint(joint, wins.map((w, i) => w > before[i]));
    used++;
    opts.onProgress?.(result());
    if (opts.timeBudgetMs && used >= (opts.minSamples ?? 6) && Date.now() - start > opts.timeBudgetMs) break;
  }
  return result();
}

/**
 * Cards that are interchangeable in every possible world: same effective
 * suit, same points, and no unplayed card of that suit ranked between them.
 * Returns for each legal move the index of its representative.
 */
function equivalenceClasses(obs: Observation, legal: Card[]): number[] {
  const played: Card[] = [...obs.tricks.flatMap((t) => t.cards), ...obs.current.cards];
  const unplayed = createDeck().filter((c) => !played.some((p) => sameCard(p, c)));
  const st = (c: Card) => strengthOf(c, obs.kind);
  return legal.map((c, i) => {
    for (let j = 0; j < i; j++) {
      const d = legal[j];
      if (effectiveSuit(c, obs.kind) !== effectiveSuit(d, obs.kind) || points(c) !== points(d)) continue;
      const lo = Math.min(st(c), st(d));
      const hi = Math.max(st(c), st(d));
      const gap = unplayed.some((u) => effectiveSuit(u, obs.kind) === effectiveSuit(c, obs.kind) && st(u) > lo && st(u) < hi && !legal.some((l) => sameCard(l, u)));
      if (!gap) return j;
    }
    return i;
  });
}

/** Apply one move; returns declarer value gained by a completed trick. */
function afterMove(st: SolveState, seat: number, card: Card, kind: TrumpGame, declarer: number): { state: SolveState; immediate: number } {
  const ci = cardIndex(card);
  const hands: [number, number, number] = [st.hands[0], st.hands[1], st.hands[2]];
  hands[seat] = (hands[seat] & ~(1 << ci)) >>> 0;
  const trickCards = [...st.trickCards, ci];
  const trickSeats = [...st.trickSeats, seat];
  if (trickCards.length < 3) return { state: { hands, trickCards, trickSeats, leader: st.leader }, immediate: 0 };
  const cards = trickCards.map(indexCard);
  const w = trickSeats[trickWinnerIndex(cards, kind)];
  const immediate = w !== declarer ? 0 : kind === 'N' ? 1 : sumPoints(cards);
  return { state: { hands, trickCards: [], trickSeats: [], leader: w }, immediate };
}

// ---- Ramsch --------------------------------------------------------------

/**
 * Ramsch: probability of not losing (= not having the most points) per card.
 * Every sampled deal is played to the end once per legal card. All three
 * players then follow the rule-based Ramsch play, i.e. each one avoids points
 * for himself. All cards are compared on the same deals.
 */
function analyzeRamsch(obs: Observation, opts: Parameters<typeof analyzeMoves>[1]): Analysis {
  const legal = legalMoves(obs.hands[obs.viewer]!, obs.current.cards, 'R');
  const worlds = sampleWorlds(obs, opts.samples, opts.seed ?? 1);
  const safe = new Array(legal.length).fill(0);
  const joint = emptyJoint(legal.length);
  const start = Date.now();
  let used = 0;
  const result = (): Analysis => ({
    kind: 'R',
    viewer: obs.viewer,
    samples: used,
    joint,
    moves: legal.map((card, i) => {
      const win = used ? safe[i] / used : 0;
      return { card, win, schneider: null, schneiderLost: null, utility: win, samples: used };
    }),
  });
  for (const w of worlds) {
    const won = legal.map((card) => !settleRamsch(playOutRamsch(obs, w, card)).losers.includes(obs.viewer));
    won.forEach((x, i) => x && safe[i]++);
    addJoint(joint, won);
    used++;
    opts.onProgress?.(result());
    if (opts.timeBudgetMs && used >= (opts.minSamples ?? 6) && Date.now() - start > opts.timeBudgetMs) break;
  }
  return result();
}

/** Final points per seat after the viewer plays `card`; the Skat goes with the last trick. */
function playOutRamsch(obs: Observation, w: World, card: Card): [number, number, number] {
  const pts: [number, number, number] = [0, 0, 0];
  for (const t of obs.tricks) pts[t.winner] += sumPoints(t.cards);
  const hands = w.hands.map((h) => h.slice());
  let leader = obs.current.leader;
  let trick = obs.current.cards.slice();
  let next: Card | null = card;
  while (hands.some((h) => h.length > 0)) {
    const seat = (leader + trick.length) % 3;
    const hand = hands[seat];
    const c: Card = next ?? ramschCard(trick, legalMoves(hand, trick, 'R'));
    next = null;
    hand.splice(hand.findIndex((h) => sameCard(h, c)), 1);
    trick.push(c);
    if (trick.length === 3) {
      leader = (leader + trickWinnerIndex(trick, 'R')) % 3;
      pts[leader] += sumPoints(trick);
      trick = [];
    }
  }
  pts[leader] += sumPoints(w.skat);
  return pts;
}

// ---- Defending against a Grand -------------------------------------------

/**
 * Early in a Grand the defenders know little. Double-dummy play (everyone sees
 * all cards) then misjudges leads, so deals are played out with hidden cards.
 */
export function usesPlayouts(obs: Observation): boolean {
  return obs.kind === 'G' && obs.viewer !== obs.declarer && !obs.hands[obs.declarer] && obs.hands[obs.viewer]!.length >= PLAYOUT_MIN_CARDS;
}
const PLAYOUT_MIN_CARDS = 8;

/** Every sampled deal is played to the end once per legal card by the rule-based players. */
function analyzeGrandDefence(obs: Observation, opts: Parameters<typeof analyzeMoves>[1]): Analysis {
  const legal = legalMoves(obs.hands[obs.viewer]!, obs.current.cards, 'G');
  const worlds = sampleWorlds(obs, opts.samples, opts.seed ?? 1);
  const joint = emptyJoint(legal.length);
  const schneider = new Array(legal.length).fill(0);
  const schneiderLost = new Array(legal.length).fill(0);
  const start = Date.now();
  let used = 0;
  const result = (): Analysis => ({
    kind: 'G',
    viewer: obs.viewer,
    samples: used,
    joint,
    moves: legal.map((card, i) => {
      const n = used || 1;
      const win = joint[i][i] / n;
      const s = schneider[i] / n;
      const l = schneiderLost[i] / n;
      return { card, win, schneider: s, schneiderLost: l, utility: win + 0.25 * (l - s), samples: used };
    }),
  });
  for (const w of worlds) {
    const pts = legal.map((card) => playOutGrand(obs, w, card));
    addJoint(joint, pts.map((p) => p < obs.target));
    pts.forEach((p, i) => {
      if (p >= 90) schneider[i]++;
      if (p <= 30) schneiderLost[i]++;
    });
    used++;
    opts.onProgress?.(result());
    if (opts.timeBudgetMs && used >= (opts.minSamples ?? 6) && Date.now() - start > opts.timeBudgetMs) break;
  }
  return result();
}

/** Declarer's final points after the viewer plays `card`. */
function playOutGrand(obs: Observation, w: World, card: Card): number {
  let declarerPoints = declarerPointsSoFar(obs) + sumPoints(w.skat);
  const hands = w.hands.map((h) => h.slice());
  const tricks = obs.tricks.slice();
  let trick = { leader: obs.current.leader, cards: obs.current.cards.slice(), seats: obs.current.seats.slice() };
  const view: PlayView = {
    kind: 'G',
    declarer: obs.declarer,
    hands,
    tricks,
    discarded: w.skat,
    get currentTrick() {
      return trick;
    },
    legalMoves: (seat) => legalMoves(hands[seat], trick.cards, 'G'),
  };
  let next: Card | null = card;
  while (hands.some((h) => h.length > 0)) {
    const seat = (trick.leader + trick.cards.length) % 3;
    const c: Card = next ?? botPlay(view, seat);
    next = null;
    hands[seat].splice(hands[seat].findIndex((h) => sameCard(h, c)), 1);
    trick.cards.push(c);
    trick.seats.push(seat);
    if (trick.cards.length === 3) {
      const winner = trick.seats[trickWinnerIndex(trick.cards, 'G')];
      if (winner === obs.declarer) declarerPoints += sumPoints(trick.cards);
      tricks.push({ ...trick, winner });
      trick = { leader: winner, cards: [], seats: [] };
    }
  }
  return declarerPoints;
}

// ---- Discard analysis --------------------------------------------------

export interface DiscardStat {
  cards: [Card, Card];
  win: number;
  samples: number;
}

/**
 * Compare discard options for a declarer who picked up the Skat.
 * `twelve` = the 12 cards before discarding. Only plausible pairs are
 * evaluated (no trumps unless needed), sharing the same sampled opponent
 * hands for a fair comparison.
 */
export function analyzeDiscards(input: {
  twelve: Card[];
  kind: TrumpGame;
  declarer: number;
  forehand: number;
  target: number;
  chosen: [Card, Card];
  samples: number;
  seed?: number;
  maxPairs?: number;
  /** Stop adding worlds after this time (at least 3 worlds are always solved). */
  timeBudgetMs?: number;
  /** Evaluate only every count-th pair starting at index (for worker pools). */
  shard?: { index: number; count: number };
}): DiscardStat[] {
  const { twelve, kind, declarer } = input;
  const rng = createRng(input.seed ?? 7);
  const others = createDeck().filter((c) => !twelve.some((t) => sameCard(t, c)));
  const worlds: [Card[], Card[]][] = [];
  for (let n = 0; n < input.samples; n++) {
    const d = shuffle(others, rng);
    worlds.push([d.slice(0, 10), d.slice(10, 20)]);
  }
  const pairs: [Card, Card][] = [];
  for (let i = 0; i < twelve.length; i++) {
    for (let j = i + 1; j < twelve.length; j++) {
      const a = twelve[i];
      const b = twelve[j];
      const trumpCount = (isTrump(a, kind) ? 1 : 0) + (isTrump(b, kind) ? 1 : 0);
      if (kind !== 'N' && trumpCount > 0) continue;
      pairs.push([a, b]);
    }
  }
  const key = (p: [Card, Card]) => [cardId(p[0]), cardId(p[1])].sort().join();
  if (!pairs.some((p) => key(p) === key(input.chosen))) pairs.push(input.chosen);
  // Cheap pre-ranking: keep points in the Skat and shorten suits.
  const pre = (p: [Card, Card]) => {
    const rest = twelve.filter((c) => !p.some((x) => sameCard(x, c)));
    const suitsLeft = new Set(rest.filter((c) => !isTrump(c, kind)).map((c) => c.suit)).size;
    return kind === 'N' ? -p.reduce((s, c) => s + '789TJQKA'.indexOf(c.rank), 0) : -sumPoints(p) + suitsLeft * 6;
  };
  pairs.sort((a, b) => pre(a) - pre(b));
  const limited = pairs.slice(0, input.maxPairs ?? 16);
  if (!limited.some((p) => key(p) === key(input.chosen))) limited.push(input.chosen);

  const mine = input.shard ? limited.filter((_, i) => i % input.shard!.count === input.shard!.index) : limited;
  const solver = new DoubleDummySolver(kind, declarer);
  const opp = [0, 1, 2].filter((s) => s !== declarer);
  const wins = new Array(mine.length).fill(0);
  const start = Date.now();
  let used = 0;
  // Worlds outside, pairs inside: every pair sees the same worlds, so the
  // comparison stays fair even when the time budget cuts the run short.
  for (const [o1, o2] of worlds) {
    mine.forEach((pair, i) => {
      const hands: Card[][] = [[], [], []];
      hands[declarer] = twelve.filter((c) => !pair.some((x) => sameCard(x, c)));
      hands[opp[0]] = o1;
      hands[opp[1]] = o2;
      const st: SolveState = { hands: [maskOf(hands[0]), maskOf(hands[1]), maskOf(hands[2])], trickCards: [], trickSeats: [], leader: input.forehand };
      const won = kind === 'N' ? !solver.reaches(st, 1) : solver.reaches(st, input.target - sumPoints(pair));
      if (won) wins[i]++;
    });
    used++;
    if (input.timeBudgetMs && used >= 3 && Date.now() - start > input.timeBudgetMs) break;
  }
  return mine.map((pair, i) => ({ cards: pair, win: wins[i] / used, samples: used }));
}

// ---- Position value (Kontra / Re) ---------------------------------------

/** Probability that the viewer's side wins from the current position. */
export function positionWinChance(obs: Observation, samples: number, seed = 3): number {
  if (obs.kind === 'R') throw new Error('Kein Kontra im Ramsch');
  const worlds = sampleWorlds(obs, samples, seed);
  if (worlds.length === 0) return 0.5;
  const solver = new DoubleDummySolver(obs.kind, obs.declarer);
  const already = declarerPointsSoFar(obs);
  const isDecl = obs.viewer === obs.declarer;
  let wins = 0;
  for (const w of worlds) {
    const st: SolveState = {
      hands: [maskOf(w.hands[0]), maskOf(w.hands[1]), maskOf(w.hands[2])],
      trickCards: obs.current.cards.map(cardIndex),
      trickSeats: obs.current.seats.slice(),
      leader: obs.current.leader,
    };
    const declWins =
      obs.kind === 'N' ? !solver.reaches(st, 1) : solver.reaches(st, obs.target - already - sumPoints(w.skat));
    if (declWins === isDecl) wins++;
  }
  return wins / worlds.length;
}

// ---- Hand evaluation for bidding ----------------------------------------

export interface GameEstimate {
  kind: TrumpGame;
  /** Probability to win after picking up the Skat and discarding sensibly. */
  win: number;
  /** Game value from the 10 cards alone (what can safely be bid). */
  value: number;
  samples: number;
}

/**
 * Simulate picking up the Skat: random Skat and opponents' hands, discard
 * with the heuristic, then solve double-dummy with Vorhand leading.
 */
export function evaluateHand(input: {
  hand: Card[];
  seat: number;
  forehand: number;
  kinds: TrumpGame[];
  samples: number;
  seed?: number;
  discard: (twelve: Card[], kind: TrumpGame) => [Card, Card];
  timeBudgetMs?: number;
}): GameEstimate[] {
  const rng = createRng(input.seed ?? 11);
  const others = createDeck().filter((c) => !input.hand.some((h) => sameCard(h, c)));
  const opp = [0, 1, 2].filter((s) => s !== input.seat);
  const deals: Card[][] = [];
  for (let n = 0; n < input.samples; n++) deals.push(shuffle(others, rng));
  const budget = input.timeBudgetMs ? input.timeBudgetMs / input.kinds.length : 0;
  return input.kinds.map((kind) => {
    const solver = new DoubleDummySolver(kind, input.seat);
    let wins = 0;
    let used = 0;
    const kindStart = Date.now();
    for (const d of deals) {
      if (budget && used >= 2 && Date.now() - kindStart > budget) break;
      used++;
      const skat = d.slice(0, 2);
      const twelve = [...input.hand, ...skat];
      const away = input.discard(twelve, kind);
      const mine = twelve.filter((c) => !away.some((a) => sameCard(a, c)));
      const hands: Card[][] = [[], [], []];
      hands[input.seat] = mine;
      hands[opp[0]] = d.slice(2, 12);
      hands[opp[1]] = d.slice(12, 22);
      const st: SolveState = { hands: [maskOf(hands[0]), maskOf(hands[1]), maskOf(hands[2])], trickCards: [], trickSeats: [], leader: input.forehand };
      const won = kind === 'N' ? !solver.reaches(st, 1) : solver.reaches(st, 61 - sumPoints(away));
      if (won) wins++;
    }
    const value = kind === 'N' ? 23 : (matadors(input.hand, kind).count + 1) * BASE_VALUE[kind];
    return { kind, win: wins / used, value, samples: used };
  });
}
