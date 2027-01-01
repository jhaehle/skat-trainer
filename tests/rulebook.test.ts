import { describe, expect, it } from 'vitest';
import type { Observation } from '../src/analysis/analyze';
import { checkDiscard, checkMoves } from '../src/analysis/rulebook';
import { Card, cardId, parseCard, parseCards } from '../src/engine/cards';
import { GameKind, trickWinnerIndex } from '../src/engine/rules';
import { gradeMove, ruleFeedback } from '../src/ui/trainer';

/** Viewer is always seat 0. Tricks: "leader:card card card". */
function obs(kind: GameKind, declarer: number, hand: string, opts: { trick?: string; tricks?: string[]; skat?: string } = {}): Observation {
  const parse = (t: string) => {
    const [l, cs] = t.split(':');
    const leader = Number(l);
    const cards = parseCards(cs);
    return { leader, cards, seats: cards.map((_, i) => (leader + i) % 3) };
  };
  const cards = parseCards(hand);
  return {
    kind,
    declarer,
    viewer: 0,
    hands: [cards, null, null],
    handSizes: [cards.length, cards.length, cards.length],
    tricks: (opts.tricks ?? []).map(parse).map((t) => ({ cards: t.cards, seats: t.seats, winner: t.seats[trickWinnerIndex(t.cards, kind)] })),
    current: opts.trick ? parse(opts.trick) : { leader: 0, cards: [], seats: [] },
    skat: opts.skat ? parseCards(opts.skat) : null,
    target: 61,
    bid: 18,
    handGame: false,
  };
}
const rules = (o: Observation, card: string) => (checkMoves(o).get(card) ?? []).map((v) => v.rule);
const flagged = (o: Observation) => [...checkMoves(o).keys()].sort();

describe('declarer, suit game', () => {
  it('draws trumps with 5+ trumps including the top', () => {
    const o = obs('H', 0, 'CJ SJ HA HK H8 CA C7 S9 S8 D7', { skat: 'DT ST' });
    expect(rules(o, 'CA')).toEqual(['Trumpf ziehen']);
    expect(rules(o, 'CJ')).toEqual([]);
  });
  it('leaves the choice open with four trumps, without the top, or when luring an ace', () => {
    expect(flagged(obs('H', 0, 'CJ SJ HA HK CA C7 S9 S8 D7 D8', { skat: 'DT ST' }))).toEqual([]);
    expect(flagged(obs('H', 0, 'DJ HA HK H8 H7 CA C7 S9 S8 D7', { skat: 'DT ST' }))).toEqual([]);
    expect(rules(obs('H', 0, 'CJ SJ HA HK H8 CA C7 SK S8 D7', { skat: 'DT ST' }), 'SK')).toEqual([]);
  });
  it('does not lead a long suit with high cards before drawing trumps', () => {
    const o = obs('H', 0, 'DJ HA HK H8 H7 CA CT C7 S8 D7', { skat: 'DT ST' });
    expect(rules(o, 'CA')).toEqual(['Lange Fehlfarbe: erst Trumpf ziehen']);
  });
  it('ruffs with a Jack rather than the ten in Mittelhand', () => {
    const o = obs('H', 0, 'CJ HT H8 C7 C8', { trick: '2:SA', skat: 'DT ST' });
    expect(rules(o, 'HT')).toEqual(['In Mittelhand hoch genug stechen']);
    expect(rules(o, 'CJ')).toEqual([]);
    // Hinterhand: nobody can overruff.
    expect(rules(obs('H', 0, 'CJ HT H8 C7 C8', { trick: '1:SA S7', skat: 'DT ST' }), 'HT')).toEqual([]);
  });
  it('discards cleanly', () => {
    const twelve = parseCards('CJ SJ HA HK H8 H7 CT C7 SK S9 DQ D8');
    const pair = (s: string) => parseCards(s) as [Card, Card];
    expect(checkDiscard(twelve, pair('C7 DQ'), 'H', false).map((v) => v.rule)).toContain('Sauber drücken: keine blanke 10');
    expect(checkDiscard(twelve, pair('CT C7'), 'H', false)).toEqual([]);
    const split = parseCards('CJ SJ HA HK H8 H7 CK C7 SK S9 S8 DQ');
    expect(checkDiscard(split, pair('S8 H7'), 'H', false).map((v) => v.rule)).toEqual(['Sauber drücken: Farbe freimachen']);
    expect(checkDiscard(split, pair('DQ S8'), 'H', false)).toEqual([]);
  });
});

