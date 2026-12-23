import './style.css';
import { botAct } from '../bots/simple';
import { Card, SUIT_NAMES, Suit, cardId, sameCard, sumPoints } from '../engine/cards';
import { Game, GameRecord, Trick } from '../engine/game';
import { BASE_VALUE, GAME_NAMES, sortHand } from '../engine/rules';
import { Declaration, matadors, nullValue } from '../engine/scoring';
import { Session, SessionState } from '../engine/session';
import { SUIT_DEFS, cardBackSvg, cardSvg } from './cardsvg';
import { Trainer } from './trainer';
import { sharedPool } from '../analysis/client';
import { strongAct } from '../bots/strong';

const NAMES = ['Du', 'Anton', 'Bodo'];
const STORAGE_KEY = 'skat-trainer.session.v1';
const HUMAN = 0;

interface UiState {
  selected: Card[]; // cards marked for discarding
  shownTrick: Trick | null; // completed trick kept on the table briefly
  busy: boolean;
  showList: boolean;
  showLastTrick: boolean;
  decl: { ouvert: boolean; schneider: boolean; schwarz: boolean };
  error: string | null;
  menuOpen: boolean; // header menu on small screens
}

let session = loadSession();
let game: Game = session.newGame();
// Analysis progress must not rebuild the hand (a click in flight would be lost),
// so the trainer only refreshes its own bits unless the summary is open.
const LEVEL_KEY = 'skat-trainer.level.v1';
let strongBots = localStorage.getItem(LEVEL_KEY) !== 'simple';
const trainer = new Trainer(() => (game.phase === 'done' ? render() : refreshTrainer()));
const ui: UiState = {
  selected: [],
  shownTrick: null,
  busy: false,
  showList: false,
  showLastTrick: false,
  decl: { ouvert: false, schneider: false, schwarz: false },
  error: null,
  menuOpen: false,
};

document.body.insertAdjacentHTML('afterbegin', SUIT_DEFS);
const app = document.getElementById('app')!;

// ---- Persistence -------------------------------------------------------

function loadSession(): Session {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return Session.fromJSON(JSON.parse(raw) as SessionState);
  } catch {
    /* ignore broken storage */
  }
  return new Session();
}

function saveSession(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session.toJSON()));
  } catch {
    /* storage may be unavailable (private mode) */
  }
}

// ---- Flow --------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function act(fn: () => void): Promise<void> {
  if (ui.busy) return;
  ui.error = null;
  const before = game.tricks.length;
  try {
    fn();
  } catch (e) {
    ui.error = (e as Error).message;
    render();
    return;
  }
  finalizeIfDone();
  ui.busy = true;
  try {
    if (game.tricks.length > before) await showTrick();
    render();
    await runBots();
  } finally {
    ui.busy = false;
    render();
  }
}

async function showTrick(): Promise<void> {
  ui.shownTrick = game.tricks[game.tricks.length - 1];
  render();
  await sleep(1200);
  ui.shownTrick = null;
}

async function runBots(): Promise<void> {
  while (game.phase !== 'done') {
    const seat = game.actor();
    if (seat === null || seat === HUMAN) break;
    const minDelay = game.phase === 'play' ? 550 : 700;
    const before = game.tricks.length;
    const pool = strongBots ? sharedPool() : null;
    if (pool) {
      const t0 = Date.now();
      await strongAct(game, seat, pool);
      const rest = minDelay - (Date.now() - t0);
      if (rest > 0) await sleep(rest);
    } else {
      await sleep(minDelay);
      botAct(game, seat);
    }
    finalizeIfDone();
    if (game.tricks.length > before) await showTrick();
    render();
  }
  finalizeIfDone();
}

/** Book the finished game into the Liste exactly once. */
function finalizeIfDone(): void {
  if (game.phase === 'done' && game.record && !session.records.includes(game.record)) {
    session.finish(game);
    saveSession();
  }
}

function nextGame(): void {
  game = session.newGame();
  trainer.newGame();
  ui.selected = [];
  ui.decl = { ouvert: false, schneider: false, schwarz: false };
  ui.showLastTrick = false;
  render();
  void act(() => {});
}

function resetList(): void {
  if (!confirmReset()) return;
  session = new Session();
  saveSession();
  nextGame();
}

function confirmReset(): boolean {
  return window.confirm('Liste wirklich löschen und neu anfangen?');
}

// ---- Rendering helpers -------------------------------------------------

