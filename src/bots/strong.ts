// Strong computer opponents: the same PIMC analysis the trainer uses.
// Bidding and game choice simulate the Skat pickup, card play samples
// consistent card distributions and solves each double-dummy.
import { Analysis, observe, usesPlayouts } from '../analysis/analyze';
import type { AnalysisBackend } from '../analysis/local';
import { Card, SUITS, Suit, sameCard } from '../engine/cards';
import { Game } from '../engine/game';
import { BASE_VALUE, GameKind, isTrump } from '../engine/rules';
import { Declaration, matadors } from '../engine/scoring';
import { botAct, botPlay, botSkat, chooseDiscard, nullDanger, trumpStrength } from './simple';

type Kind = Exclude<GameKind, 'R'>;

interface Plan {
  limit: number;
  /** Value Vorhand would play at 18 when nobody bid. */
  finalLimit: number;
}

interface Choice {
  kind: Kind;
}

const plans = new WeakMap<Game, Map<number, Plan>>();
const choices = new WeakMap<Game, Choice>();

/** Thresholds: win probability needed to bid / to announce Kontra or Re. */
// Double-dummy assumes perfect defence and the bot discards heuristically
// during the estimate, so raw estimates are on the pessimistic side.
const BID_MIN_WIN = 0.5;
// Vorhand when nobody bid: passing means Ramsch (risk of -120), so play more.
const FINAL_MIN_WIN = 0.4;
const KONTRA_MIN_WIN = 0.62;
const RE_MIN_WIN = 0.75;

/**
 * Games worth simulating. Clearly hopeless options are dropped up front,
 * which keeps the bot fast: most hands never need a simulation at all.
 */
function candidateKinds(cards: Card[], withNull: boolean, minStrength = 5): Kind[] {
  const ranked = ([...SUITS, 'G'] as (Suit | 'G')[])
    .map((k) => ({ k, s: trumpStrength(cards, k) }))
    .filter((x) => x.s >= (x.k === 'G' ? minStrength + 2 : minStrength))
    .sort((a, b) => b.s - a.s)
    .slice(0, 2)
    .map((x) => x.k as Kind);
  if (withNull && nullDanger(cards) <= 3) ranked.push('N');
  return ranked;
}

async function plan(game: Game, seat: number, pool: AnalysisBackend): Promise<Plan> {
  let m = plans.get(game);
  if (!m) plans.set(game, (m = new Map()));
  const cached = m.get(seat);
  if (cached) return cached;
  const hand = game.hands[seat];
  const kinds = candidateKinds(hand, true, 4);
  if (kinds.length === 0) {
    const p: Plan = { limit: 0, finalLimit: 0 };
    m.set(seat, p);
    return p;
  }
  const estimates = await pool.evaluateHand({
    hand,
    seat,
    forehand: game.forehand,
    kinds,
    samples: 16,
    timeBudgetMs: 1500,
    seed: Math.floor(Math.random() * 1e9),
  });
  const limitAt = (min: number) => {
    const ok = estimates.filter((e) => e.win >= min);
    return ok.length ? Math.max(...ok.map((e) => e.value)) : 0;
  };
  const p: Plan = { limit: limitAt(BID_MIN_WIN), finalLimit: limitAt(FINAL_MIN_WIN) };
  m.set(seat, p);
  return p;
}

async function strongBidding(game: Game, seat: number, pool: AnalysisBackend): Promise<void> {
  const turn = game.bidding.turn()!;
  const { limit, finalLimit } = await plan(game, seat, pool);
  if (turn.action === 'respond') return limit >= turn.value ? game.hold(seat) : game.pass(seat);
  if (turn.action === 'bid') return limit >= turn.value ? game.bid(seat, turn.value) : game.pass(seat);
  return finalLimit >= 18 ? game.bid(seat) : game.pass(seat);
}

