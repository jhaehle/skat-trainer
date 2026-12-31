// Trainer: analyses the human's decisions and explains better alternatives.
// Covers bidding, game choice + discard, card play (trump games, Null, Ramsch).
import { Analysis, DiscardStat, MoveStat, Observation, differenceError, observe, usesPlayouts } from '../analysis/analyze';
import { AnalysisPool, sharedPool } from '../analysis/client';
import { HandRating, rateHand } from '../analysis/bidrules';
import { Violation, checkDiscard, checkMoves } from '../analysis/rulebook';
import { nullDanger, trumpStrength } from '../bots/simple';
import { Card, SUITS, SUIT_NAMES, Suit, cardId, cardName, sameCard } from '../engine/cards';
import { Game } from '../engine/game';
import { BASE_VALUE, GAME_NAMES, GameKind } from '../engine/rules';
import { BID_VALUES, matadors } from '../engine/scoring';
import { cardSvg } from './cardsvg';

type Kind = Exclude<GameKind, 'R'>;

export type Grade = 'best' | 'good' | 'inaccurate' | 'mistake';
/** Rules broken per legal card (card id), see rulebook.ts. */
export type Broken = ReadonlyMap<string, Violation[]>;

export interface Feedback {
  /** Sort key: -2 bidding, -1.5 discard, -1 game choice, 1..10 tricks. */
  order: number;
  grade: Grade;
  html: string;
  /** Rules of the collection this decision broke. */
  violations?: Violation[];
}

const GRADE_TEXT: Record<Grade, string> = {
  best: 'Bester Zug',
  good: 'Gut',
  inaccurate: 'Ungenau',
  mistake: 'Fehler',
};

/** Ramsch and early Grand defence: deals are only played out, not solved, so many more fit in the time. */
const PLAYOUT_SAMPLES = 2000;

const pct = (x: number) => `${Math.round(x * 100)} %`;
const STORAGE = 'skat-trainer.trainer.v1';

function gradeSpan(g: Grade, label = GRADE_TEXT[g]): string {
  const icon = g === 'best' || g === 'good' ? '✓' : g === 'inaccurate' ? '!' : '✗';
  return `<span class="grade g-${g}">${icon} ${label}</span>`;
}

/** The broken rules, shown ahead of any calculated number. */
function violationHtml(vs: Violation[]): string {
  return vs.map((v) => `<b>${v.rule}.</b> ${v.why}`).join('<br>');
}

function violationHead(what: string): string {
  return `<span class="grade g-violation">⚠ Regelverstoß</span> ${what}`;
}

/** Expected Liste score of a game: +V when won, -2V when lost. */
export function expectedScore(value: number, win: number): number {
  return value * (3 * win - 2);
}

export interface BidReview {
  /** Highest bid the rules recommend (0 = pass). */
  limit: number;
  humanMax: number;
  passedAt: number | null;
  grade: Grade;
  text: string;
}

const num = (x: number) => String(x).replace('.', ',');

/** Where the game stands by the rule, e.g. "Grün hat 8 von 8,5 Punkten". */
function standing(r: HandRating): string {
  if (r.kind === 'N') return r.points === 0 ? 'Null ohne schwache Karte' : `Null mit ${r.points} schwachen ${r.points === 1 ? 'Karte' : 'Karten'}`;
  return `${GAME_NAMES[r.kind]} hat ${num(r.points)} von ${num(r.need)} Punkten`;
}

const breakdown = (r: HandRating) => [...r.parts, ...(r.note ? [`Aber: ${r.note}`] : [])].join(' · ');

/** In a borderline suit game one may open with 18, but not go on. */
const borderLimit = (r: HandRating) => (r.kind === 'N' || r.kind === 'G' ? r.value : 18);

/**
 * Judge the human's bidding by the rules of thumb for their own ten cards.
 * `log` is the bidding log, `seat` the human.
 */
