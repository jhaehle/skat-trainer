import { describe, expect, it } from 'vitest';
import { Analysis, Observation, analyzeDiscards, analyzeMoves, differenceError, grandStrength, observe, sampleWorlds, usesPlayouts } from '../src/analysis/analyze';
import { botAct } from '../src/bots/simple';
import { cardId, parseCards, sameCard } from '../src/engine/cards';
import { Game } from '../src/engine/game';
import { effectiveSuit } from '../src/engine/rules';

/** Play bots until seat `viewer` must play a card in a trump game. */
function gameAtDecision(seed: number, viewer: number, minTricks = 0): Game | null {
  const g = new Game({ dealer: 2, seed });
  while (g.phase !== 'done') {
    if (g.phase === 'play' && g.kind !== 'R' && g.toPlay() === viewer && g.tricks.length >= minTricks) return g;
    botAct(g, g.actor()!);
  }
  return null;
}

describe('sampling', () => {
  it('produces worlds consistent with hand sizes, known cards and voids', () => {
    let checked = 0;
    for (let seed = 1; seed < 60 && checked < 10; seed++) {
      const g = gameAtDecision(seed, 0, 4);
      if (!g) continue;
      const obs = observe(g, 0)!;
      const worlds = sampleWorlds(obs, 20, seed);
      expect(worlds.length).toBe(20);
      for (const w of worlds) {
        for (let s = 0; s < 3; s++) expect(w.hands[s].length).toBe(g.hands[s].length);
        expect(w.hands[0]).toEqual(g.hands[0]);
        // Void constraints: a seat that did not follow suit holds none of it.
        for (const t of g.tricks) {
          const led = effectiveSuit(t.cards[0], g.kind!);
          t.cards.forEach((c, i) => {
            if (i > 0 && effectiveSuit(c, g.kind!) !== led) {
              expect(w.hands[t.seats[i]].some((h) => effectiveSuit(h, g.kind!) === led)).toBe(false);
            }
          });
        }
        // No card twice.
        const all = [...w.hands.flat(), ...w.skat];
        all.forEach((c, i) => expect(all.findIndex((x) => sameCard(x, c))).toBe(i));
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(3);
  });
});

describe('move analysis', () => {
  it('evaluates all legal moves at the first trick in reasonable time', () => {
    let done = 0;
    for (let seed = 100; seed < 200 && done < 2; seed++) {
      const g = gameAtDecision(seed, 0, 0);
      if (!g || g.tricks.length > 0) continue;
      const t0 = performance.now();
      const a = analyzeMoves(observe(g, 0)!, { samples: 8 });
      const ms = performance.now() - t0;
      console.log(`${g.kind} decl=${g.declarer} moves=${a.moves.length} ${ms.toFixed(0)}ms`, a.moves.map((m) => `${m.card.suit}${m.card.rank}:${(m.win * 100).toFixed(0)}`).join(' '));
      expect(a.moves.length).toBe(g.legalMoves(0).length);
      for (const m of a.moves) expect(m.win).toBeGreaterThanOrEqual(0);
      done++;
    }
    expect(done).toBeGreaterThan(0);
  }, 120000);

  it('compares discards', () => {
    for (let seed = 300; seed < 400; seed++) {
      const g = new Game({ dealer: 2, seed });
      while (g.phase !== 'discard' && g.phase !== 'done') botAct(g, g.actor()!);
      if (g.phase !== 'discard') continue;
      const twelve = g.hands[g.declarer!].slice();
      const t0 = performance.now();
      const res = analyzeDiscards({ twelve, kind: 'G', declarer: g.declarer!, forehand: g.forehand, target: 61, chosen: [twelve[0], twelve[1]], samples: 8 });
      console.log(`discards: ${res.length} pairs in ${(performance.now() - t0).toFixed(0)}ms`);
      expect(res.length).toBeGreaterThan(0);
      return;
    }
  }, 120000);
});

describe('declarer inference', () => {
  it('rejects hands that could not have bid the game', async () => {
    const { plausibleDeclarer } = await import('../src/analysis/analyze');
    const { parseCards } = await import('../src/engine/cards');
    const weak = parseCards('C7 C8 S7 S8 S9 H7 H8 H9 D7 D8');
    const strong = parseCards('CJ SJ HA HT HK H9 H8 CA SA D7');
    expect(plausibleDeclarer(weak, parseCards('DQ DK'), { kind: 'H', bid: 18, handGame: false })).toBe(false);
    expect(plausibleDeclarer(strong, parseCards('DQ DK'), { kind: 'H', bid: 30, handGame: false })).toBe(true);
    // mit 2 Herz = 30; a bid of 33 is impossible without Schneider
    expect(plausibleDeclarer(strong, parseCards('DQ DK'), { kind: 'H', bid: 33, handGame: false })).toBe(false);
  });
});

describe('sampling robustness', () => {
  it('still returns worlds when the declarer hand looks implausible', async () => {
    const { sampleWorlds } = await import('../src/analysis/analyze');
    const g = new Game({ dealer: 2, seed: 4242 });
    while (g.phase === 'bidding') botAct(g, g.actor()!);
    if (g.phase !== 'skat') return; // nobody played
    const d = g.declarer!;
    g.takeSkat(d);
    g.discard(d, [g.hands[d][0], g.hands[d][1]]);
    // Declare a game the hand cannot support at an absurd bid.
    g.declare(d, { kind: 'D', hand: false, schneiderAnnounced: false, schwarzAnnounced: false, ouvert: false });
    while ((g.phase as string) !== 'play') botAct(g, g.actor()!);
    const viewer = [0, 1, 2].find((s) => s !== d)!;
    const obs = { ...observe(g, viewer)!, bid: 200 };
    expect(sampleWorlds(obs, 10, 1).length).toBe(10);
  });
});

describe('defending against a Grand', () => {
  /** Joerg's hand of 2026-12-24: the trainer used to advise the small Unter. */
  const lead = (hand: string): Observation => ({
    kind: 'G',
    declarer: 2,
    viewer: 0,
    hands: [parseCards(hand), null, null],
    handSizes: [10, 10, 10],
    tricks: [],
    current: { leader: 0, cards: [], seats: [] },
    skat: null,
    target: 61,
    bid: 40,
    handGame: false,
  });
  const obs = lead('DJ CQ ST SK HT H7 DA DK D8 D7');

  it('gives the declarer only hands worth a Grand', () => {
    const worlds = sampleWorlds(obs, 500, 1);
    expect(worlds).toHaveLength(500);
    for (const w of worlds) expect(grandStrength([...w.hands[2], ...w.skat])).toBeGreaterThanOrEqual(5);
  });

  it('still finds deals when the viewer holds most of the strength', () => {
    const worlds = sampleWorlds(lead('CJ SJ DJ CA SA HA CT ST H7 D7'), 24, 1);
    expect(worlds).toHaveLength(24);
  });

  it('recommends the long suit, not the small Unter', () => {
    expect(usesPlayouts(obs)).toBe(true);
    const a = analyzeMoves(obs, { samples: 1000, seed: 1 });
    const win = (id: string) => a.moves.find((m) => cardId(m.card) === id)!.win;
    expect(win('D7')).toBeGreaterThan(win('DJ') + 0.1);
    const best = a.moves.reduce((x, m) => (m.utility > x.utility ? m : x));
    expect(best.card.suit + best.card.rank).toMatch(/^D[78]$/);
  });

  it('keeps known voids when it re-discards for the declarer', () => {
    const o: Observation = {
      ...lead('DJ CQ ST SK HT H7 DK D8 D7'),
      handSizes: [9, 9, 8],
      tricks: [{ cards: parseCards('DA D9 HJ'), seats: [0, 1, 2], winner: 2 }],
      current: { leader: 2, cards: parseCards('CJ'), seats: [2] },
    };
    for (const w of sampleWorlds(o, 100, 1)) {
      expect(w.hands[2].some((c) => c.suit === 'D' && c.rank !== 'J')).toBe(false);
      expect(w.hands[2]).toHaveLength(8);
      expect(w.skat).toHaveLength(2);
    }
  });

  it('measures the sampling error on the same deals', () => {
    const a = { samples: 100, joint: [[60, 50], [50, 50]] } as Analysis;
    expect(differenceError(a, 0, 1)).toBeCloseTo(0.03);
    expect(differenceError(a, 0, 0)).toBe(0);
  });
});
