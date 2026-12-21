// Trainer: analyses the human's decisions and explains better alternatives.
import { Analysis, DiscardStat, MoveStat, observe } from '../analysis/analyze';
import { AnalysisPool } from '../analysis/client';
import { Card, cardName, sameCard } from '../engine/cards';
import { Game } from '../engine/game';
import { cardSvg } from './cardsvg';

export type Grade = 'best' | 'good' | 'inaccurate' | 'mistake';

export interface Feedback {
  trick: number; // 1-based
  played: Card;
  playedStat: MoveStat;
  best: MoveStat[];
  grade: Grade;
  samples: number;
  note: string;
}

export interface DiscardReview {
  chosen: DiscardStat;
  best: DiscardStat;
  ranked: DiscardStat[];
}

const GRADE_TEXT: Record<Grade, string> = {
  best: 'Bester Zug',
  good: 'Gut',
  inaccurate: 'Ungenau',
  mistake: 'Fehler',
};

const pct = (x: number) => `${Math.round(x * 100)} %`;
const STORAGE = 'skat-trainer.trainer.v1';

export class Trainer {
  enabled: boolean;
  showHint = false;
  feedback: Feedback[] = [];
  discard: DiscardReview | 'pending' | null = null;
  analysis: Analysis | null = null; // for the current decision (may be partial)
  analyzing = false;
  private key = '';
  private gameNo = 0;
  private pool: AnalysisPool | null = null;
  private jobs = new Map<string, Promise<Analysis | null>>();

  constructor(private readonly render: () => void) {
    this.enabled = localStorage.getItem(STORAGE) !== 'off';
  }

  toggle(): void {
    this.enabled = !this.enabled;
    localStorage.setItem(STORAGE, this.enabled ? 'on' : 'off');
  }

  newGame(): void {
    this.gameNo++;
    this.feedback = [];
    this.discard = null;
    this.analysis = null;
    this.showHint = false;
    this.key = '';
    this.jobs.clear();
  }

  private getPool(): AnalysisPool | null {
    if (!this.pool && typeof Worker !== 'undefined') this.pool = new AnalysisPool();
    return this.pool;
  }

  private decisionKey(game: Game): string {
    return `${this.gameNo}:${game.tricks.length}:${game.currentTrick?.cards.length ?? 0}`;
  }

  /** Call whenever the human is to play: starts the background analysis. */
  onHumanTurn(game: Game, seat: number): void {
    if (!this.enabled || game.kind === 'R' || game.kind === null) return;
    const key = this.decisionKey(game);
    if (this.key === key) return;
    this.key = key;
    this.analysis = null;
    const obs = observe(game, seat);
    const pool = this.getPool();
    if (!obs || !pool) return;
    // Fewer cards => cheaper solves => more samples.
    const cardsLeft = game.hands[seat].length;
    const samples = cardsLeft >= 9 ? 24 : cardsLeft >= 6 ? 40 : 60;
    this.analyzing = true;
    const job = pool
      .analyzeMoves(obs, {
        samples,
        timeBudgetMs: 6000,
        onProgress: (a) => {
          if (this.key === key) {
            this.analysis = a;
            this.render();
          }
        },
      })
      .then((a) => {
        if (this.key === key) {
          this.analysis = a;
          this.analyzing = false;
          this.render();
        }
        return a;
      })
      .catch(() => {
        if (this.key === key) this.analyzing = false;
        return null;
      });
    this.jobs.set(key, job);
  }

  /** Call right before the human's card is applied. */
  onHumanPlay(game: Game, card: Card): void {
    if (!this.enabled) return;
    const key = this.decisionKey(game);
    const job = this.jobs.get(key);
    if (!job) return;
    const trick = game.tricks.length + 1;
    const gameNo = this.gameNo;
    this.showHint = false;
    void job.then((a) => {
      if (!a || gameNo !== this.gameNo) return;
      const fb = grade(a, card, trick);
      if (fb) {
        this.feedback.push(fb);
        this.feedback.sort((x, y) => x.trick - y.trick);
        this.render();
      }
    });
  }

  /** Call after the human declared a game with Skat pickup. */
  onHumanDeclared(game: Game, seat: number): void {
    if (!this.enabled || !game.pickedUpSkat || !game.declaration || !game.kind || game.kind === 'R') return;
    const pool = this.getPool();
    if (!pool) return;
    const chosen = [game.discarded[0], game.discarded[1]] as [Card, Card];
    const twelve = [...game.hands[seat], ...chosen];
    const gameNo = this.gameNo;
    this.discard = 'pending';
    void pool
      .analyzeDiscards({
        twelve,
        kind: game.kind,
        declarer: seat,
        forehand: game.forehand,
        target: game.declaration.schneiderAnnounced ? 90 : 61,
        chosen,
        samples: 16,
        maxPairs: 16,
      })
      .then((stats) => {
        if (gameNo !== this.gameNo) return;
        const same = (s: DiscardStat) => s.cards.every((c) => chosen.some((x) => sameCard(x, c)));
        const ranked = stats.slice().sort((a, b) => b.win - a.win);
        this.discard = { chosen: stats.find(same)!, best: ranked[0], ranked };
        this.render();
      })
      .catch(() => {
        this.discard = null;
      });
  }

