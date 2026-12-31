import { describe, expect, it } from 'vitest';
import { rateHand, sureJackTricks } from '../src/analysis/bidrules';
import { parseCards } from '../src/engine/cards';

const rate = (cards: string, kind: string, fore = false) => rateHand(parseCards(cards), fore).find((r) => r.kind === kind)!;

describe('bidding rules', () => {
  it('counts sure jack tricks like the examples in the source', () => {
    const cases: [string, number][] = [['CJ', 1], ['CJ SJ', 2], ['SJ HJ', 1], ['SJ HJ DJ', 2], ['HJ DJ', 0], ['CJ HJ DJ', 2], ['SJ', 0]];
    for (const [cards, n] of cases) expect(sureJackTricks(parseCards(cards)), cards).toBe(n);
  });

  it('rates a suit game by points, trump length and side ace', () => {
    const close = 'SJ CT CK C9 SA ST SQ S8 HK D8';
    expect(rate(close, 'S')).toMatchObject({ points: 8, verdict: 'border', value: 22 });
    // Vorhand lifts it to 8.5, but five trumps without a side ace stay a close call.
    expect(rate(close, 'S', true)).toMatchObject({ points: 8.5, verdict: 'border' });
    expect(rate('CJ HA HT HK H9 H8 CA C7 S8 D9', 'H')).toMatchObject({ points: 10, verdict: 'play', value: 20 });
    // Four trumps are too few, however strong the side suits.
    expect(rate('CJ SJ HA HT CA CT SA S8 D8 D7', 'H')).toMatchObject({ verdict: 'pass', note: '4 Trümpfe sind zu wenig' });
  });

  it('rates a Grand by jacks, aces, position and a long suit', () => {
    expect(rate('CJ SJ HA CA SA H7 C8 S9 D8 D7', 'G')).toMatchObject({ points: 5, verdict: 'border' });
    expect(rate('CJ SJ HA CA SA H7 C8 S9 D8 D7', 'G', true)).toMatchObject({ points: 6, verdict: 'play', value: 72 });
    expect(rate('CJ SJ HA HT HK H7 CA S9 D8 D7', 'G')).toMatchObject({ points: 5, verdict: 'border' });
    expect(rate('CJ HA HT HK H7 CA S9 S8 D8 D7', 'G')).toMatchObject({ points: 3, verdict: 'pass' });
  });

  it('counts weak cards for Null', () => {
    expect(rate('C7 C9 CJ S7 S8 SJ SK H7 H8 D7', 'N')).toMatchObject({ points: 0, verdict: 'play' });
    expect(rate('C7 C9 CJ S7 S8 SJ SK H7 HA DA', 'N')).toMatchObject({ points: 2, verdict: 'border' });
  });
});
