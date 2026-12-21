// PIMC analysis: sample card distributions consistent with what the viewer
// knows, solve each one double-dummy, and average the results per move.
import { Card, cardId, createDeck, createRng, points, sameCard, shuffle, sumPoints } from '../engine/cards';
import { Game } from '../engine/game';
import { BASE_VALUE, GameKind, effectiveSuit, isTrump, legalMoves, strength as strengthOf, trickWinnerIndex } from '../engine/rules';
import { matadors } from '../engine/scoring';
import { DoubleDummySolver, SolveState, cardIndex, indexCard, maskOf } from './dds';

type TrumpGame = Exclude<GameKind, 'R'>;

/** Everything a player legitimately knows at a decision point. Serializable. */
export interface Observation {
  kind: TrumpGame;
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
  if (game.phase !== 'play' || !game.kind || game.kind === 'R' || game.declarer === null || !game.currentTrick) return null;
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
    current: { leader: game.currentTrick.leader, cards: game.currentTrick.cards.slice(), seats: game.currentTrick.seats.slice() },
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
  let budget = 4000; // total attempts across all worlds
  const allowed = (c: Card, slot: number) => slot === 3 || !vs[slot].has(effectiveSuit(c, obs.kind));
  const worlds: World[] = [];
  for (let n = 0; n < count; n++) {
    let assignment: Map<number, Card[]> | null = null;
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
      if (ok && declarerUnknown && budget > 0) {
        // Bayesian shortcut: only keep worlds in which the declarer's cards
        // fit the bid and the announced game.
        budget--;
        const ten = [...declarerPlayed, ...fill.get(obs.declarer)!];
        const skat = obs.skat ?? fill.get(3)!;
        if (!plausibleDeclarer(ten, skat, obs)) ok = false;
      }
      if (ok) assignment = fill;
    }
    if (!assignment) continue;
    const hands = [0, 1, 2].map((s) => obs.hands[s]?.slice() ?? assignment!.get(s)!) as [Card[], Card[], Card[]];
    worlds.push({ hands, skat: obs.skat?.slice() ?? assignment.get(3)! });
  }
  return worlds;
}

/**
 * Would a sensible player with these cards have bid this high and announced
 * this game? Deliberately permissive: it only removes clearly unrealistic
 * declarer hands, which otherwise make the declarer look far too weak.
 */
export function plausibleDeclarer(ten: Card[], skat: Card[], obs: Pick<Observation, 'kind' | 'bid' | 'handGame'>): boolean {
  const kind = obs.kind;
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
  if (kind === 'G') return jacks >= 2 || (jacks >= 1 && sideAces >= 3);
  return trumps.length >= 5 && trumps.length + sideAces >= 6;
}

export interface MoveStat {
  card: Card;
  /** Probability (0..1) that the viewer's side wins after this move. */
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
  viewer: number;
  moves: MoveStat[];
  samples: number;
}

function declarerPointsSoFar(obs: Observation): number {
  return obs.tricks.filter((t) => t.winner === obs.declarer).reduce((s, t) => s + sumPoints(t.cards), 0);
}

/**
 * Evaluate every legal move of the player to move (the viewer).
 * Calls onProgress after each sampled world.
 */
export function analyzeMoves(
  obs: Observation,
  opts: { samples: number; seed?: number; timeBudgetMs?: number; onProgress?: (a: Analysis) => void },
): Analysis {
  const seat = (obs.current.leader + obs.current.cards.length) % 3;
  if (seat !== obs.viewer) throw new Error('Analyse nur für den Spieler am Zug');
  const legal = legalMoves(obs.hands[seat]!, obs.current.cards, obs.kind);
  const rep = equivalenceClasses(obs, legal);
  const worlds = sampleWorlds(obs, opts.samples, opts.seed ?? 1);
  const isDecl = seat === obs.declarer;
  const solver = new DoubleDummySolver(obs.kind, obs.declarer);
  const wins = new Array(legal.length).fill(0);
  const schneiders = new Array(legal.length).fill(0);
  const schneiderLost = new Array(legal.length).fill(0);
  const already = declarerPointsSoFar(obs);
  const start = Date.now();
  let used = 0;
  const result = (): Analysis => ({
    viewer: obs.viewer,
    samples: used,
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
    legal.forEach((card, i) => {
      if (rep[i] !== i) return; // same result as its representative
      const after = afterMove(st, seat, card, obs.kind, obs.declarer);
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
    used++;
    opts.onProgress?.(result());
    if (opts.timeBudgetMs && used >= 6 && Date.now() - start > opts.timeBudgetMs) break;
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

  const solver = new DoubleDummySolver(kind, declarer);
  return limited.map((pair) => {
    const hand = twelve.filter((c) => !pair.some((x) => sameCard(x, c)));
    let wins = 0;
    for (const [o1, o2] of worlds) {
      const hands: Card[][] = [[], [], []];
      hands[declarer] = hand;
      const opp = [0, 1, 2].filter((s) => s !== declarer);
      hands[opp[0]] = o1;
      hands[opp[1]] = o2;
      const st: SolveState = { hands: [maskOf(hands[0]), maskOf(hands[1]), maskOf(hands[2])], trickCards: [], trickSeats: [], leader: input.forehand };
      const won = kind === 'N' ? !solver.reaches(st, 1) : solver.reaches(st, input.target - sumPoints(pair));
      if (won) wins++;
    }
    return { cards: pair, win: wins / worlds.length, samples: worlds.length };
  });
}