export function reviewBidding(ratings: HandRating[], log: { seat: number; text: string }[], seat: number): BidReview {
  const playable = ratings.filter((r) => r.verdict === 'play').sort((a, b) => b.value - a.value);
  const border = ratings.filter((r) => r.verdict === 'border').sort((a, b) => borderLimit(b) - borderLimit(a));
  const limit = playable[0]?.value ?? 0;

  let highest = 0;
  let humanMax = 0;
  let held = false; // said "ja" to the highest value they went to
  let passedAt: number | null = null;
  log.forEach((ev, i) => {
    const n = parseInt(ev.text, 10);
    if (ev.seat === seat) {
      if (!Number.isNaN(n)) {
        humanMax = n;
        held = false;
      } else if (ev.text === 'ja') {
        humanMax = highest;
        held = true;
      } else if (ev.text === 'passe') {
        const prev = log[i - 1];
        const responding = prev !== undefined && prev.seat !== seat && !Number.isNaN(parseInt(prev.text, 10));
        passedAt = responding ? highest : (BID_VALUES.find((v) => v > highest) ?? 18);
      }
    }
    if (!Number.isNaN(n)) highest = n;
  });

  const done = (grade: Grade, text: string, r?: HandRating): BidReview => {
    const detail = r ? breakdown(r) : '';
    return { limit, humanMax, passedAt, grade, text: detail ? `${text}<br><span class="muted">${detail}</span>` : text };
  };

  if (passedAt !== null && limit >= passedAt) {
    // The best supported game among those worth the value at which we passed.
    const r = playable.filter((x) => x.value >= passedAt!).reduce((a, b) => (lead(b) > lead(a) ? b : a));
    return done(lead(r) >= 0.5 ? 'mistake' : 'inaccurate', `zu früh gepasst bei ${passedAt}. ${standing(r)}, reizbar bis ${r.value}.`, r);
  }
  if (humanMax > limit) {
    const covers = border.find((r) => borderLimit(r) >= humanMax && (r.kind === 'N' || r.kind === 'G' || !held));
    if (covers) return done('good', `Grenzfall. ${standing(covers)}. ${humanMax} ist vertretbar, Passen auch.`, covers);
    const close = border.find((r) => r.value >= humanMax);
    if (close) {
      const advice = limit ? `Empfohlen bis ${limit}.` : held && humanMax === 18 ? '18 sagen geht, halten nicht.' : `18 sagen geht, bis ${humanMax} war zu hoch.`;
      return done('inaccurate', `Grenzfall. ${standing(close)}. ${advice}`, close);
    }
    if (limit) return done('mistake', `zu hoch gereizt: ${humanMax}. ${standing(playable[0])}, reizbar nur bis ${limit}.`, playable[0]);
    const r = ratings.filter((x) => x.value >= humanMax)[0];
    return done('mistake', r ? `zu hoch gereizt: ${humanMax}, empfohlen passen. ${standing(r)}.` : `zu hoch gereizt: ${humanMax}, kein Spiel ist das wert.`, r);
  }
  if (limit) return done('best', `passt. ${standing(playable[0])}, reizbar bis ${limit}.`, playable[0]);
  const top = border[0] ?? ratings[0];
  return done('best', border.length ? `passt. ${standing(top)}, ein Grenzfall.` : `passt. Kein Spiel erreicht die nötigen Punkte (${standing(top)}).`, top);
}

/** How far a game is above what the rule asks for. */
const lead = (r: HandRating) => (r.kind === 'N' ? r.need - r.points : r.points - r.need);

