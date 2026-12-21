// Web Worker entry: runs analyses off the UI thread.
import { Analysis, DiscardStat, Observation, analyzeDiscards, analyzeMoves } from './analyze';

export type WorkerRequest =
  | { id: number; type: 'moves'; obs: Observation; samples: number; seed: number; timeBudgetMs: number }
  | {
      id: number;
      type: 'discards';
      input: Parameters<typeof analyzeDiscards>[0];
    };

export type WorkerResponse =
  | { id: number; type: 'progress'; analysis: Analysis }
  | { id: number; type: 'moves'; analysis: Analysis }
  | { id: number; type: 'discards'; stats: DiscardStat[] }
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
        onProgress: (a) => {
          const now = Date.now();
          if (now - last > 250) {
            last = now;
            post({ id: req.id, type: 'progress', analysis: a });
          }
        },
      });
      post({ id: req.id, type: 'moves', analysis });
    } else {
      post({ id: req.id, type: 'discards', stats: analyzeDiscards(req.input) });
    }
  } catch (e) {
    post({ id: req.id, type: 'error', message: (e as Error).message });
  }
};

