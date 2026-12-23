// Trainer: analyses the human's decisions and explains better alternatives.
// Covers bidding, game choice + discard, card play (trump games, Null, Ramsch).
import { Analysis, DiscardStat, GameEstimate, MoveStat, observe } from '../analysis/analyze';
import { AnalysisPool, sharedPool } from '../analysis/client';
import { nullDanger, trumpStrength } from '../bots/simple';
import { Card, SUITS, Suit, cardName, sameCard } from '../engine/cards';
import { Game } from '../engine/game';
import { BASE_VALUE, GAME_NAMES, GameKind } from '../engine/rules';
import { BID_VALUES, matadors } from '../engine/scoring';
import { cardSvg } from './cardsvg';

type Kind = Exclude<GameKind, 'R'>;

export type Grade = 'best' | 'good' | 'inaccurate' | 'mistake';

export interface Feedback {
  /** Sort key: -2 bidding, -1.5 discard, -1 game choice, 1..10 tricks. */
  order: number;
  grade: Grade;
  html: string;
}

const GRADE_TEXT: Record<Grade, string> = {
  best: 'Bester Zug',
  good: 'Gut',
  inaccurate: 'Ungenau',
  mistake: 'Fehler',
};

/** Same threshold as the strong computer player, so advice and bots agree. */
export const BID_MIN_WIN = 0.5;
/** Ramsch is analysed exactly from this many cards in hand downwards. */
export const RAMSCH_MAX_CARDS = 8;

const pct = (x: number) => `${Math.round(x * 100)} %`;
const STORAGE = 'skat-trainer.trainer.v1';

function gradeSpan(g: Grade, label = GRADE_TEXT[g]): string {
  const icon = g === 'best' || g === 'good' ? '✓' : g === 'inaccurate' ? '!' : '✗';
  return `<span class="grade g-${g}">${icon} ${label}</span>`;
}

/** Expected Liste score of a game: +V when won, -2V when lost. */
export function expectedScore(value: number, win: number): number {
  return value * (3 * win - 2);
}

export interface BidReview {
  limit: number;
  best: GameEstimate | null;
  humanMax: number;
  passedAt: number | null;
  grade: Grade;
  text: string;
}

/**
 * Compare the human's bidding with the simulated recommendation.
 * `log` is the bidding log, `seat` the human.
 */
export function reviewBidding(estimates: GameEstimate[], log: { seat: number; text: string }[], seat: number): BidReview {
  const playable = estimates.filter((e) => e.win >= BID_MIN_WIN);
  const limit = playable.length ? Math.max(...playable.map((e) => e.value)) : 0;
  const best = playable.length ? playable.filter((e) => e.value === limit).sort((a, b) => b.win - a.win)[0] : null;

  let highest = 0;
  let humanMax = 0;
  let passedAt: number | null = null;
  log.forEach((ev, i) => {
    const n = parseInt(ev.text, 10);
    if (ev.seat === seat) {
      if (!Number.isNaN(n)) humanMax = Math.max(humanMax, n);
      else if (ev.text === 'ja') humanMax = Math.max(humanMax, highest);
      else if (ev.text === 'passe') {
        const prev = log[i - 1];
        const responding = prev !== undefined && prev.seat !== seat && !Number.isNaN(parseInt(prev.text, 10));
        passedAt = responding ? highest : (BID_VALUES.find((v) => v > highest) ?? 18);
      }
    }
    if (!Number.isNaN(n)) highest = n;
  });

  const kindName = (e: GameEstimate) => GAME_NAMES[e.kind];
  let grade: Grade = 'best';
  let text: string;
  if (passedAt !== null && best && limit >= passedAt) {
    grade = best.win >= 0.7 ? 'mistake' : 'inaccurate';
    text = `zu früh gepasst bei ${passedAt}: ${kindName(best)} hatte ${pct(best.win)} Gewinnchance (reizbar bis ${limit})`;
  } else if (humanMax > limit) {
    const reach = estimates.filter((e) => e.value >= humanMax).sort((a, b) => b.win - a.win)[0];
    grade = reach && reach.win >= 0.4 ? 'inaccurate' : 'mistake';
    text =
      `zu hoch gereizt: ${humanMax}, empfohlen ${limit ? `bis ${limit}` : 'passen'}` +
      (reach ? ` (${kindName(reach)} für ${humanMax}: ${pct(reach.win)})` : ` (kein Spiel ist ${humanMax} wert)`);
  } else {
    text = `passt, empfohlen ${limit ? `bis ${limit} (${kindName(best!)}, ${pct(best!.win)})` : 'passen'}`;
  }
  return { limit, best, humanMax, passedAt, grade, text };
}