export class Trainer {
  enabled: boolean;
  showHint = false;
  feedback: Feedback[] = [];
  pendingNotes = 0; // analyses still running for the review
  analysis: Analysis | null = null; // for the current card decision (may be partial)
  analyzing = false;
  private obs: Observation | null = null; // what `analysis` is based on
  private ratings: HandRating[] | null = null; // the human's ten cards, by the bidding rules
  private bidReviewed = false;
  private broken: Broken = new Map(); // for the current card decision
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
    this.broken = new Map();
    this.showHint = false;
    this.key = '';
    this.jobs.clear();
    this.ratings = null;
    this.bidReviewed = false;
  }

  private getPool(): AnalysisPool | null {
    this.pool ??= sharedPool();
    return this.pool;
  }

  /** Add feedback; replaces the preliminary entry when `old` is given. */
  private add(f: Feedback, old?: Feedback): void {
    if (old) this.feedback = this.feedback.filter((x) => x !== old);
    this.feedback.push(f);
    this.feedback.sort((a, b) => a.order - b.order);
  }

  // ---- Bidding -------------------------------------------------------

  /** Rate the hand as soon as the human sees the cards. */
  onBiddingStart(game: Game, seat: number): void {
    if (!this.enabled || this.ratings || game.phase !== 'bidding') return;
    this.ratings = rateHand(game.hands[seat], seat === game.forehand);
  }

  /** Call once bidding is over: grades the human's bidding. */
  onBiddingDone(game: Game, seat: number): void {
    if (!this.enabled || this.bidReviewed || !this.ratings) return;
    this.bidReviewed = true;
    this.showHint = false;
    const r = reviewBidding(this.ratings, game.bidding.log, seat);
    this.add({ order: -2, grade: r.grade, html: `${gradeSpan(r.grade, r.grade === 'best' ? 'Gut' : GRADE_TEXT[r.grade])} Reizen: ${r.text}` });
  }

  bidHintHtml(): string {
    if (!this.showHint || !this.ratings) return '';
    const shown = this.ratings.filter((r) => r.verdict !== 'pass').slice(0, 3);
    if (!shown.length) shown.push(this.ratings[0]);
    return shown
      .map((r) => {
        const advice =
          r.verdict === 'play'
            ? `reizbar bis ${r.value}`
            : r.verdict === 'pass'
              ? 'passen'
              : r.kind === 'N' || r.kind === 'G'
                ? `Grenzfall, vertretbar bis ${r.value}`
                : 'Grenzfall, 18 sagen geht, halten nicht';
        const detail = breakdown(r);
        return `<span><b>${standing(r)}</b>: ${advice}${detail ? ` <span class="muted">(${detail})</span>` : ''}</span>`;
      })
      .join('<br>');
  }

  // ---- Card play -----------------------------------------------------

  private decisionKey(game: Game): string {
    return `${this.gameNo}:${game.tricks.length}:${game.currentTrick?.cards.length ?? 0}`;
  }

  /** Call whenever the human is to play: starts the background analysis. */
  onHumanTurn(game: Game, seat: number): void {
    if (!this.enabled || !game.kind) return;
    const key = this.decisionKey(game);
    if (this.key === key) return;
    this.key = key;
    this.analysis = null;
    const obs = observe(game, seat);
    this.broken = obs ? checkMoves(obs) : new Map();
    const pool = this.getPool();
    if (!obs || !pool) return;
    const cardsLeft = game.hands[seat].length;
    const playouts = obs.kind === 'R' || usesPlayouts(obs);
    this.obs = obs;
    const samples = playouts ? PLAYOUT_SAMPLES : cardsLeft >= 9 ? 24 : cardsLeft >= 6 ? 40 : 60;
    this.analyzing = true;
    const job = pool
      .analyzeMoves(obs, {
        samples,
        timeBudgetMs: playouts ? 3000 : 6000,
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
    const trick = game.tricks.length + 1;
    const gameNo = this.gameNo;
    this.showHint = false;
    const broken: Broken = this.key === key ? this.broken : new Map();
    // Rules need no calculation, so a violation shows up right away.
    const early = ruleFeedback(card, trick, broken);
    if (early) this.add(early);
    const job = this.jobs.get(key);
    if (!job) return;
    this.pendingNotes++;
    void job.then((a) => {
      if (gameNo !== this.gameNo) return;
      this.pendingNotes--;
      const fb = a ? gradeMove(a, card, trick, broken) : null;
      if (fb) this.add(fb, early ?? undefined);
      this.render();
    });
  }

  // ---- Game choice and discard ---------------------------------------

  /** Call after the human declared a game with Skat pickup. */
  onHumanDeclared(game: Game, seat: number): void {
    if (!this.enabled || !game.pickedUpSkat || !game.declaration || !game.kind || game.kind === 'R') return;
    const chosenKind = game.kind;
    const chosen = [game.discarded[0], game.discarded[1]] as [Card, Card];
    const twelve = [...game.hands[seat], ...chosen];
    const isForehand = seat === game.forehand;
    const broken = checkDiscard(twelve, chosen, chosenKind, isForehand);
    const early: Feedback | undefined = broken.length
      ? { order: -1.5, grade: 'mistake', violations: broken, html: `${violationHead(`Drücken: ${miniCards(chosen)}`)}<br>${violationHtml(broken)}` }
      : undefined;
    if (early) this.add(early);
    const pool = this.getPool();
    if (!pool) return;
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
        const clean = ranked.filter((s) => !checkDiscard(twelve, s.cards, chosenKind, isForehand).length);
        this.add(discardFeedback(mine, ranked[0], ranked.length, broken, clean[0]), early);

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
    if (!this.showHint) return '';
    const bad = this.broken.has(cardId(card));
    const m = this.analysis?.moves.find((x) => sameCard(x.card, card));
    if (!m) return bad ? '<span class="badge rule">⚠</span>' : '';
    // Rules come first: the highlighted tip is the best card that keeps them.
    const best = equalMoves(this.analysis!, this.broken).includes(m);
    const label = pct(this.analysis!.kind === 'R' ? 1 - m.win : m.win);
    return `<span class="badge ${bad ? 'rule' : best ? 'best' : ''}">${bad ? '⚠ ' : ''}${label}</span>`;
  }

  /** Rules that matter for the current decision, shown with the tip. */
  private ruleHintHtml(): string {
    if (!this.broken.size) return '';
    const byRule = new Map<string, string[]>();
    for (const [id, vs] of this.broken) {
      for (const v of vs) byRule.set(v.rule, [...(byRule.get(v.rule) ?? []), id]);
    }
    const lines = [...byRule].map(([rule, ids]) => `⚠ <b>${rule}.</b> Verstoß: ${ids.map((id) => cardName({ suit: id[0], rank: id[1] } as Card)).join(', ')}`);
    const moves = this.analysis?.moves;
    if (moves && !this.analyzing) {
      const top = moves.slice().sort((a, b) => b.utility - a.utility)[0];
      if (this.broken.has(cardId(top.card)) && top.utility > bestUtility(moves, this.broken) + 0.05) {
        lines.push(`<span class="muted">Die Rechnung sieht trotz Regel ${cardName(top.card)} vorn.</span>`);
      }
    }
    return lines.join('<br>');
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
      const rules = isMyTurn && this.showHint ? this.ruleHintHtml() : '';
      if (rules) parts.push(rules);
      if (isMyTurn && this.showHint && game.kind === 'R') parts.push('<span class="muted">Prozent an den Karten = Verlustrisiko, weniger ist besser</span>');
      if (isMyTurn && this.showHint && !this.analyzing && this.analysis && this.obs) {
        const why = leadReason(this.obs, this.analysis, this.broken);
        if (why) parts.push(`<span class="muted">${why}</span>`);
      }
      if (isMyTurn && this.analyzing) {
        parts.push(`<span class="muted">Trainer analysiert … ${this.analysis ? `${this.analysis.samples} Verteilungen` : ''}</span>`);
      }
    }
    return parts.length ? `<div class="trainer-bar">${parts.join('<br>')}</div>` : '';
  }

  reviewHtml(): string {
    if (!this.enabled) return '';
    const rows = this.feedback.map((f) => `<li class="${f.violations ? 'violated' : `g-${f.grade}`}">${f.html}</li>`).join('');
    const broken = this.feedback.reduce((n, f) => n + (f.violations?.length ?? 0), 0);
    const counts = [
      `${broken}× Regelverstoß`,
      ...(['mistake', 'inaccurate'] as Grade[]).map((g) => `${this.feedback.filter((f) => !f.violations && f.grade === g).length}× ${GRADE_TEXT[g]}`),
    ].join(', ');
    const pending = this.pendingNotes > 0 ? '<p class="muted">Weitere Bewertungen werden noch berechnet …</p>' : '';
    if (!rows && !pending) return '';
    return `
      <div class="review">
        <h3>Trainer-Rückblick ${rows ? `<small class="muted">${counts}</small>` : ''}</h3>
        ${rows ? `<ul>${rows}</ul>` : ''}
        ${pending}
        <p class="muted small">Reizen: bewertet nur deine zehn Karten und deinen Platz nach Faustregeln, nicht den Skat oder die Gegnerkarten. Farbspiel ab 8,5 Punkten (je Trumpf 1, Trumpf-Ass und -10 je 1 extra, sichere Unterstiche, Asse und besetzte Zehnen daneben), Grand ab 6 Punkten (Unter, Asse, lange Farbe, Vorhand). Regelverstoß = Zug gegen die Skat-Regelsammlung, obwohl eine regelkonforme Karte spielbar war. Gewinnchance = Anteil zufälliger, zu deinem Wissen passender Kartenverteilungen, in denen deine Partei bei bestem Spiel aller gewinnt. Erwartung = durchschnittliche Listenpunkte (+Wert bei Gewinn, −2× Wert bei Verlust). Ramsch: Verlustrisiko = Anteil der Kartenverteilungen, in denen du am Ende die meisten Augen hast, wenn alle drei nach einfachen Regeln Augen vermeiden. Gegenspiel beim Grand, Stich 1 bis 3: verdeckt nach einfachen Regeln zu Ende gespielt. „Gleichwertig“ heißt: Der Unterschied liegt innerhalb der Messungenauigkeit.</p>
      </div>`;
  }
}

