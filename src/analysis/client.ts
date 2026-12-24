// Main-thread client: spreads analyses over a small pool of Web Workers.
import type { Analysis, DiscardStat, GameEstimate, MoveStat, Observation, analyzeDiscards, evaluateHand } from './analyze';
import type { WorkerRequest, WorkerResponse } from './worker';

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
type Request = DistributiveOmit<WorkerRequest, 'id'>;

type Pending = {
  onProgress?: (a: Analysis) => void;
  resolve: (r: WorkerResponse) => void;
};

export class AnalysisPool {
  private workers: Worker[] = [];
  private pending = new Map<number, Pending>();
  private nextId = 1;

  constructor(size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1))) {
    for (let i = 0; i < size; i++) {
      const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<WorkerResponse>) => this.onMessage(ev.data);
      this.workers.push(w);
    }
  }

  get size(): number {
    return this.workers.length;
  }

  private onMessage(m: WorkerResponse): void {
    const p = this.pending.get(m.id);
    if (!p) return;
    if (m.type === 'progress') {
      p.onProgress?.(m.analysis);
      return;
    }
    this.pending.delete(m.id);
    p.resolve(m);
  }

  private send(worker: Worker, req: Request, onProgress?: (a: Analysis) => void): Promise<WorkerResponse> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, { resolve, onProgress });
      worker.postMessage({ ...req, id } as WorkerRequest);
    });
  }

  /** Evaluate the viewer's legal moves; samples are split over all workers. */
  async analyzeMoves(obs: Observation, opts: { samples: number; timeBudgetMs: number; minSamples?: number; onProgress?: (a: Analysis) => void }): Promise<Analysis> {
    const n = this.workers.length;
    const per = Math.ceil(opts.samples / n);
    const partial: (Analysis | null)[] = new Array(n).fill(null);
    const emit = () => {
      const merged = merge(partial.filter((a): a is Analysis => a !== null));
      if (merged) opts.onProgress?.(merged);
    };
    const seed = Math.floor(Math.random() * 1e9);
    const results = await Promise.all(
      this.workers.map((w, k) =>
        this.send(w, { type: 'moves', obs, samples: per, seed: seed + k * 7919, timeBudgetMs: opts.timeBudgetMs, minSamples: opts.minSamples }, (a) => {
          partial[k] = a;
          emit();
        }),
      ),
    );
    const done = results.filter((r): r is Extract<WorkerResponse, { type: 'moves' }> => r.type === 'moves').map((r) => r.analysis);
    const merged = merge(done);
    if (!merged) {
      const err = results.find((r) => r.type === 'error');
      throw new Error(err && err.type === 'error' ? err.message : 'Analyse fehlgeschlagen');
    }
    return merged;
  }

  /** Win chance of the viewer's side from the current position (split over workers). */
  async positionWinChance(obs: Observation, samples: number): Promise<number> {
    const per = Math.ceil(samples / this.workers.length);
    const seed = Math.floor(Math.random() * 1e9);
    const res = await Promise.all(this.workers.map((w, k) => this.send(w, { type: 'position', obs, samples: per, seed: seed + k * 31 })));
    const ok = res.filter((r): r is Extract<WorkerResponse, { type: 'position' }> => r.type === 'position');
    if (!ok.length) throw new Error('Analyse fehlgeschlagen');
    return weighted(ok.map((r) => ({ n: per, v: r.win })), (v) => v);
  }

  /** Estimate win chances of candidate games for bidding (split over workers). */
  async evaluateHand(input: Omit<Parameters<typeof evaluateHand>[0], 'discard'>): Promise<GameEstimate[]> {
    const per = Math.ceil(input.samples / this.workers.length);
    const res = await Promise.all(
      this.workers.map((w, k) => this.send(w, { type: 'hand', input: { ...input, samples: per, seed: (input.seed ?? 1) + k * 101 } })),
    );
    const ok = res.filter((r): r is Extract<WorkerResponse, { type: 'hand' }> => r.type === 'hand');
    if (!ok.length) throw new Error('Analyse fehlgeschlagen');
    return ok[0].estimates.map((e, i) => {
      const parts = ok.map((r) => ({ n: r.estimates[i].samples, v: r.estimates[i] }));
      return { ...e, win: weighted(parts, (v) => v.win), samples: parts.reduce((s, p) => s + p.n, 0) };
    });
  }

  /** Discard comparison; candidate pairs are spread over all workers. */
  async analyzeDiscards(input: Parameters<typeof analyzeDiscards>[0]): Promise<DiscardStat[]> {
    const n = this.workers.length;
    const res = await Promise.all(this.workers.map((w, k) => this.send(w, { type: 'discards', input: { ...input, shard: { index: k, count: n } } })));
    const ok = res.filter((r): r is Extract<WorkerResponse, { type: 'discards' }> => r.type === 'discards');
    if (!ok.length) throw new Error('Analyse fehlgeschlagen');
    return ok.flatMap((r) => r.stats);
  }
}

function weighted<T>(parts: { n: number; v: T }[], f: (v: T) => number): number {
  const total = parts.reduce((s, p) => s + p.n, 0);
  return parts.reduce((s, p) => s + f(p.v) * p.n, 0) / total;
}

function merge(parts: Analysis[]): Analysis | null {
  const valid = parts.filter((p) => p.samples > 0);
  if (valid.length === 0) return null;
  const total = valid.reduce((s, p) => s + p.samples, 0);
  const moves: MoveStat[] = valid[0].moves.map((m, i) => {
    const win = valid.reduce((s, p) => s + p.moves[i].win * p.samples, 0) / total;
    const avg = (f: (x: MoveStat) => number) => valid.reduce((s, p) => s + f(p.moves[i]) * p.samples, 0) / total;
    const sch = m.schneider === null ? null : avg((x) => x.schneider ?? 0);
    const lost = m.schneiderLost === null ? null : avg((x) => x.schneiderLost ?? 0);
    return { card: m.card, win, schneider: sch, schneiderLost: lost, utility: avg((x) => x.utility), samples: total };
  });
  const joint = valid[0].joint.map((row, i) => row.map((_, j) => valid.reduce((s, p) => s + p.joint[i][j], 0)));
  return { kind: valid[0].kind, viewer: valid[0].viewer, samples: total, moves, joint };
}

let shared: AnalysisPool | null = null;

/** One worker pool for the whole app (trainer and computer opponents). */
export function sharedPool(): AnalysisPool | null {
  if (!shared && typeof Worker !== 'undefined') shared = new AnalysisPool();
  return shared;
}