describe('declarer, Grand', () => {
  it('never leads a bare ten while the ace is out', () => {
    expect(rules(obs('G', 0, 'CJ CA CT ST', { skat: 'D7 D8' }), 'ST')).toEqual(['Keine blanke 10 anspielen']);
    expect(rules(obs('G', 0, 'CJ CA CT ST', { skat: 'D7 SA' }), 'ST')).toEqual([]);
  });
  it('keeps the second Jack while the long suit has a gap', () => {
    const tricks = ['0:CJ HJ S7'];
    expect(rules(obs('G', 0, 'SJ CA CK CQ C8 HA', { tricks, skat: 'D7 D8' }), 'SJ')).toEqual(['Unter als Übergang behalten']);
    expect(rules(obs('G', 0, 'SJ CA CT CK CQ HA', { tricks, skat: 'D7 D8' }), 'SJ')).toEqual([]);
  });
});

describe('defenders', () => {
  const hand = 'HJ H7 CK C9 C8 C7 S9 S8 DA D7';
  it('short way long suit, long way short suit (Deutscher Skatverband)', () => {
    const middle = obs('H', 1, hand);
    expect(rules(middle, 'S9')).toEqual(['Kurzer Weg, lange Farbe']);
    expect(rules(middle, 'C7')).toEqual([]);
    const last = obs('H', 2, hand);
    expect(rules(last, 'C7')).toEqual(['Langer Weg, kurze Farbe']);
    expect(rules(last, 'S9')).toEqual([]);
  });
  it('does not lead trumps unless the declarer avoids drawing them', () => {
    expect(rules(obs('H', 1, hand), 'HJ')).toEqual(['Als Gegenspieler kein Trumpf anspielen']);
    expect(rules(obs('H', 1, 'HJ CK C9 C8 S9 S8 DA D7', { tricks: ['1:ST SA SK'] }), 'HJ')).toEqual([]);
  });
  describe('drawing trumps with the highest ones left', () => {
    const rule = ['Als Gegenspieler kein Trumpf anspielen'];
    // Grün is trump, declarer is seat 1. Trick 9, two cards left.
    const drawn = ['1:S9 CJ S7', '1:S8 SJ DJ', '1:SQ C8 SA'];
    it('allows it when at most one other trump stays out', () => {
      // Only S10 and SK are left.
      const o = obs('S', 1, 'HJ HK', { tricks: drawn });
      expect(rules(o, 'HJ')).toEqual([]);
    });
    it('counts several top trumps', () => {
      const tricks = ['1:S9 CJ S7', '1:S8 SJ SA'];
      // SQ, SK, S10 are out: fine with two top trumps, too many for one.
      expect(rules(obs('S', 1, 'HJ DJ HK', { tricks }), 'DJ')).toEqual([]);
      expect(rules(obs('S', 1, 'HJ HK', { tricks: ['1:S9 CJ S7', '1:S8 SJ DJ', '1:C7 C8 SA'] }), 'HJ')).toEqual(rule);
    });
    it('allows it once the partner has shown no trump', () => {
      const own = '0:SA S9 D7';
      expect(rules(obs('S', 1, 'CJ HK H9', { tricks: [own] }), 'CJ')).toEqual([]);
      // The declarer being the one without trump does not count.
      expect(rules(obs('S', 1, 'CJ HK H9', { tricks: ['0:SA D7 S9'] }), 'CJ')).toEqual(rule);
    });
    it('still objects when a higher trump may be out', () => {
      expect(rules(obs('S', 1, 'DJ HK', { tricks: [...drawn.slice(0, 1), '1:S8 SJ SA', '1:SQ SK ST'] }), 'DJ')).toEqual(rule);
    });
  });
  it('Grand: long suit, no Jack, keep A-10-x together', () => {
    const o = obs('G', 2, 'DJ CQ ST SK HT H7 DA DK D8 D7');
    expect(flagged(o)).toEqual(['CQ', 'DJ', 'H7', 'HT', 'SK', 'ST'].sort());
    const keep = obs('G', 2, 'CA CT C7 SK SQ S8 S7 HT H7 D9');
    expect(rules(keep, 'CA')).toEqual(['Ass-10-x nicht auseinanderreißen']);
    expect(rules(keep, 'SK')).toEqual([]);
  });
  it('keeps a fork behind the declarer', () => {
    expect(rules(obs('H', 2, 'CA CQ S9 S8 DK D7'), 'CA')).toEqual(['Gabel hinter dem Alleinspieler halten']);
  });
  it('smears the unguarded ten first, then pictures, never a safe ace', () => {
    const o = obs('H', 2, 'CT DK DA D7', { trick: '1:SA S7' });
    expect(rules(o, 'CT')).toEqual([]);
    expect(rules(o, 'D7')).toEqual(['Richtig schmieren: zuerst die 10']);
    const p = obs('H', 2, 'CK DA C7', { trick: '1:SA S7' });
    expect(rules(p, 'CK')).toEqual([]);
    expect(rules(p, 'DA')).toEqual(['Ass nicht verschenken']);
    expect(rules(p, 'C7')).toEqual(['Richtig schmieren']);
  });
  it('does not overruff the partner', () => {
    const o = obs('H', 2, 'HJ CK C7', { trick: '1:SA S7' });
    expect(rules(o, 'HJ')).toEqual(['Partner nicht unnötig überstechen']);
  });
  it('throws a low card on the declarer\'s trick', () => {
    const o = obs('H', 1, 'CK CT D7', { trick: '1:SA S7' });
    expect(rules(o, 'CT')).toEqual(['Lusche abwerfen']);
    expect(rules(o, 'D7')).toEqual([]);
  });
});

