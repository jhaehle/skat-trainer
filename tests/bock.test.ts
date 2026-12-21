import { describe, expect, it } from 'vitest';
import { botAct } from '../src/bots/simple';
import { Session } from '../src/engine/session';

describe('Bock triggers', () => {
  it('Kontra triggers Bock only when the declarer loses', () => {
    const s = new Session({ seed: 1 });
    let won = 0;
    let lost = 0;
    for (let i = 0; i < 3000 && (won < 3 || lost < 3); i++) {
      const g = s.newGame();
      while (g.phase !== 'done') botAct(g, g.actor()!);
      const rec = s.finish(g);
      if (!rec.kontra || rec.re) continue;
      const triggered = rec.bockTriggers.includes('Kontra: Spieler verliert');
      expect(triggered).toBe(!rec.result!.won);
      if (rec.result!.won) won++;
      else lost++;
    }
    expect(won).toBeGreaterThan(0);
    expect(lost).toBeGreaterThan(0);
  });
});
