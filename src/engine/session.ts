// A Skat evening: dealer rotation, Bock rounds and the Liste.
import { DEFAULT_RULES, Game, GameRecord, GameRules } from './game';

export interface SessionState {
  dealer: number;
  bockQueue: number; // remaining games to be played as Bock
  records: GameRecord[];
  totals: [number, number, number];
}

export class Session {
  dealer: number;
  bockQueue = 0;
  readonly records: GameRecord[] = [];
  totals: [number, number, number] = [0, 0, 0];
  readonly rules: GameRules;
  private seed: number;

  constructor(opts: { dealer?: number; seed?: number; rules?: GameRules } = {}) {
    this.dealer = opts.dealer ?? 2;
    this.seed = opts.seed ?? Date.now();
    this.rules = opts.rules ?? DEFAULT_RULES;
  }

  newGame(): Game {
    this.seed = (this.seed * 1103515245 + 12345) >>> 0;
    return new Game({ dealer: this.dealer, seed: this.seed, bock: this.bockQueue > 0, rules: this.rules });
  }

  /**
   * Book a finished game. Each Bock trigger adds a full round (one game per
   * dealer, i.e. 3 games); several rounds are played one after another,
   * they do not stack.
   */
  finish(game: Game): GameRecord {
    const rec = game.record;
    if (!rec) throw new Error('Spiel ist noch nicht beendet');
    this.records.push(rec);
    for (let i = 0; i < 3; i++) this.totals[i] += rec.scores[i];
    if (rec.bock) this.bockQueue--;
    this.bockQueue += 3 * rec.bockTriggers.length;
    this.dealer = (this.dealer + 1) % 3;
    return rec;
  }

  toJSON(): SessionState {
    return { dealer: this.dealer, bockQueue: this.bockQueue, records: this.records, totals: this.totals };
  }

  static fromJSON(s: SessionState, rules?: GameRules): Session {
    const session = new Session({ dealer: s.dealer, rules });
    session.bockQueue = s.bockQueue;
    session.records.push(...s.records);
    session.totals = [...s.totals] as [number, number, number];
    return session;
  }
}