/** Pick game and discard together by expected score. */
async function strongDiscard(game: Game, seat: number, pool: AnalysisBackend): Promise<void> {
  const twelve = game.hands[seat].slice();
  const bid = game.bidValue;
  let best: { kind: Kind; pair: [Card, Card]; ev: number; value: number } | null = null;
  const kinds = candidateKinds(twelve, bid <= 23, 3);
  if (kinds.length === 0) {
    kinds.push((['C', 'S', 'H', 'D', 'G'] as (Suit | 'G')[]).sort((a, b) => trumpStrength(twelve, b) - trumpStrength(twelve, a))[0]);
  }
  for (const kind of kinds) {
    const value = kind === 'N' ? 23 : (matadors(twelve, kind).count + 1) * BASE_VALUE[kind];
    const stats = await pool.analyzeDiscards({
      twelve,
      kind,
      declarer: seat,
      forehand: game.forehand,
      target: 61,
      chosen: chooseDiscard(twelve, kind),
      samples: 12,
      maxPairs: 8,
      timeBudgetMs: 2000,
      seed: Math.floor(Math.random() * 1e9),
    });
    const top = stats.slice().sort((a, b) => b.win - a.win)[0];
    // Overbid games are lost: count them as certain losses at the bid value.
    const ev = value >= bid ? value * (3 * top.win - 2) : -2 * bid;
    if (!best || ev > best.ev) best = { kind, pair: top.cards, ev, value };
  }
  choices.set(game, { kind: best!.kind });
  game.discard(seat, best!.pair);
}

function strongDeclare(game: Game, seat: number): void {
  const c = choices.get(game);
  if (!c) return botAct(game, seat); // Hand game: heuristic choice
  const decl: Declaration = { kind: c.kind, hand: false, schneiderAnnounced: false, schwarzAnnounced: false, ouvert: false };
  game.declare(seat, decl);
}

async function strongKontra(game: Game, seat: number, pool: AnalysisBackend): Promise<void> {
  // Only hands with real defensive strength are worth a simulation.
  const kind = game.kind!;
  const hand = game.hands[seat];
  const trumps = kind === 'N' ? 0 : hand.filter((c) => isTrump(c, kind)).length;
  const aces = hand.filter((c) => c.rank === 'A' && (kind === 'N' || !isTrump(c, kind))).length;
  const candidate = kind === 'N' ? nullDanger(hand) >= 6 : trumps >= 3 && trumps + aces >= 5;
  if (!candidate) return game.sayKontra(seat, false);
  const obs = observe(game, seat);
  const p = obs ? await pool.positionWinChance(obs, 12) : 0;
  game.sayKontra(seat, p >= KONTRA_MIN_WIN);
}

async function strongRe(game: Game, seat: number, pool: AnalysisBackend): Promise<void> {
  const obs = observe(game, seat);
  const p = obs ? await pool.positionWinChance(obs, 12) : 0;
  game.sayRe(seat, p >= RE_MIN_WIN);
}

/** Best card by PIMC; among (near) equal cards the heuristic decides. */
export function pickCard(a: Analysis, heuristic: Card): Card {
  const top = Math.max(...a.moves.map((m) => m.utility));
  const best = a.moves.filter((m) => m.utility >= top - 0.02);
  return best.find((m) => sameCard(m.card, heuristic))?.card ?? best[0].card;
}

async function strongPlay(game: Game, seat: number, pool: AnalysisBackend): Promise<void> {
  const legal = game.legalMoves(seat);
  const obs = observe(game, seat);
  if (legal.length === 1 || !obs) {
    game.play(seat, botPlay(game, seat));
    return;
  }
  const cardsLeft = game.hands[seat].length;
  // Keep the table moving: early tricks are expensive, so fewer samples there.
  // Played-out deals (early Grand defence) are cheap but need large numbers.
  const samples = usesPlayouts(obs) ? 1000 : cardsLeft >= 8 ? 12 : 24;
  const a = await pool.analyzeMoves(obs, { samples, timeBudgetMs: 900, minSamples: 2 });
  game.play(seat, pickCard(a, botPlay(game, seat)));
}

/** Let the strong bot decide; falls back to the simple bot on any error. */
export async function strongAct(game: Game, seat: number, pool: AnalysisBackend): Promise<void> {
  try {
    switch (game.phase) {
      case 'bidding':
        return await strongBidding(game, seat, pool);
      case 'skat':
        return botSkat(game, seat);
      case 'discard':
        return await strongDiscard(game, seat, pool);
      case 'declare':
        return strongDeclare(game, seat);
      case 'kontra':
        return await strongKontra(game, seat, pool);
      case 're':
        return await strongRe(game, seat, pool);
      case 'play':
        if (game.kind === 'R') return botAct(game, seat);
        return await strongPlay(game, seat, pool);
      default:
        return;
    }
  } catch (e) {
    console.warn('Starker Bot: Rückfall auf einfache Regeln', e);
    if (game.actor() === seat) botAct(game, seat);
  }
}
