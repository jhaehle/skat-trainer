// Same API as the worker pool, computed synchronously in this thread.
// Used by tests and simulations (Node has no Web Workers).
import { chooseDiscard } from '../bots/simple';
import { Analysis, DiscardStat, GameEstimate, Observation, analyzeDiscards, analyzeMoves, evaluateHand, positionWinChance } from './analyze';

export type AnalysisBackend = Pick<LocalPool, 'analyzeMoves' | 'analyzeDiscards' | 'positionWinChance' | 'evaluateHand'>;

export class LocalPool {
  async analyzeMoves(obs: Observation, opts: { samples: number; timeBudgetMs: number; minSamples?: number; onProgress?: (a: Analysis) => void }): Promise<Analysis> {
    return analyzeMoves(obs, { samples: opts.samples, timeBudgetMs: opts.timeBudgetMs, minSamples: opts.minSamples, onProgress: opts.onProgress, seed: Math.floor(Math.random() * 1e9) });
  }
  async analyzeDiscards(input: Parameters<typeof analyzeDiscards>[0]): Promise<DiscardStat[]> {
    return analyzeDiscards(input);
  }
  async positionWinChance(obs: Observation, samples: number): Promise<number> {
    return positionWinChance(obs, samples, Math.floor(Math.random() * 1e9));
  }
  async evaluateHand(input: Omit<Parameters<typeof evaluateHand>[0], 'discard'>): Promise<GameEstimate[]> {
    return evaluateHand({ ...input, discard: chooseDiscard });
  }
}