function fmt(x: number): string {
  const r = Math.round(x);
  return r > 0 ? `+${r}` : String(r);
}

function miniCards(cards: readonly Card[]): string {
  return cards.map((c) => `<span class="mini">${cardSvg(c)}</span>`).join('');
}

function discardFeedback(mine: DiscardStat, best: DiscardStat, variants: number, broken: Violation[], clean?: DiscardStat): Feedback {
  const cards = (s: DiscardStat) => miniCards(s.cards);
  const count = `<span class="muted">(${variants} Varianten)</span>`;
  if (broken.length) {
    const better = clean ? `<br>Regelkonform: ${cards(clean)} ${pct(clean.win)} ${count}` : '';
    const contra = clean && mine.win > clean.win + 0.05 ? ' <span class="muted">Die Rechnung sieht hier dein Drücken vorn.</span>' : '';
    return {
      order: -1.5,
      grade: 'mistake',
      violations: broken,
      html: `${violationHead(`Drücken: ${cards(mine)} ${pct(mine.win)}`)}<br>${violationHtml(broken)}${better}${contra}`,
    };
  }
  const diff = best.win - mine.win;
  const g: Grade = diff <= 0.05 ? 'best' : diff <= 0.15 ? 'inaccurate' : 'mistake';
  const head = `${gradeSpan(g, g === 'best' ? 'Gut' : GRADE_TEXT[g])} Drücken: ${cards(mine)} ${pct(mine.win)}`;
  const tail = g === 'best' ? '' : ` · besser: ${cards(best)} ${pct(best.win)}`;
  return { order: -1.5, grade: g, html: `${head}${tail} ${count}` };
}