function seatRole(seat: number): string {
  if (seat === game.forehand) return 'Vorhand';
  if (seat === (game.dealer + 2) % 3) return 'Mittelhand';
  return 'Hinterhand (gibt)';
}

function gameLabel(kind: Game['kind'], decl: Declaration | null): string {
  if (!kind) return '';
  let s = GAME_NAMES[kind];
  if (decl) {
    if (decl.ouvert) s += ' Ouvert';
    if (decl.hand) s += ' Hand';
    if (decl.kind !== 'N') {
      if (decl.schwarzAnnounced && !decl.ouvert) s += ', Schwarz angesagt';
      else if (decl.schneiderAnnounced && !decl.ouvert) s += ', Schneider angesagt';
    }
  }
  return s;
}

function lastBidText(seat: number): string | null {
  const ev = [...game.bidding.log].reverse().find((e) => e.seat === seat);
  return ev ? ev.text : null;
}

function cardButton(card: Card, opts: { playable?: boolean; selected?: boolean; dim?: boolean; action?: string; badge?: string }): string {
  const cls = ['card', opts.playable ? 'playable' : '', opts.selected ? 'selected' : '', opts.dim ? 'dim' : ''].join(' ');
  const attr = opts.action ? `data-action="${opts.action}" data-card="${cardId(card)}"` : '';
  return `<button class="${cls}" ${attr} ${opts.action ? '' : 'tabindex="-1"'}>${opts.badge ?? ''}${cardSvg(card)}</button>`;
}

function opponentHtml(seat: number): string {
  const hand = game.hands[seat];
  const open = game.phase === 'done' || (game.declaration?.ouvert && game.declarer === seat && game.phase === 'play');
  const cards = open
    ? sortHand(hand, game.kind)
        .map((c) => `<div class="card small">${cardSvg(c)}</div>`)
        .join('')
    : hand.map(() => `<div class="card small back">${cardBackSvg()}</div>`).join('');
  const bubble = game.phase === 'bidding' || (game.phase !== 'play' && game.phase !== 'done') ? lastBidText(seat) : null;
  const tags: string[] = [];
  if (game.declarer === seat && game.phase !== 'bidding') tags.push('<span class="tag decl">Spieler</span>');
  if (game.kontraBy === seat) tags.push('<span class="tag kontra">Kontra</span>');
  if (game.declarer === seat && game.re) tags.push('<span class="tag kontra">Re</span>');
  return `
    <div class="opponent seat-${seat}">
      <div class="name">${NAMES[seat]} <small>${seatRole(seat)}</small> ${tags.join('')}</div>
      <div class="opp-cards ${open ? 'open' : ''}">${cards}</div>
      ${bubble ? `<div class="bubble">${bubble}</div>` : ''}
    </div>`;
}

function trickHtml(): string {
  const t = ui.shownTrick ?? (ui.showLastTrick ? game.tricks[game.tricks.length - 1] : null) ?? game.currentTrick;
  if (!t) return '';
  return t.cards
    .map((c, i) => `<div class="trick-card pos-${t.seats[i]}">${cardSvg(c)}</div>`)
    .join('');
}

function infoHtml(): string {
  const parts: string[] = [];
  if (game.bock) parts.push('<span class="tag bock">Bock</span>');
  if (session.bockQueue > (game.bock ? 1 : 0)) {
    parts.push(`<span class="muted">noch ${session.bockQueue - (game.bock ? 1 : 0)} Bockspiele</span>`);
  }
  if (game.kind && game.phase !== 'bidding') {
    if (game.kind === 'R') parts.push('<b>Ramsch</b>');
    else parts.push(`<b>${NAMES[game.declarer!]}</b> spielt <b>${gameLabel(game.kind, game.declaration)}</b> (gereizt ${game.bidValue})`);
  } else if (game.declarer !== null) {
    parts.push(`<b>${NAMES[game.declarer]}</b> hat das Spiel für ${game.bidValue}`);
  } else if (game.phase === 'bidding') {
    parts.push(`Reizen, Stand: ${game.bidding.highest || '–'}`);
  }
  if (game.kontra) parts.push('<span class="tag kontra">Kontra</span>');
  if (game.re) parts.push('<span class="tag kontra">Re</span>');
  if (game.phase === 'play' && game.declarer === HUMAN) {
    parts.push(`<span class="muted">Skat: ${sumPoints(game.discarded)} Augen</span>`);
  }
  return parts.join(' · ');
}

