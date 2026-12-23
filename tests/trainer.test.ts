import { describe, expect, it } from 'vitest';
import { GameEstimate, analyzeMoves, observe } from '../src/analysis/analyze';
import { botAct } from '../src/bots/simple';
import { parseCard } from '../src/engine/cards';
import { Game } from '../src/engine/game';
import { expectedScore, gradeMove, reviewBidding } from '../src/ui/trainer';

const est = (kind: GameEstimate['kind'], win: number, value: number): GameEstimate => ({ kind, win, value, samples: 24 });

describe('bidding review', () => {
  const estimates = [est('H', 0.8, 30), est('G', 0.3, 48)];

  it('flags passing below the playable limit', () => {
    // Seat 1 bids 18, human (seat 0) holds, seat 1 says 20 → no: here seat 1 is the human and passes at 20.
    const log = [
      { seat: 1, text: '18' },
      { seat: 0, text: 'ja' },
      { seat: 1, text: 'passe' },
    ];
    const r = reviewBidding(estimates, log, 1);
    expect(r.passedAt).toBe(20);
    expect(r.limit).toBe(30);
    expect(r.grade).toBe('mistake');
    expect(r.text).toContain('zu früh gepasst');
  });

  it('a responder passing at the bid value counts that value', () => {
    const log = [
      { seat: 1, text: '33' },
      { seat: 0, text: 'passe' },
    ];
    const r = reviewBidding(estimates, log, 0);
    expect(r.passedAt).toBe(33);
    expect(r.grade).toBe('best');
  });

  it('flags overbidding', () => {
    const log = [
      { seat: 1, text: '18' },
      { seat: 0, text: 'ja' },
      { seat: 1, text: '36' },
      { seat: 0, text: 'passe' },
    ];
    const r = reviewBidding(estimates, log, 1);
    expect(r.humanMax).toBe(36);
    expect(r.grade).toBe('mistake'); // Grand only 30 %
    expect(r.text).toContain('zu hoch gereizt');
  });

  it('accepts correct bidding and correct passing', () => {
    const good = reviewBidding(estimates, [{ seat: 1, text: '30' }, { seat: 0, text: 'passe' }], 1);
    expect(good.grade).toBe('best');
    const weak = [est('D', 0.2, 18)];
    const pass = reviewBidding(weak, [{ seat: 1, text: 'passe' }], 1);
    expect(pass.passedAt).toBe(18);
    expect(pass.grade).toBe('best');
  });

  it('expected score uses +V / -2V', () => {
    expect(expectedScore(30, 1)).toBe(30);
    expect(expectedScore(30, 0)).toBe(-60);
    expect(expectedScore(30, 2 / 3)).toBeCloseTo(0);
  });
});

/** Everyone passes, bots play Ramsch until `viewer` holds `cards` cards and must play. */
function ramschAt(seed: number, viewer: number, cards: number): Game | null {
  const g = new Game({ dealer: 2, seed });
  while (g.phase === 'bidding') g.pass(g.actor()!);
  if (g.kind !== 'R') return null;
  while (g.phase !== 'done') {
    if (g.toPlay() === viewer && g.hands[viewer].length === cards) return g;
    botAct(g, g.actor()!);
  }
  return null;
}

describe('Ramsch trainer', () => {
  it('rates every card from the first trick on by the risk of losing', () => {
    const g = ramschAt(1, 0, 10)!;
    const a = analyzeMoves(observe(g, 0)!, { samples: 200, seed: 1 });
    expect(a.kind).toBe('R');
    expect(a.samples).toBe(200);
    expect(a.moves).toHaveLength(g.legalMoves(0).length);
    for (const m of a.moves) {
      expect(m.win).toBeGreaterThanOrEqual(0);
      expect(m.win).toBeLessThanOrEqual(1);
      expect(m.utility).toBe(m.win);
    }
  });

  it('scores a finished deal like the game does, incl. the Skat', () => {
    // Last trick: all cards are known up to who holds what, so compare the
    // forecast with the real result whenever it is certain (0 or 1).
    let checked = 0;
    for (let seed = 1; seed < 80; seed++) {
      const g = ramschAt(seed, 0, 1);
      if (!g) continue;
      const a = analyzeMoves(observe(g, 0)!, { samples: 200, seed });
      while (g.phase !== 'done') botAct(g, g.actor()!);
      const win = a.moves[0].win;
      if (win !== 0 && win !== 1) continue;
      expect(g.record!.ramsch!.losers.includes(0)).toBe(win === 0);
      checked++;
    }
    expect(checked).toBeGreaterThan(20);
  });

  const stat = (id: string, win: number) => ({ card: parseCard(id), win, schneider: null, schneiderLost: null, utility: win, samples: 100 });
  const graded = (win: number) => gradeMove({ kind: 'R', viewer: 0, samples: 100, moves: [stat('CA', 0.7), stat('C7', win)] }, parseCard('C7'), 1)!;

  it('calls a card a mistake only when the risk rises noticeably', () => {
    expect(graded(0.69).grade).toBe('best');
    expect(graded(0.67).grade).toBe('good');
    expect(graded(0.6).grade).toBe('inaccurate');
    expect(graded(0.5).grade).toBe('mistake');
    expect(graded(0.5).html).toContain('Verlustrisiko 50 %');
    expect(graded(0.5).html).toContain('Eichel-Ass (Verlustrisiko 30 %)');
  });
});