/** Highest utility among the cards that keep the rules. */
function bestUtility(moves: MoveStat[], broken: Broken): number {
  return Math.max(...moves.filter((m) => !broken.has(cardId(m.card))).map((m) => m.utility));
}

const bestMove = (moves: MoveStat[]): MoveStat => moves.reduce((x, m) => (m.utility > x.utility ? m : x));

/**
 * Moves that cannot be told apart from the best one: within 2 points, or
 * within the sampling error (one-sided 95 %) of the simulated deals. Cards that
 * break a rule are left out, so among equals the rules decide.
 */
export function equalMoves(a: Analysis, broken: Broken = new Map()): MoveStat[] {
  const keeps = (m: MoveStat) => !broken.has(cardId(m.card));
  const top = bestMove(a.moves.filter(keeps));
  const t = a.moves.indexOf(top);
  return a.moves.filter((m, i) => keeps(m) && top.utility - m.utility <= Math.max(0.02, 1.64 * differenceError(a, t, i)));
}

/** One-line reason for the recommended lead as defender against a Grand. */
export function leadReason(obs: Observation, a: Analysis, broken: Broken = new Map()): string {
  if (obs.kind !== 'G' || obs.viewer === obs.declarer || obs.current.cards.length > 0) return '';
  const hand = obs.hands[obs.viewer]!;
  const best = bestMove(a.moves.filter((m) => !broken.has(cardId(m.card)))).card;
  const equal = equalMoves(a, broken);
  const parts: string[] = [];
  if (best.rank === 'J') {
    parts.push('Unter anspielen: zieht dem Spieler einen Trumpf');
  } else {
    const n = hand.filter((c) => c.suit === best.suit && c.rank !== 'J').length;
    const name = SUIT_NAMES[best.suit];
    if (n >= 4) parts.push(`Lange Farbe ${name} anspielen (${n} Karten): Der Spieler muss früh stechen oder abwerfen`);
    else if (best.rank === 'A') parts.push(`${name}-Ass anspielen, solange der Spieler die Farbe vermutlich noch bedienen muss`);
    else if (n === 1) parts.push(`Kurze Farbe ${name} anspielen: Danach bist du dort frei`);
    if (hand.some((c) => c.rank === 'J') && !equal.some((m) => m.card.rank === 'J')) parts.push('Unter behalten, er sticht später noch');
  }
  return parts.length ? `${parts.join('. ')}.` : '';
}