describe('Ramsch', () => {
  it('leads', () => {
    const o = obs('R', 0, 'CJ DJ CA SK S8 S7 HK H9 H8 DQ');
    expect(rules(o, 'CJ')).toEqual(['Nie mit dem Eichel-Unter eröffnen']);
    expect(rules(o, 'CA')).toEqual(['Blanke Volle nie anspielen']);
    expect(rules(o, 'SK')).toEqual(['Von unten nach oben anspielen']);
    expect(rules(o, 'S7')).toEqual([]);
    expect(rules(o, 'DJ')).toEqual([]);
    expect(rules(obs('R', 0, 'DJ S8 S7', { tricks: ['1:CJ HJ SJ'] }), 'DJ')).toEqual(['Kleine Unter früh spielen']);
  });
  it('throws a bare ace or ten when void', () => {
    const o = obs('R', 0, 'CT SK S8 HK H9', { trick: '1:DA' });
    expect(rules(o, 'SK')).toEqual(['Blanke Volle abwerfen']);
    expect(rules(o, 'CT')).toEqual([]);
  });
  it('keeps the last 7 or 8 when a higher card also ducks', () => {
    const o = obs('R', 0, 'SK S9 S7 HK H9', { trick: '1:SA' });
    expect(rules(o, 'S7')).toEqual(['Ausstieg behalten']);
    expect(rules(o, 'SK')).toEqual([]);
    expect(rules(obs('R', 0, 'SK SQ S7 HK H9', { trick: '1:S9' }), 'S7')).toEqual([]);
  });
});

describe('general', () => {
  it('has nothing to say in Null or when every card breaks a rule', () => {
    expect(flagged(obs('N', 1, 'CA CT C7 S9'))).toEqual([]);
    expect(flagged(obs('R', 0, 'CJ CA ST'))).toEqual([]);
  });

  const stat = (id: string, win: number) => ({ card: parseCard(id), win, schneider: null, schneiderLost: null, utility: win, samples: 50 });
  const analysis = (j: number, d: number) => ({ kind: 'G' as const, viewer: 0, samples: 50, joint: [[j * 50, 0], [0, d * 50]], moves: [stat('DJ', j), stat('D8', d)] });
  const broken = new Map([['DJ', [{ rule: 'Im Grand lange Farbe anspielen', why: 'Darum.' }]]]);

  it('puts the violation first even if the calculation likes the card', () => {
    const f = gradeMove(analysis(0.8, 0.5), parseCard('DJ'), 1, broken)!;
    expect(f.violations).toHaveLength(1);
    expect(f.html).toContain('Regelverstoß');
    expect(f.html).toContain('Regelkonform: Schellen-Acht (50 %)');
    expect(f.html).toContain('trotzdem deine Karte vorn');
  });
  it('does not blame a card for keeping the rules, but shows the contradiction', () => {
    const f = gradeMove(analysis(0.8, 0.5), parseCard('D8'), 1, broken)!;
    expect(f.grade).toBe('best');
    expect(f.violations).toBeUndefined();
    expect(f.html).toContain('bricht aber die Regel');
  });
  it('reports a violation without waiting for the calculation', () => {
    expect(ruleFeedback(parseCard('DJ'), 1, broken)!.html).toContain('Im Grand lange Farbe anspielen');
    expect(ruleFeedback(parseCard('D8'), 1, broken)).toBeNull();
    expect(cardId(parseCard('DJ'))).toBe('DJ');
  });
});
