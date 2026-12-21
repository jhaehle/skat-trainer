import { describe, expect, it } from 'vitest';
import { createDeck, deal, parseCard, parseCards, sumPoints } from '../src/engine/cards';
import { legalMoves, trickWinnerIndex } from '../src/engine/rules';
import { BID_VALUES, matadors, settleGame, settleRamsch } from '../src/engine/scoring';

const c = parseCard;

describe('cards', () => {
  it('has 32 cards and 120 points', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(32);
    expect(sumPoints(deck)).toBe(120);
  });
  it('deals 10/10/10 + 2', () => {
    const d = deal(createDeck(), 1);
    expect(d.hands.map((h) => h.length)).toEqual([10, 10, 10]);
    expect(d.skat).toHaveLength(2);
  });
});

describe('trick rules', () => {
  it('jacks are trumps and must follow trump', () => {
    const hand = parseCards('CJ HA H7 SA');
    expect(legalMoves(hand, [c('H9')], 'H').map((x) => x.suit + x.rank)).toEqual(['CJ', 'HA', 'H7']);
    // In a Grand a heart lead does not allow the jack as "heart"
    expect(legalMoves(hand, [c('H9')], 'G').map((x) => x.suit + x.rank)).toEqual(['HA', 'H7']);
  });
  it('jack order and trump beats ace', () => {
    expect(trickWinnerIndex(parseCards('DJ CJ SJ'), 'C')).toBe(1);
    expect(trickWinnerIndex(parseCards('SA S7 D7'), 'D')).toBe(2);
    expect(trickWinnerIndex(parseCards('ST SA HA'), 'C')).toBe(1);
  });
  it('null order: ten below jack, no trumps', () => {
    expect(trickWinnerIndex(parseCards('HT HJ H9'), 'N')).toBe(1);
    expect(trickWinnerIndex(parseCards('H7 CJ HA'), 'N')).toBe(2);
  });
  it('ramsch: only jacks are trumps', () => {
    expect(trickWinnerIndex(parseCards('HA DJ H7'), 'R')).toBe(1);
  });
});

describe('bid values', () => {
  it('starts with the usual sequence', () => {
    expect(BID_VALUES.slice(0, 12)).toEqual([18, 20, 22, 23, 24, 27, 30, 33, 35, 36, 40, 44]);
  });
});

describe('matadors', () => {
  it('mit 2 / ohne 3', () => {
    expect(matadors(parseCards('CJ SJ HA'), 'H')).toEqual({ count: 2, with: true });
    expect(matadors(parseCards('DJ HA HT'), 'H')).toEqual({ count: 3, with: false });
    expect(matadors(parseCards('CJ SJ HJ DJ CA CT CK'), 'C')).toEqual({ count: 7, with: true });
    expect(matadors(parseCards('CJ SJ HJ DJ CA'), 'G')).toEqual({ count: 4, with: true });
  });
});

const noMult = { kontra: false, re: false, bock: false };
const plain = { hand: false, schneiderAnnounced: false, schwarzAnnounced: false, ouvert: false };

describe('settleGame', () => {
  const cards = parseCards('CJ SJ C7 C8 C9 CQ CK HA HT SA D7 D8');
  it('Kreuz mit 2 gewonnen = 36', () => {
    const r = settleGame({ kind: 'C', ...plain }, 18, cards, { declarerPoints: 70, declarerTricks: 6, defenderTricks: 4 }, noMult);
    expect(r.won).toBe(true);
    expect(r.score).toBe(36);
  });
  it('lost counts double', () => {
    const r = settleGame({ kind: 'C', ...plain }, 18, cards, { declarerPoints: 60, declarerTricks: 5, defenderTricks: 5 }, noMult);
    expect(r.score).toBe(-72);
  });
  it('schneider adds a level, schwarz another', () => {
    const r = settleGame({ kind: 'C', ...plain }, 18, cards, { declarerPoints: 120, declarerTricks: 10, defenderTricks: 0 }, noMult);
    expect(r.score).toBe(5 * 12);
  });
  it('declarer schneider when losing with 30 or less', () => {
    const r = settleGame({ kind: 'C', ...plain }, 18, cards, { declarerPoints: 30, declarerTricks: 2, defenderTricks: 8 }, noMult);
    expect(r.score).toBe(-2 * 4 * 12);
  });
  it('overbid: lost with the next multiple of the base value', () => {
    const pik = parseCards('CJ HJ S7 S8 S9 SQ SK HA HT CA D7 D8'); // mit 1
    const r = settleGame({ kind: 'S', ...plain }, 36, pik, { declarerPoints: 80, declarerTricks: 7, defenderTricks: 3 }, noMult);
    expect(r.overbid).toBe(true);
    expect(r.score).toBe(-2 * 44);
  });
  it('schneider can save an overbid game', () => {
    const pik = parseCards('CJ HJ S7 S8 S9 SQ SK HA HT CA D7 D8'); // mit 1 => 22, schneider => 33
    const r = settleGame({ kind: 'S', ...plain }, 33, pik, { declarerPoints: 95, declarerTricks: 8, defenderTricks: 2 }, noMult);
    expect(r.won).toBe(true);
    expect(r.score).toBe(33);
  });
  it('Grand ohne 4 Hand = 144', () => {
    const g = parseCards('CA CT HA HT SA ST DA DT C7 H7 S7 D7');
    const r = settleGame({ kind: 'G', ...plain, hand: true }, 18, g, { declarerPoints: 80, declarerTricks: 7, defenderTricks: 3 }, noMult);
    expect(r.score).toBe(144);
  });
  it('announced schneider missed = lost', () => {
    const r = settleGame({ kind: 'C', ...plain, hand: true, schneiderAnnounced: true }, 18, cards, { declarerPoints: 85, declarerTricks: 7, defenderTricks: 3 }, noMult);
    expect(r.won).toBe(false);
    // mit 2, Spiel, Hand, Schneider, angesagt = 6 * 12 = 72
    expect(r.score).toBe(-144);
  });
  it('null values and kontra/re/bock multipliers', () => {
    const r = settleGame({ kind: 'N', ...plain, hand: true, ouvert: true }, 18, cards, { declarerPoints: 0, declarerTricks: 0, defenderTricks: 10 }, { kontra: true, re: true, bock: true });
    expect(r.score).toBe(59 * 8);
    const l = settleGame({ kind: 'N', ...plain }, 18, cards, { declarerPoints: 0, declarerTricks: 1, defenderTricks: 0 }, { kontra: true, re: false, bock: false });
    expect(l.score).toBe(-2 * 23 * 2);
  });
});

describe('ramsch', () => {
  it('most points pays 120, ties both pay', () => {
    expect(settleRamsch([50, 40, 30]).scores).toEqual([-120, 0, 0]);
    expect(settleRamsch([45, 45, 30]).scores).toEqual([-120, -120, 0]);
  });
});