export class Trainer {
  enabled: boolean;
  showHint = false;
  feedback: Feedback[] = [];
  pendingNotes = 0; // analyses still running for the review
  analysis: Analysis | null = null; // for the current card decision (may be partial)
  analyzing = false;
  bidEstimates: GameEstimate[] | null = null;
  private bidJob: Promise<GameEstimate[] | null> | null = null;
  private bidReviewed = false;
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
    this.pendingNotes = 0;
    this.analysis = null;
    this.showHint = false;
    this.key = '';
    this.jobs.clear();
    this.bidEstimates = null;
    this.bidJob = null;
    this.bidReviewed = false;
  }

  private getPool(): AnalysisPool | null {
    this.pool ??= sharedPool();
    return this.pool;
  }

  private add(f: Feedback): void {
    this.feedback.push(f);
    this.feedback.sort((a, b) => a.order - b.order);
  }

  // ---- Bidding -------------------------------------------------------

  /** Start the hand evaluation as soon as the human sees the cards. */
  onBiddingStart(game: Game, seat: number): void {
    if (!this.enabled || this.bidJob || game.phase !== 'bidding') return;
    const pool = this.getPool();
    if (!pool) return;
    const hand = game.hands[seat].slice();
    const kinds: Kind[] = ([...SUITS, 'G'] as (Suit | 'G')[])
      .map((k) => ({ k, s: trumpStrength(hand, k) }))
      .sort((a, b) => b.s - a.s)
      .filter((x, i) => i === 0 || x.s >= (x.k === 'G' ? 5 : 3))
      .slice(0, 3)
      .map((x) => x.k as Kind);
    if (nullDanger(hand) <= 4) kinds.push('N');
    const gameNo = this.gameNo;
    this.bidJob = pool
      .evaluateHand({ hand, seat, forehand: game.forehand, kinds, samples: 24, timeBudgetMs: 4000, seed: Math.floor(Math.random() * 1e9) })
      .then((e) => {
        if (gameNo !== this.gameNo) return null;
        this.bidEstimates = e.sort((a, b) => b.win - a.win);
        this.render();
        return this.bidEstimates;
      })
      .catch(() => null);
  }

  /** Call once bidding is over: grades the human's bidding. */
  onBiddingDone(game: Game, seat: number): void {
    if (!this.enabled || this.bidReviewed || !this.bidJob) return;
    this.bidReviewed = true;
    this.showHint = false;
    const gameNo = this.gameNo;
    const log = game.bidding.log.slice();
    this.pendingNotes++;
    void this.bidJob.then((est) => {
      if (gameNo !== this.gameNo) return;
      this.pendingNotes--;
      if (est) {
        const r = reviewBidding(est, log, seat);
        this.add({ order: -2, grade: r.grade, html: `${gradeSpan(r.grade, r.grade === 'best' ? 'Gut' : GRADE_TEXT[r.grade])} Reizen: ${r.text}` });
      }
      this.render();
    });
  }

  bidHintHtml(): string {
    if (!this.showHint) return '';
    if (!this.bidEstimates) return '<span class="muted">Trainer bewertet dein Blatt …</span>';
    const rows = this.bidEstimates
      .map((e) => `${GAME_NAMES[e.kind]} ${pct(e.win)}${e.win >= BID_MIN_WIN ? ` · reizbar bis ${e.value}` : ''}`)
      .join(' &nbsp;|&nbsp; ');
    return `<span>Gewinnchance nach Skataufnahme: ${rows}</span>`;
  }

  // ---- Card play -----------------------------------------------------

  private decisionKey(game: Game): string {
    return `${this.gameNo}:${game.tricks.length}:${game.currentTrick?.cards.length ?? 0}`;
  }

  /** Ramsch is only analysed once few enough cards are left. */
  canAnalyzePlay(game: Game, seat: number): boolean {
    if (!game.kind) return false;
    return game.kind !== 'R' || game.hands[seat].length <= RAMSCH_MAX_CARDS;
  }

  /** Call whenever the human is to play: starts the background analysis. */
  onHumanTurn(game: Game, seat: number): void {
    if (!this.enabled || !this.canAnalyzePlay(game, seat)) return;
    const key = this.decisionKey(game);
    if (this.key === key) return;
    this.key = key;
    this.analysis = null;
    const obs = observe(game, seat);
    const pool = this.getPool();
    if (!obs || !pool) return;
    const cardsLeft = game.hands[seat].length;
    const samples = cardsLeft >= 9 ? 24 : cardsLeft >= 6 ? 40 : 60;
    this.analyzing = true;
    const job = pool
      .analyzeMoves(obs, {
        samples,
        timeBudgetMs: game.kind === 'R' ? 5000 : 6000,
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
    const job = this.jobs.get(this.decisionKey(game));
    if (!job) return;
    const trick = game.tricks.length + 1;
    const gameNo = this.gameNo;
    this.showHint = false;
    this.pendingNotes++;
    void job.then((a) => {
      if (gameNo !== this.gameNo) return;
      this.pendingNotes--;
      const fb = a ? gradeMove(a, card, trick) : null;
      if (fb) this.add(fb);
      this.render();
    });
  }

  // ---- Game choice and discard ---------------------------------------

  /** Call after the human declared a game with Skat pickup. */
  onHumanDeclared(game: Game, seat: number): void {
    if (!this.enabled || !game.pickedUpSkat || !game.declaration || !game.kind || game.kind === 'R') return;
    const pool = this.getPool();
    if (!pool) return;
    const chosenKind = game.kind;
    const chosen = [game.discarded[0], game.discarded[1]] as [Card, Card];
    const twelve = [...game.hands[seat], ...chosen];
    const bid = game.bidValue;
    const target = game.declaration.schneiderAnnounced ? 90 : 61;
    const alternatives: Kind[] = ([...SUITS, 'G'] as (Suit | 'G')[])
      .filter((k) => k !== chosenKind)
      .sort((a, b) => trumpStrength(twelve, b) - trumpStrength(twelve, a))
      .slice(0, 2);
    if (chosenKind !== 'N' && bid <= 23 && nullDanger(twelve) <= 4) alternatives.push('N');
    const gameNo = this.gameNo;
    const valueOf = (k: Kind) => (k === 'N' ? 23 : (matadors(twelve, k).count + 1) * BASE_VALUE[k]);
    const run = (kind: Kind) =>
      pool.analyzeDiscards({ twelve, kind, declarer: seat, forehand: game.forehand, target, chosen, samples: 12, maxPairs: 12, timeBudgetMs: 3000 });
    this.pendingNotes++;
    void (async () => {
      try {
        const own = await run(chosenKind);
        const same = (s: DiscardStat) => s.cards.every((c) => chosen.some((x) => sameCard(x, c)));
        const ranked = own.slice().sort((a, b) => b.win - a.win);
        const mine = own.find(same) ?? ranked[0];
        if (gameNo !== this.gameNo) return;
        this.add(discardFeedback(mine, ranked[0], ranked.length));

        // Game choice: compare the best discard of each candidate game.
        const ownEv = valueOf(chosenKind) >= bid ? expectedScore(valueOf(chosenKind), ranked[0].win) : -2 * bid;
        let bestAlt: { kind: Kind; win: number; ev: number } | null = null;
        for (const k of alternatives) {
          const stats = await run(k);
          const top = stats.slice().sort((a, b) => b.win - a.win)[0];
          const v = valueOf(k);
          const ev = v >= bid ? expectedScore(v, top.win) : -2 * bid;
          if (!bestAlt || ev > bestAlt.ev) bestAlt = { kind: k, win: top.win, ev };
        }
        if (gameNo !== this.gameNo) return;
        const margin = Math.max(5, 0.1 * Math.abs(ownEv));
        const name = GAME_NAMES[chosenKind];
        if (bestAlt && bestAlt.ev > ownEv + margin) {
          const g: Grade = bestAlt.ev - ownEv > 3 * margin ? 'mistake' : 'inaccurate';
          this.add({
            order: -1,
            grade: g,
            html: `${gradeSpan(g)} Spielwahl: ${GAME_NAMES[bestAlt.kind]} (${pct(bestAlt.win)}, Erwartung ${fmt(bestAlt.ev)}) statt ${name} (${pct(ranked[0].win)}, Erwartung ${fmt(ownEv)})`,
          });
        } else {
          this.add({ order: -1, grade: 'best', html: `${gradeSpan('best', 'Gut')} Spielwahl: ${name} (${pct(ranked[0].win)}, Erwartung ${fmt(ownEv)})` });
        }
      } catch {
        /* analysis unavailable */
      } finally {
        if (gameNo === this.gameNo) {
          this.pendingNotes--;
          this.render();
        }
      }
    })();
  }

  // ---- Rendering -----------------------------------------------------

  /** Badge for a card in the hand while the hint is visible. */
  badge(card: Card): string {
    if (!this.showHint || !this.analysis) return '';
    const m = this.analysis.moves.find((x) => sameCard(x.card, card));
    if (!m) return '';
    const top = Math.max(...this.analysis.moves.map((x) => x.utility));
    const best = m.utility >= top - (m.points !== null ? 1.5 / 120 : 0.02);
    const label = m.points !== null ? `Ø ${Math.round(m.points)}` : pct(m.win);
    return `<span class="badge ${best ? 'best' : ''}">${label}</span>`;
  }

  /** Line under the table: analysis status or the latest feedback. */
  barHtml(game: Game, isMyTurn: boolean): string {
    if (!this.enabled) return '';
    const parts: string[] = [];
    if (game.phase === 'bidding') {
      const h = this.bidHintHtml();
      if (h) parts.push(h);
    } else {
      const last = this.feedback[this.feedback.length - 1];
      if (last) parts.push(last.html);
      if (isMyTurn && this.analyzing) {
        parts.push(`<span class="muted">Trainer analysiert … ${this.analysis ? `${this.analysis.samples} Verteilungen` : ''}</span>`);
      } else if (isMyTurn && game.kind === 'R' && game.phase === 'play' && !this.canAnalyzePlay(game, 0)) {
        parts.push(`<span class="muted">Ramsch-Analyse ab ${RAMSCH_MAX_CARDS} Karten auf der Hand (vorher zu rechenintensiv)</span>`);
      }
    }
    return parts.length ? `<div class="trainer-bar">${parts.join('<br>')}</div>` : '';
  }

  reviewHtml(): string {
    if (!this.enabled) return '';
    const rows = this.feedback.map((f) => `<li class="g-${f.grade}">${f.html}</li>`).join('');
    const counts = (['mistake', 'inaccurate'] as Grade[])
      .map((g) => `${this.feedback.filter((f) => f.grade === g).length}× ${GRADE_TEXT[g]}`)
      .join(', ');
    const pending = this.pendingNotes > 0 ? '<p class="muted">Weitere Bewertungen werden noch berechnet …</p>' : '';
    if (!rows && !pending) return '';
    return `
      <div class="review">
        <h3>Trainer-Rückblick ${rows ? `<small class="muted">${counts}</small>` : ''}</h3>
        ${rows ? `<ul>${rows}</ul>` : ''}
        ${pending}
        <p class="muted small">Gewinnchance = Anteil zufälliger, zu deinem Wissen passender Kartenverteilungen, in denen deine Partei bei bestem Spiel aller gewinnt. Erwartung = durchschnittliche Listenpunkte (+Wert bei Gewinn, −2× Wert bei Verlust). Ramsch: Ø Augen am Ende, wenn beide Gegner versuchen, dir Augen zuzuschieben.</p>
      </div>`;
  }
}

function fmt(x: number): string {
  const r = Math.round(x);
  return r > 0 ? `+${r}` : String(r);
}

function discardFeedback(mine: DiscardStat, best: DiscardStat, variants: number): Feedback {
  const cards = (s: DiscardStat) => s.cards.map((c) => `<span class="mini">${cardSvg(c)}</span>`).join('');
  const diff = best.win - mine.win;
  const g: Grade = diff <= 0.05 ? 'best' : diff <= 0.15 ? 'inaccurate' : 'mistake';
  const head = `${gradeSpan(g, g === 'best' ? 'Gut' : GRADE_TEXT[g])} Drücken: ${cards(mine)} ${pct(mine.win)}`;
  const tail = g === 'best' ? '' : ` · besser: ${cards(best)} ${pct(best.win)}`;
  return { order: -1.5, grade: g, html: `${head}${tail} <span class="muted">(${variants} Varianten)</span>` };
}

export function gradeMove(a: Analysis, played: Card, trick: number): Feedback | null {
  const ps = a.moves.find((m) => sameCard(m.card, played));
  if (!ps || a.moves.length < 2) return null;
  const ramsch = ps.points !== null;
  const top = Math.max(...a.moves.map((m) => m.utility));
  const tol = ramsch ? 1.5 / 120 : 0.02;
  const best = a.moves.filter((m) => m.utility >= top - tol);
  const diff = top - ps.utility;
  let g: Grade;
  if (best.some((m) => sameCard(m.card, played))) g = 'best';
  else if (ramsch) g = diff * 120 < 2.5 ? 'good' : diff * 120 < 6 ? 'inaccurate' : 'mistake';
  else g = diff < 0.05 ? 'good' : diff < 0.15 ? 'inaccurate' : 'mistake';

  const stat = (m: MoveStat) => (ramsch ? `Ø ${Math.round(m.points!)} Augen` : pct(m.win));
  const head = `${gradeSpan(g)} Stich ${trick}: ${cardName(played)} (${stat(ps)})`;
  if (g === 'best') return { order: trick, grade: g, html: head };
  let note = '';
  const b0 = best[0];
  if (!ramsch && Math.abs(b0.win - ps.win) < 0.03 && ps.schneider !== null && b0.schneider !== null) {
    if (Math.abs((b0.schneider ?? 0) - (ps.schneider ?? 0)) >= 0.1) {
      note = `, Schneider-Chance ${pct(ps.schneider ?? 0)} statt ${pct(b0.schneider ?? 0)}`;
    } else if (Math.abs((b0.schneiderLost ?? 0) - (ps.schneiderLost ?? 0)) >= 0.1) {
      note = `, Spieler schneider: ${pct(ps.schneiderLost ?? 0)} statt ${pct(b0.schneiderLost ?? 0)}`;
    }
  }
  const alt = best
    .slice(0, 3)
    .map((m) => `${cardName(m.card)} (${stat(m)})`)
    .join(' oder ');
  return { order: trick, grade: g, html: `${head}, besser: ${alt}${note}` };
}
