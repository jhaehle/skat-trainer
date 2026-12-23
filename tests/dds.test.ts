import { describe, expect, it } from 'vitest';
import { cardIndex, DoubleDummySolver, maskOf } from '../src/analysis/dds';
import { Card, createDeck, createRng, deal, parseCards, shuffle, sumPoints } from '../src/engine/cards';
import { GameKind, legalMoves, trickWinnerIndex } from '../src/engine/rules';

/** Plain minimax without pruning, as a reference. */
function bruteForce(hands: Card[][], leader: number, kind: Exclude<GameKind, 'R'>, decl: number, trick: Card[] = [], seats: number[] = []): number {
  if (trick.length === 0 && hands.every((h) => h.length === 0)) return 0;
  const seat = (leader + trick.length) % 3;
  const isMax = (seat === decl) !== (kind === 'N');
  let best = isMax ? -1 : 1000;
  for (const c of legalMoves(hands[seat], trick, kind)) {
    const nh = hands.map((h) => h.filter((x) => x !== c));
    const t = [...trick, c];
    const s = [...seats, seat];
    let v: number;
    if (t.length === 3) {
      const w = s[trickWinnerIndex(t, kind)];
      const tv = w === decl ? (kind === 'N' ? 1 : sumPoints(t)) : 0;
      v = tv + bruteForce(nh, w, kind, decl);
    } else v = bruteForce(nh, leader, kind, decl, t, s);
    best = isMax ? Math.max(best, v) : Math.min(best, v);
  }
  return best;
}

describe('double-dummy solver', () => {
  it('matches brute force on random 4-card endings', () => {
    const rng = createRng(3);
    const kinds: Exclude<GameKind, 'R'>[] = ['C', 'S', 'H', 'D', 'G', 'N'];
    for (let n = 0; n < 60; n++) {
      const deck = shuffle(createDeck(), rng);
      const hands = [deck.slice(0, 4), deck.slice(4, 8), deck.slice(8, 12)];
      const kind = kinds[n % kinds.length];
      const decl = n % 3;
      const leader = (n * 7) % 3;
      const solver = new DoubleDummySolver(kind, decl);
      const v = solver.solve({ hands: [maskOf(hands[0]), maskOf(hands[1]), maskOf(hands[2])], trickCards: [], trickSeats: [], leader });
      expect(v).toBe(bruteForce(hands, leader, kind, decl));
    }
  });

  it('solves positions with a partial trick', () => {
    const hands = [parseCards('CA C7 HA'), parseCards('CT D7'), parseCards('CK S7')];
    const solver = new DoubleDummySolver('G', 0);
    // Seat 1 led D8, seat 2 followed with D9, seat 0 to play (void in D).
    const v = solver.solve({
      hands: [maskOf(hands[0]), maskOf(hands[1]), maskOf(hands[2])],
      trickCards: [cardIndex({ suit: 'D', rank: '8' }), cardIndex({ suit: 'D', rank: '9' })],
      trickSeats: [1, 2],
      leader: 1,
    });
    const ref = bruteForce(hands, 1, 'G', 0, parseCards('D8 D9'), [1, 2]);
    expect(v).toBe(ref);
  });

  it('null-window test agrees with exact value on 6-card endings', () => {
    const rng = createRng(5);
    for (let n = 0; n < 40; n++) {
      const deck = shuffle(createDeck(), rng);
      const hands = [deck.slice(0, 6), deck.slice(6, 12), deck.slice(12, 18)];
      const kind = (['C', 'G', 'N', 'H'] as const)[n % 4];
      const solver = new DoubleDummySolver(kind, n % 3);
      const st = { hands: [maskOf(hands[0]), maskOf(hands[1]), maskOf(hands[2])] as [number, number, number], trickCards: [], trickSeats: [], leader: 0 };
      const exact = solver.solve(st);
      for (const t of kind === 'N' ? [1, 2] : [20, 31, 45, 61]) {
        expect(new DoubleDummySolver(kind, n % 3).reaches(st, t)).toBe(exact >= t);
      }
    }
  });

  it('decides full deals (>= 61) fast enough', () => {
    const rng = createRng(11);
    let nodes = 0;
    const t0 = performance.now();
    const N = 20;
    for (let n = 0; n < N; n++) {
      const d = deal(shuffle(createDeck(), rng), 0);
      const solver = new DoubleDummySolver(n % 2 ? 'C' : 'G', 0);
      solver.reaches({ hands: [maskOf(d.hands[0]), maskOf(d.hands[1]), maskOf(d.hands[2])], trickCards: [], trickSeats: [], leader: 0 }, 61);
      nodes += solver.nodes;
    }
    const ms = (performance.now() - t0) / N;
    console.log(`threshold solve: ${ms.toFixed(1)} ms, ${(nodes / N).toFixed(0)} nodes avg`);
    expect(ms).toBeLessThan(500);
  }, 60000);
});

/** Paranoid Ramsch reference: viewer minimizes own points, others maximize. */
function bruteRamsch(hands: Card[][], leader: number, viewer: number, skat: number, trick: Card[] = [], seats: number[] = []): number {
  if (trick.length === 0 && hands.every((h) => h.length === 0)) return 0;
  const seat = (leader + trick.length) % 3;
  const isMin = seat === viewer;
  let best = isMin ? 1000 : -1;
  for (const c of legalMoves(hands[seat], trick, 'R')) {
    const nh = hands.map((h) => h.filter((x) => x !== c));
    const t = [...trick, c];
    const s = [...seats, seat];
    let v: number;
    if (t.length === 3) {
      const w = s[trickWinnerIndex(t, 'R')];
      const last = nh.every((h) => h.length === 0);
      const tv = w === viewer ? sumPoints(t) + (last ? skat : 0) : 0;
      v = tv + bruteRamsch(nh, w, viewer, skat);
    } else v = bruteRamsch(nh, leader, viewer, skat, t, s);
    best = isMin ? Math.min(best, v) : Math.max(best, v);
  }
  return best;
}

describe('Ramsch solver', () => {
  it('matches the paranoid brute force incl. Skat on the last trick', () => {
    const rng = createRng(17);
    for (let n = 0; n < 40; n++) {
      const deck = shuffle(createDeck(), rng);
      const hands = [deck.slice(0, 4), deck.slice(4, 8), deck.slice(8, 12)];
      const skat = sumPoints(deck.slice(12, 14));
      const viewer = n % 3;
      const solver = new DoubleDummySolver('R', viewer);
      solver.skatPoints = skat;
      const st = { hands: [maskOf(hands[0]), maskOf(hands[1]), maskOf(hands[2])] as [number, number, number], trickCards: [], trickSeats: [], leader: (n * 5) % 3 };
      expect(solver.value(st)).toBe(bruteRamsch(hands, st.leader, viewer, skat));
    }
  });
});
