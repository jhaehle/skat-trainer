import { describe, expect, it } from 'vitest';
import { GameEstimate, analyzeMoves, observe } from '../src/analysis/analyze';
import { botAct } from '../src/bots/simple';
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
  it('rates Ramsch moves by expected own points and grades them', () => {
    let checked = 0;
    for (let seed = 1; seed < 30 && checked < 3; seed++) {
      const g = ramschAt(seed, 0, 6);
      if (!g) continue;
      const a = analyzeMoves(observe(g, 0)!, { samples: 8, seed });
      expect(a.moves.length).toBeGreaterThan(0);
      for (const m of a.moves) {
        expect(m.points).not.toBeNull();
        expect(m.points!).toBeGreaterThanOrEqual(0);
        expect(m.points!).toBeLessThanOrEqual(120);
        expect(m.utility).toBeCloseTo(-m.points! / 120, 6);
      }
      if (a.moves.length >= 2) {
        const worst = a.moves.slice().sort((x, y) => x.utility - y.utility)[0];
        const best = a.moves.slice().sort((x, y) => y.utility - x.utility)[0];
        expect(gradeMove(a, best.card, 5)!.grade).toBe('best');
        const fb = gradeMove(a, worst.card, 5)!;
        expect(fb.html).toContain('Augen');
        if (best.points! + 6 < worst.points!) expect(fb.grade).toBe('mistake');
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  }, 60000);
});