  // ---- Rendering -----------------------------------------------------

  /** Badge for a card in the hand while the hint is visible. */
  badge(card: Card): string {
    if (!this.showHint || !this.analysis) return '';
    const m = this.analysis.moves.find((x) => sameCard(x.card, card));
    if (!m) return '';
    const top = Math.max(...this.analysis.moves.map((x) => x.utility));
    const best = m.utility >= top - 0.02;
    return `<span class="badge ${best ? 'best' : ''}">${pct(m.win)}</span>`;
  }

  /** Line under the table: analysis status or the latest feedback. */
  barHtml(isMyTurn: boolean): string {
    if (!this.enabled) return '';
    const last = this.feedback[this.feedback.length - 1];
    const parts: string[] = [];
    if (last) parts.push(feedbackLine(last));
    if (isMyTurn && this.analyzing) {
      parts.push(`<span class="muted">Trainer analysiert … ${this.analysis ? `${this.analysis.samples} Verteilungen` : ''}</span>`);
    }
    return parts.length ? `<div class="trainer-bar">${parts.join('<br>')}</div>` : '';
  }

  reviewHtml(): string {
    if (!this.enabled) return '';
    const rows = this.feedback.map((f) => `<li class="g-${f.grade}">${feedbackLine(f)}</li>`).join('');
    const counts = (['mistake', 'inaccurate'] as Grade[])
      .map((g) => `${this.feedback.filter((f) => f.grade === g).length}× ${GRADE_TEXT[g]}`)
      .join(', ');
    let discard = '';
    if (this.discard === 'pending') discard = '<p class="muted">Drücken wird noch analysiert …</p>';
    else if (this.discard) {
      const d = this.discard;
      const cards = (s: DiscardStat) => s.cards.map((c) => `<span class="mini">${cardSvg(c)}</span>`).join('');
      const good = d.best.win - d.chosen.win <= 0.05;
      discard = `
        <div class="discard-review ${good ? 'g-best' : 'g-inaccurate'}">
          <b>Drücken:</b> deine Wahl ${cards(d.chosen)} ${pct(d.chosen.win)}
          ${good ? ' · passt' : ` · besser: ${cards(d.best)} ${pct(d.best.win)}`}
          <span class="muted">(${d.ranked.length} Varianten, je ${d.chosen.samples} Verteilungen)</span>
        </div>`;
    }
    if (!rows && !discard) return '';
    return `
      <div class="review">
        <h3>Trainer-Rückblick ${rows ? `<small class="muted">${counts}</small>` : ''}</h3>
        ${discard}
        ${rows ? `<ol>${rows}</ol>` : ''}
        <p class="muted small">Gewinnchance = Anteil zufälliger, zu deinem Wissen passender Kartenverteilungen, in denen deine Partei bei bestem Spiel aller gewinnt.</p>
      </div>`;
  }
}

function grade(a: Analysis, played: Card, trick: number): Feedback | null {
  const ps = a.moves.find((m) => sameCard(m.card, played));
  if (!ps || a.moves.length < 2) return null;
  const top = Math.max(...a.moves.map((m) => m.utility));
  const best = a.moves.filter((m) => m.utility >= top - 0.02);
  const diff = top - ps.utility;
  let g: Grade;
  if (best.some((m) => sameCard(m.card, played))) g = 'best';
  else if (diff < 0.05) g = 'good';
  else if (diff < 0.15) g = 'inaccurate';
  else g = 'mistake';
  // Explain Schneider effects when the win chance itself does not differ.
  let note = '';
  const b0 = best[0];
  if (g !== 'best' && Math.abs(b0.win - ps.win) < 0.03 && ps.schneider !== null && b0.schneider !== null) {
    if (Math.abs((b0.schneider ?? 0) - (ps.schneider ?? 0)) >= 0.1) {
      note = `Schneider-Chance ${pct(ps.schneider ?? 0)} statt ${pct(b0.schneider ?? 0)}`;
    } else if (Math.abs((b0.schneiderLost ?? 0) - (ps.schneiderLost ?? 0)) >= 0.1) {
      note = `Spieler schneider: ${pct(ps.schneiderLost ?? 0)} statt ${pct(b0.schneiderLost ?? 0)}`;
    }
  }
  return { trick, played, playedStat: ps, best, grade: g, samples: a.samples, note };
}

function feedbackLine(f: Feedback): string {
  const icon = f.grade === 'best' ? '✓' : f.grade === 'good' ? '✓' : f.grade === 'inaccurate' ? '!' : '✗';
  const head = `<span class="grade g-${f.grade}">${icon} ${GRADE_TEXT[f.grade]}</span> Stich ${f.trick}: ${cardName(f.played)} (${pct(f.playedStat.win)})`;
  if (f.grade === 'best') return head;
  const alt = f.best
    .slice(0, 3)
    .map((m) => `${cardName(m.card)} (${pct(m.win)})`)
    .join(' oder ');
  return `${head}, besser: ${alt}${f.note ? `, ${f.note}` : ''}`;
}