function potentialValue(kind: Suit | 'G' | 'N', hand: boolean, extras: UiState['decl'], known: Card[]): number {
  if (kind === 'N') return nullValue({ hand, ouvert: extras.ouvert });
  const m = matadors(known, kind);
  let level = m.count + 1 + (hand ? 1 : 0);
  if (hand) {
    const schwarz = extras.schwarz || extras.ouvert;
    const schneider = extras.schneider || schwarz;
    if (schneider) level += 2;
    if (schwarz) level += 2;
    if (extras.ouvert) level += 1;
  }
  return level * BASE_VALUE[kind];
}

function actionsHtml(): string {
  if (game.phase === 'done') return '';
  const actor = game.actor();
  if (actor !== HUMAN || ui.busy) {
    const who = actor !== null ? NAMES[actor] : '';
    return `<div class="status">${who ? `${who} ${strongBots ? 'überlegt' : 'ist dran'} …` : ''}</div>`;
  }
  switch (game.phase) {
    case 'bidding': {
      const t = game.bidding.turn()!;
      const tip = trainer.enabled ? btn('hint', trainer.showHint ? 'Tipp ausblenden' : 'Tipp', 'small') : '';
      if (t.action === 'bid')
        return btn('bid', `${t.value} sagen`, 'primary') + btn('pass', 'Passe') + tip;
      if (t.action === 'respond') return btn('hold', `Ja (${t.value})`, 'primary') + btn('pass', 'Passe') + tip;
      return `<span class="hint">Niemand hat gereizt.</span>` + btn('bid', '18 spielen', 'primary') + btn('pass', 'Passe (Ramsch)') + tip;
    }
    case 'skat':
      return `<span class="hint">Du hast das Spiel für ${game.bidValue}.</span>` + btn('take', 'Skat aufnehmen', 'primary') + btn('hand', 'Hand spielen');
    case 'discard':
      return `<span class="hint">Wähle 2 Karten zum Drücken (${ui.selected.length}/2)</span>` + btn('discard', 'Drücken', 'primary', ui.selected.length !== 2);
    case 'declare':
      return declareHtml();
    case 'kontra':
      return `<span class="hint">${NAMES[game.declarer!]} spielt ${gameLabel(game.kind, game.declaration)}.</span>` + btn('kontra', 'Kontra', 'primary') + btn('nokontra', 'Gut');
    case 're':
      return `<span class="hint">${NAMES[game.kontraBy!]} sagt Kontra!</span>` + btn('re', 'Re', 'primary') + btn('nore', 'Gut');
    case 'play':
      return (
        `<div class="status">Du bist dran.</div>` +
        (trainer.enabled ? btn('hint', trainer.showHint ? 'Tipp ausblenden' : 'Tipp', 'small') : '')
      );
  }
  return '';
}

function declareHtml(): string {
  const hand = !game.pickedUpSkat;
  const known = hand ? game.hands[HUMAN] : [...game.hands[HUMAN], ...game.discarded];
  const kinds: (Suit | 'G' | 'N')[] = ['C', 'S', 'H', 'D', 'G', 'N'];
  const buttons = kinds
    .map((k) => {
      const v = potentialValue(k, hand, ui.decl, known);
      const over = v < game.bidValue;
      const name = k === 'G' ? 'Grand' : k === 'N' ? 'Null' : SUIT_NAMES[k];
      return `<button class="btn decl-btn ${over ? 'warn' : ''}" data-action="declare" data-kind="${k}">${name}<small>${hand && k !== 'N' ? 'ca. ' : ''}${v}${over ? ' ⚠' : ''}</small></button>`;
    })
    .join('');
  const chk = (key: keyof UiState['decl'], label: string, enabled: boolean) =>
    `<label class="${enabled ? '' : 'disabled'}"><input type="checkbox" data-action="toggle" data-key="${key}" ${ui.decl[key] ? 'checked' : ''} ${enabled ? '' : 'disabled'}> ${label}</label>`;
  return `
    <div class="declare">
      <div class="hint">Spiel ansagen (gereizt: ${game.bidValue})${hand ? ' – Handspiel, Werte ohne Skat geschätzt' : ''}</div>
      <div class="decl-row">${buttons}</div>
      <div class="decl-row opts">
        ${chk('ouvert', 'Ouvert', true)}
        ${chk('schneider', 'Schneider angesagt', hand)}
        ${chk('schwarz', 'Schwarz angesagt', hand)}
      </div>
    </div>`;
}

