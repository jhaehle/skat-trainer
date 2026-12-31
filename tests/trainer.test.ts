import { describe, expect, it } from 'vitest';
import { Analysis, Observation, analyzeMoves, observe } from '../src/analysis/analyze';
import { HandRating, rateHand } from '../src/analysis/bidrules';
import { botAct } from '../src/bots/simple';
import { parseCard, parseCards } from '../src/engine/cards';
import { Game } from '../src/engine/game';
import { expectedScore, gradeMove, leadReason, reviewBidding } from '../src/ui/trainer';

const rated = (kind: HandRating['kind'], points: number, value: number, verdict: HandRating['verdict']): HandRating => ({ kind, points, value, verdict, need: kind === 'G' ? 6 : 8.5, parts: [] });

describe('bidding review', () => {
  const estimates = [rated('H', 9.5, 30, 'play'), rated('G', 4, 48, 'pass')];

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
    expect(r.grade).toBe('mistake'); // Grand has only 4 of 6 points
    expect(r.text).toContain('zu hoch gereizt');
  });

  it('accepts correct bidding and correct passing', () => {
    const good = reviewBidding(estimates, [{ seat: 1, text: '30' }, { seat: 0, text: 'passe' }], 1);
    expect(good.grade).toBe('best');
    const weak = [rated('D', 6, 18, 'pass')];
    const pass = reviewBidding(weak, [{ seat: 1, text: 'passe' }], 1);
    expect(pass.passedAt).toBe(18);
    expect(pass.grade).toBe('best');
  });

  // Joerg's hand of 2026-12-31: Mittelhand, went up to 22 with Grün.
  const joerg = rateHand(parseCards('SJ CT CK C9 SA ST SQ S8 HK D8'), false);

  it('calls a close hand a close call, with the reason', () => {
    const upTo = (v: string[]) => reviewBidding(joerg, [...v.flatMap((t) => [{ seat: 0, text: t }, { seat: 2, text: 'ja' }]), { seat: 0, text: 'passe' }], 0);
    const r = upTo(['18', '20', '22']);
    expect(r.grade).toBe('inaccurate');
    expect(r.text).toContain('Grün hat 8 von 8,5 Punkten');
    expect(r.text).toContain('18 sagen geht, bis 22 war zu hoch');
    expect(r.text).toContain('5 Trümpfe = 5 · Trumpf-Ass und -10 = 2 · Eichel 10-König = 1');
    expect(upTo(['18']).grade).toBe('good');
    expect(upTo([]).grade).toBe('best'); // passing at once is fine, too
  });

  it('does not hold 18 with a close hand', () => {
    const r = reviewBidding(joerg, [{ seat: 1, text: '18' }, { seat: 0, text: 'ja' }, { seat: 1, text: 'passe' }], 0);
    expect(r.grade).toBe('inaccurate');
    expect(r.text).toContain('halten nicht');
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
  const graded = (win: number) => gradeMove({ kind: 'R', viewer: 0, samples: 100, joint: [[70, win * 100], [win * 100, win * 100]], moves: [stat('CA', 0.7), stat('C7', win)] }, parseCard('C7'), 1)!;

  it('calls a card a mistake only when the risk rises noticeably', () => {
    expect(graded(0.69).grade).toBe('best');
    expect(graded(0.67).grade).toBe('good');
    expect(graded(0.6).grade).toBe('inaccurate');
    expect(graded(0.5).grade).toBe('mistake');
    expect(graded(0.5).html).toContain('Verlustrisiko 50 %');
    expect(graded(0.5).html).toContain('Eichel-Ass (Verlustrisiko 30 %)');
  });
});

describe('advice against a Grand', () => {
  const stat = (id: string, win: number, samples: number) => ({ card: parseCard(id), win, schneider: 0, schneiderLost: 0, utility: win, samples });

  it('does not call a card worse when the difference is within the noise', () => {
    // 24 deals, one apart: exactly the case that made the small Unter look best.
    const few: Analysis = { kind: 'G', viewer: 0, samples: 24, joint: [[18, 14], [14, 17]], moves: [stat('DJ', 18 / 24, 24), stat('DA', 17 / 24, 24)] };
    const f = gradeMove(few, parseCard('DA'), 1)!;
    expect(f.grade).toBe('good');
    expect(f.html).toContain('gleichwertig mit Schellen-Unter');
    const many: Analysis = { kind: 'G', viewer: 0, samples: 2000, joint: [[1500, 1200], [1200, 1300]], moves: [stat('DA', 0.75, 2000), stat('DJ', 0.65, 2000)] };
    expect(gradeMove(many, parseCard('DJ'), 1)!.grade).toBe('inaccurate');
  });

  it('explains the recommended lead', () => {
    const obs = { kind: 'G', declarer: 2, viewer: 0, hands: [parseCards('DJ DA DK D8 D7 CQ'), null, null], current: { leader: 0, cards: [], seats: [] } } as unknown as Observation;
    const a: Analysis = { kind: 'G', viewer: 0, samples: 2000, joint: [[800, 200], [200, 300]], moves: [stat('D8', 0.4, 2000), stat('DJ', 0.15, 2000)] };
    expect(leadReason(obs, a)).toBe('Lange Farbe Schellen anspielen (4 Karten): Der Spieler muss früh stechen oder abwerfen. Unter behalten, er sticht später noch.');
    expect(leadReason({ ...obs, declarer: 0 }, a)).toBe('');
  });
});
