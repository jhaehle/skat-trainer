import { describe, expect, it } from 'vitest';
import { LocalPool } from '../src/analysis/local';
import { botAct } from '../src/bots/simple';
import { pickCard, strongAct } from '../src/bots/strong';
import { parseCard } from '../src/engine/cards';
import { Game } from '../src/engine/game';

describe('strong bot', () => {
  it('plays complete games without rule violations', async () => {
    const pool = new LocalPool();
    for (let i = 0; i < 2; i++) {
      const g = new Game({ dealer: i, seed: 500 + i });
      let guard = 0;
      while (g.phase !== 'done') {
        const a = g.actor()!;
        if (a === 1) await strongAct(g, a, pool);
        else botAct(g, a);
        if (++guard > 200) throw new Error('stuck in ' + g.phase);
      }
      expect(g.record).not.toBeNull();
    }
  }, 300000);

  it('prefers the heuristic card among equally good ones', () => {
    const mk = (id: string, u: number) => ({ card: parseCard(id), win: u, schneider: null, schneiderLost: null, utility: u, samples: 10 });
    const a = { kind: 'G' as const, viewer: 0, samples: 10, joint: [], moves: [mk('HA', 0.8), mk('H7', 0.81), mk('S7', 0.5)] };
    expect(pickCard(a, parseCard('HA'))).toEqual(parseCard('HA'));
    expect(pickCard(a, parseCard('S7'))).toEqual(parseCard('HA'));
  });
});
