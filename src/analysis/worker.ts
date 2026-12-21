// Web Worker entry: runs analyses off the UI thread.
import { chooseDiscard } from '../bots/simple';
import { Analysis, DiscardStat, GameEstimate, Observation, analyzeDiscards, analyzeMoves, evaluateHand, positionWinChance } from './analyze';

export type WorkerRequest =
  | { id: number; type: 'moves'; obs: Observation; samples: number; seed: number; timeBudgetMs: number; minSamples?: number }
  | {
      id: number;
      type: 'discards';
      input: Parameters<typeof analyzeDiscards>[0];
    }
  | { id: number; type: 'position'; obs: Observation; samples: number; seed: number }
  | { id: number; type: 'hand'; input: Omit<Parameters<typeof evaluateHand>[0], 'discard'> };

export type WorkerResponse =
  | { id: number; type: 'progress'; analysis: Analysis }
  | { id: number; type: 'moves'; analysis: Analysis }
  | { id: number; type: 'discards'; stats: DiscardStat[] }
  | { id: number; type: 'position'; win: number }
  | { id: number; type: 'hand'; estimates: GameEstimate[] }
  | { id: number; type: 'error'; message: string };

const post = (m: WorkerResponse) => (self as unknown as Worker).postMessage(m);

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  try {
    if (req.type === 'moves') {
      let last = 0;
      const analysis = analyzeMoves(req.obs, {
        samples: req.samples,
        seed: req.seed,
        timeBudgetMs: req.timeBudgetMs,
        minSamples: req.minSamples,
        onProgress: (a) => {
          const now = Date.now();
          if (now - last > 250) {
            last = now;
            post({ id: req.id, type: 'progress', analysis: a });
          }
        },
      });
      post({ id: req.id, type: 'moves', analysis });
    } else if (req.type === 'discards') {
      post({ id: req.id, type: 'discards', stats: analyzeDiscards(req.input) });
    } else if (req.type === 'position') {
      post({ id: req.id, type: 'position', win: positionWinChance(req.obs, req.samples, req.seed) });
    } else {
      post({ id: req.id, type: 'hand', estimates: evaluateHand({ ...req.input, discard: chooseDiscard }) });
    }
  } catch (e) {
    post({ id: req.id, type: 'error', message: (e as Error).message });
  }
};