function btn(action: string, label: string, kind = '', disabled = false): string {
  return `<button class="btn ${kind}" data-action="${action}" ${disabled ? 'disabled' : ''}>${label}</button>`;
}

function handHtml(): string {
  const hand = sortHand(game.hands[HUMAN], game.phase === 'play' || game.phase === 'kontra' || game.phase === 're' ? game.kind : null);
  const legal = game.phase === 'play' && game.actor() === HUMAN && !ui.busy ? game.legalMoves(HUMAN) : [];
  const discarding = game.phase === 'discard';
  return hand
    .map((c) => {
      const playable = legal.some((l) => sameCard(l, c));
      const selected = ui.selected.some((s) => sameCard(s, c));
      if (discarding) return cardButton(c, { playable: true, selected, action: 'select' });
      return cardButton(c, {
        playable,
        dim: game.phase === 'play' && game.actor() === HUMAN && !playable,
        action: playable ? 'play' : undefined,
        badge: playable ? trainer.badge(c) : '',
      });
    })
    .join('');
}

function summaryHtml(): string {
  const rec = game.record;
  if (game.phase !== 'done' || !rec || ui.shownTrick) return '';
  return `
    <div class="overlay">
      <div class="panel summary">
        ${recordDetails(rec)}
        ${trainer.reviewHtml()}
        ${allHandsHtml()}
        <div class="skat-reveal">
          <span>${rec.kind === 'R' ? 'Skat' : game.pickedUpSkat ? 'Gedrückt' : 'Skat'}:</span>
          ${(rec.kind === 'R' ? game.skat : game.discarded).map((c) => `<div class="card small">${cardSvg(c)}</div>`).join('')}
          ${game.pickedUpSkat ? `<span>Original-Skat:</span>${game.initialDeal.skat.map((c) => `<div class="card small">${cardSvg(c)}</div>`).join('')}` : ''}
        </div>
        ${totalsHtml()}
        <div class="row">
          ${btn('next', 'Nächstes Spiel', 'primary')}
          ${btn('list', 'Liste')}
        </div>
      </div>
    </div>`;
}

function allHandsHtml(): string {
  const rows = [0, 1, 2]
    .map((s) => {
      const cards = sortHand(game.initialDeal.hands[s], game.kind === 'R' ? null : game.kind)
        .map((c) => `<div class="card mini-card">${cardSvg(c)}</div>`)
        .join('');
      return `<div class="hand-row"><span>${NAMES[s]}</span><div>${cards}</div></div>`;
    })
    .join('');
  return `<details class="all-hands"><summary>Alle Karten anzeigen</summary>${rows}</details>`;
}

function ramschVerb(losers: number[]): string {
  if (losers.length > 1) return losers.includes(HUMAN) ? 'verliert' : 'verlieren';
  return losers[0] === HUMAN ? 'verlierst' : 'verliert';
}

function recordDetails(rec: GameRecord): string {
  if (rec.kind === 'R') {
    const r = rec.ramsch;
    if (!r) return `<h2>Eingepasst</h2>`;
    return `
      <h2>Ramsch</h2>
      <p>${r.points.map((p, i) => `${NAMES[i]}: ${p} Augen`).join(' · ')}</p>
      <p><b>${r.losers.map((s) => NAMES[s]).join(' und ')}</b> ${ramschVerb(r.losers)}: −${-r.scores[r.losers[0]]}</p>`;
  }
  const res = rec.result!;
  const d = rec.declarer!;
  const mult: string[] = [];
  if (rec.kontra) mult.push('Kontra ×2');
  if (rec.re) mult.push('Re ×2');
  if (rec.bock) mult.push('Bock ×2');
  return `
    <h2 class="${res.won ? 'won' : 'lost'}">${NAMES[d]} ${d === HUMAN ? (res.won ? 'hast gewonnen' : 'hast verloren') : res.won ? 'gewinnt' : 'verliert'}</h2>
    <p><b>${gameLabel(rec.kind, rec.declaration)}</b>, gereizt bis ${rec.bid}${rec.declarerPoints !== null ? `, ${rec.declarerPoints} Augen` : ''}</p>
    <p>${res.reason}</p>
    <p class="muted">${res.levels.join(' · ')} → Spielwert ${res.baseGameValue}${mult.length ? ` · ${mult.join(' · ')}` : ''}</p>
    <p class="score ${res.score > 0 ? 'won' : 'lost'}">${res.score > 0 ? '+' : ''}${res.score}</p>
    ${rec.bockTriggers.length ? `<p class="tag bock">Bockrunde durch: ${rec.bockTriggers.join(', ')}</p>` : ''}`;
}