/** Feedback from the rules alone, before (or without) the calculation. */
export function ruleFeedback(played: Card, trick: number, broken: Broken): Feedback | null {
  const vs = broken.get(cardId(played));
  if (!vs) return null;
  return { order: trick, grade: 'mistake', violations: vs, html: `${violationHead(`Stich ${trick}: ${cardName(played)}`)}<br>${violationHtml(vs)}` };
}

/**
 * Grade a card. Rules come first: cards are compared with the best card that
 * keeps the rules, and any contradiction with the calculation is spelled out.
 */
export function gradeMove(a: Analysis, played: Card, trick: number, broken: Broken = new Map()): Feedback | null {
  const ps = a.moves.find((m) => sameCard(m.card, played));
  if (!ps || a.moves.length < 2) return null;
  const ramsch = a.kind === 'R';
  const top = bestUtility(a.moves, broken);
  const best = a.moves.filter((m) => !broken.has(cardId(m.card)) && m.utility >= top - 0.02);
  const diff = top - ps.utility;
  const equal = equalMoves(a, broken).includes(ps);
  let g: Grade;
  if (best.some((m) => sameCard(m.card, played))) g = 'best';
  else g = equal || diff < 0.05 ? 'good' : diff < 0.15 ? 'inaccurate' : 'mistake';

  const stat = (m: MoveStat) => (ramsch ? `Verlustrisiko ${pct(1 - m.win)}` : pct(m.win));
  const list = (ms: MoveStat[]) =>
    ms
      .slice(0, 3)
      .map((m) => `${cardName(m.card)} (${stat(m)})`)
      .join(' oder ');
  const vs = broken.get(cardId(played));
  if (vs) {
    const contra = diff < -0.05 ? '<br><span class="muted">Die Rechnung sieht hier trotzdem deine Karte vorn.</span>' : '';
    return {
      order: trick,
      grade: 'mistake',
      violations: vs,
      html: `${violationHead(`Stich ${trick}: ${cardName(played)} (${stat(ps)})`)}<br>${violationHtml(vs)}<br>Regelkonform: ${list(best)}${contra}`,
    };
  }
  const overall = a.moves.slice().sort((x, y) => y.utility - x.utility)[0];
  const against =
    broken.has(cardId(overall.card)) && overall.utility > top + 0.05
      ? `<br><span class="muted">Die Rechnung sieht ${list([overall])} vorn, das bricht aber die Regel „${broken.get(cardId(overall.card))![0].rule}“.</span>`
      : '';
  const head = `${gradeSpan(g)} Stich ${trick}: ${cardName(played)} (${stat(ps)})`;
  if (g === 'best') return { order: trick, grade: g, html: head + against };
  if (equal) return { order: trick, grade: g, html: `${head}, gleichwertig mit ${cardName(best[0].card)} (${stat(best[0])})${against}` };
  let note = '';
  const b0 = best[0];
  if (Math.abs(b0.win - ps.win) < 0.03 && ps.schneider !== null && b0.schneider !== null) {
    if (Math.abs((b0.schneider ?? 0) - (ps.schneider ?? 0)) >= 0.1) {
      note = `, Schneider-Chance ${pct(ps.schneider ?? 0)} statt ${pct(b0.schneider ?? 0)}`;
    } else if (Math.abs((b0.schneiderLost ?? 0) - (ps.schneiderLost ?? 0)) >= 0.1) {
      note = `, Spieler schneider: ${pct(ps.schneiderLost ?? 0)} statt ${pct(b0.schneiderLost ?? 0)}`;
    }
  }
  return { order: trick, grade: g, html: `${head}, besser: ${list(best)}${note}${against}` };
}
