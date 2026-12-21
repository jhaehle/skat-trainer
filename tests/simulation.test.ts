import { describe, expect, it } from 'vitest';
import { botAct } from '../src/bots/simple';
import { sumPoints } from '../src/engine/cards';
import { Session } from '../src/engine/session';

describe('bot simulation', () => {
  it('plays 400 complete games without rule violations', () => {
    const s = new Session({ seed: 42 });
    const kinds: Record<string, number> = {};
    let bockGames = 0;
    for (let i = 0; i < 400; i++) {
      const g = s.newGame();
      let guard = 0;
      while (g.phase !== 'done') {
        botAct(g, g.actor()!);
        if (++guard > 200) throw new Error('stuck in ' + g.phase);
      }
      const rec = s.finish(g);
      kinds[rec.kind] = (kinds[rec.kind] ?? 0) + 1;
      if (rec.bock) bockGames++;
      // All 120 points are accounted for: tricks + Skat/discard.
      if (g.tricks.length === 10) {
        expect(g.trickPoints().reduce((a, b) => a + b, 0) + sumPoints([...g.discarded, ...g.skat])).toBe(120);
      }
    }
    expect(s.records).toHaveLength(400);
    expect(Object.keys(kinds).length).toBeGreaterThan(2);
    expect(bockGames).toBeGreaterThan(0);
    console.log('game kinds', kinds, 'bock games', bockGames, 'totals', s.totals);
  });
});