function totalsHtml(): string {
  return `<div class="totals">${NAMES.map((n, i) => `<div><span>${n}</span><b>${session.totals[i]}</b></div>`).join('')}</div>`;
}

function listHtml(): string {
  if (!ui.showList) return '';
  const run: [number, number, number] = [0, 0, 0];
  const rows = session.records
    .map((r, i) => {
      for (let s = 0; s < 3; s++) run[s] += r.scores[s];
      const player = r.declarer !== null ? NAMES[r.declarer] : r.ramsch ? 'Ramsch' : '–';
      const label = r.kind === 'R' ? (r.ramsch ? 'Ramsch' : 'eingepasst') : gameLabel(r.kind, r.declaration);
      const val = r.result ? r.result.score : r.ramsch ? `−${-Math.min(...r.ramsch.scores)}` : 0;
      return `<tr><td>${i + 1}</td><td>${r.bock ? 'B' : ''}</td><td>${player}</td><td>${label}</td><td>${val}</td>${run.map((x) => `<td>${x}</td>`).join('')}</tr>`;
    })
    .reverse()
    .join('');
  return `
    <div class="overlay">
      <div class="panel list">
        <h2>Liste</h2>
        ${totalsHtml()}
        <div class="table-wrap">
          <table>
            <thead><tr><th>#</th><th></th><th>Spieler</th><th>Spiel</th><th>Wert</th>${NAMES.map((n) => `<th>${n}</th>`).join('')}</tr></thead>
            <tbody>${rows || '<tr><td colspan="8">Noch keine Spiele</td></tr>'}</tbody>
          </table>
        </div>
        <div class="row">${btn('closelist', 'Schließen', 'primary')} ${btn('reset', 'Liste löschen')}</div>
      </div>
    </div>`;
}

function refreshTrainer(): void {
  const slot = document.getElementById('trainer-slot');
  if (slot) slot.innerHTML = trainer.barHtml(game, game.phase === 'play' && game.actor() === HUMAN);
  document.querySelectorAll<HTMLElement>('.hand .card[data-card]').forEach((el) => {
    el.querySelector('.badge')?.remove();
    const id = el.dataset.card!;
    if (el.dataset.action === 'play') el.insertAdjacentHTML('afterbegin', trainer.badge({ suit: id[0], rank: id[1] } as Card));
  });
}

function render(): void {
  if (game.phase === 'bidding') trainer.onBiddingStart(game, HUMAN);
  else trainer.onBiddingDone(game, HUMAN);
  if (game.phase === 'play' && game.actor() === HUMAN && !ui.busy) trainer.onHumanTurn(game, HUMAN);
  const humanTags: string[] = [];
  if (game.declarer === HUMAN && game.phase !== 'bidding') humanTags.push('<span class="tag decl">Spieler</span>');
  if (game.kontraBy === HUMAN) humanTags.push('<span class="tag kontra">Kontra</span>');
  const myBid = game.phase === 'bidding' ? lastBidText(HUMAN) : null;
  app.innerHTML = `
    <header>
      <h1>Skat-Trainer</h1>
      <div class="header-totals">${NAMES.map((n, i) => `<span>${n} <b>${session.totals[i]}</b></span>`).join('')}</div>
      ${game.tricks.length > 0 && game.phase === 'play' ? btn('lasttrick', ui.showLastTrick ? 'Zurück' : 'Letzter Stich', 'small quick') : ''}
      ${btn('menu', ui.menuOpen ? '✕' : '☰', 'small menu-toggle')}
      <div class="header-actions ${ui.menuOpen ? 'open' : ''}">
        ${btn('level', strongBots ? 'Gegner: stark' : 'Gegner: Anfänger', 'small')}
        ${btn('trainer', trainer.enabled ? 'Trainer: an' : 'Trainer: aus', 'small')}
        ${btn('list', 'Liste', 'small')}
      </div>
    </header>
    <div class="info">${infoHtml()}</div>
    <main class="table">
      ${opponentHtml(1)}
      ${opponentHtml(2)}
      <div class="trick">${trickHtml()}</div>
    </main>
    <section class="me">
      <div class="name">${NAMES[HUMAN]} <small>${seatRole(HUMAN)}</small> ${humanTags.join('')} ${myBid ? `<span class="bubble inline">${myBid}</span>` : ''}</div>
      <div class="actions">${actionsHtml()}</div>
      <div id="trainer-slot">${trainer.barHtml(game, game.phase === 'play' && game.actor() === HUMAN)}</div>
      ${ui.error ? `<div class="error">${ui.error}</div>` : ''}
      <div class="hand ${game.hands[HUMAN].length > 10 ? 'twelve' : ''}" style="--cols:${Math.max(1, Math.ceil(game.hands[HUMAN].length / 2))}">${handHtml()}</div>
    </section>
    ${summaryHtml()}
    ${listHtml()}
  `;
}

// ---- Events ------------------------------------------------------------

app.addEventListener('click', (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-action]');
  if (!el && ui.menuOpen && !(ev.target as HTMLElement).closest('.header-actions')) {
    ui.menuOpen = false;
    return render();
  }
  if (!el || el.tagName === 'INPUT') return;
  const action = el.dataset.action!;
  if (ui.menuOpen && action !== 'menu') ui.menuOpen = false;
  const card = el.dataset.card ? { suit: el.dataset.card[0], rank: el.dataset.card[1] } as Card : null;
  switch (action) {
    case 'bid':
      return void act(() => game.bid(HUMAN));
    case 'hold':
      return void act(() => game.hold(HUMAN));
    case 'pass':
      return void act(() => game.pass(HUMAN));
    case 'take':
      return void act(() => game.takeSkat(HUMAN));
    case 'hand':
      return void act(() => game.playHand(HUMAN));
    case 'select': {
      const i = ui.selected.findIndex((s) => sameCard(s, card!));
      if (i >= 0) ui.selected.splice(i, 1);
      else if (ui.selected.length < 2) ui.selected.push(card!);
      else ui.selected = [ui.selected[1], card!];
      return render();
    }
    case 'discard':
      return void act(() => {
        game.discard(HUMAN, ui.selected);
        ui.selected = [];
      });
    case 'declare': {
      const kind = el.dataset.kind as Declaration['kind'];
      const hand = !game.pickedUpSkat;
      const d: Declaration = {
        kind,
        hand,
        ouvert: ui.decl.ouvert,
        schneiderAnnounced: kind !== 'N' && hand && (ui.decl.schneider || ui.decl.schwarz),
        schwarzAnnounced: kind !== 'N' && hand && ui.decl.schwarz,
      };
      if (kind !== 'N' && d.ouvert && !hand) {
        ui.error = 'Farb- und Grand-Ouvert gibt es nur als Handspiel.';
        return render();
      }
      return void act(() => {
        game.declare(HUMAN, d);
        trainer.onHumanDeclared(game, HUMAN);
      });
    }
    case 'kontra':
      return void act(() => game.sayKontra(HUMAN, true));
    case 'nokontra':
      return void act(() => game.sayKontra(HUMAN, false));
    case 're':
      return void act(() => game.sayRe(HUMAN, true));
    case 'nore':
      return void act(() => game.sayRe(HUMAN, false));
    case 'play':
      return void act(() => {
        trainer.onHumanPlay(game, card!);
        game.play(HUMAN, card!);
      });
    case 'hint':
      trainer.showHint = !trainer.showHint;
      el.textContent = trainer.showHint ? 'Tipp ausblenden' : 'Tipp';
      return refreshTrainer();
    case 'menu':
      ui.menuOpen = !ui.menuOpen;
      return render();
    case 'trainer':
      trainer.toggle();
      return render();
    case 'level':
      strongBots = !strongBots;
      localStorage.setItem(LEVEL_KEY, strongBots ? 'strong' : 'simple');
      return render();
    case 'next':
      return nextGame();
    case 'list':
      ui.showList = true;
      return render();
    case 'closelist':
      ui.showList = false;
      return render();
    case 'reset':
      return resetList();
    case 'lasttrick':
      ui.showLastTrick = !ui.showLastTrick;
      return render();
  }
});

app.addEventListener('change', (ev) => {
  const el = ev.target as HTMLInputElement;
  if (el.dataset.action !== 'toggle') return;
  const key = el.dataset.key as keyof UiState['decl'];
  ui.decl[key] = el.checked;
  render();
});

render();
void act(() => {});
