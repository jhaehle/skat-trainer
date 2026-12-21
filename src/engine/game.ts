// One Skat game (one deal) as a state machine.
import { Bidding } from './bidding';
import { Card, Deal, createDeck, createRng, deal, sameCard, sumPoints } from './cards';
import { GameKind, isLegal, legalMoves, trickWinnerIndex } from './rules';
import { Declaration, GameResult, PlayOutcome, RamschResult, settleGame, settleRamsch } from './scoring';

export type Phase = 'bidding' | 'skat' | 'discard' | 'declare' | 'kontra' | 're' | 'play' | 'done';

export interface Trick {
  leader: number;
  cards: Card[]; // in play order
  seats: number[]; // seat for each card
  winner: number;
  points: number;
}

export interface GameRules {
  /** Ramsch when everybody passes (house rule). */
  ramsch: boolean;
  ramschFlat: number;
  kontra: boolean;
}

export const DEFAULT_RULES: GameRules = {
  ramsch: true,
  ramschFlat: 120,
  kontra: true,
};

export type BockTrigger = '60:60' | 'Kontra: Spieler verliert' | 'Re';

export interface GameRecord {
  dealer: number;
  kind: GameKind;
  declarer: number | null;
  bid: number;
  declaration: Declaration | null;
  bock: boolean;
  kontra: boolean;
  re: boolean;
  /** Score change per seat for the Liste. */
  scores: [number, number, number];
  result: GameResult | null;
  ramsch: RamschResult | null;
  declarerPoints: number | null;
  bockTriggers: BockTrigger[];
  summary: string;
}

export interface GameOptions {
  dealer: number;
  seed?: number;
  deal?: Deal;
  bock?: boolean;
  rules?: GameRules;
}

export class Game {
  readonly dealer: number;
  readonly forehand: number;
  readonly rules: GameRules;
  readonly bock: boolean;
  readonly initialDeal: Deal;
  readonly hands: [Card[], Card[], Card[]];
  skat: Card[];
  phase: Phase = 'bidding';
  readonly bidding: Bidding;
  declarer: number | null = null;
  declaration: Declaration | null = null;
  kind: GameKind | null = null;
  /** Cards the declarer put away (or the untouched Skat in a Hand game). */
  discarded: Card[] = [];
  pickedUpSkat = false;
  kontra = false;
  re = false;
  kontraBy: number | null = null;
  private kontraAsked: number[] = [];
  tricks: Trick[] = [];
  currentTrick: { leader: number; cards: Card[]; seats: number[] } | null = null;
  record: GameRecord | null = null;

  constructor(opts: GameOptions) {
    this.dealer = opts.dealer;
    this.forehand = (opts.dealer + 1) % 3;
    this.rules = opts.rules ?? DEFAULT_RULES;
    this.bock = opts.bock ?? false;
    const d = opts.deal ?? deal(shuffledDeck(opts.seed ?? Date.now()), this.forehand);
    this.initialDeal = { hands: [d.hands[0].slice(), d.hands[1].slice(), d.hands[2].slice()], skat: d.skat.slice() };
    this.hands = [d.hands[0].slice(), d.hands[1].slice(), d.hands[2].slice()];
    this.skat = d.skat.slice();
    this.bidding = new Bidding(opts.dealer);
  }

  get defenders(): number[] {
    return [0, 1, 2].filter((s) => s !== this.declarer);
  }

  /** Seat whose input is needed now, or null when the game is over. */
  actor(): number | null {
    switch (this.phase) {
      case 'bidding':
        return this.bidding.turn()?.seat ?? null;
      case 'skat':
      case 'discard':
      case 'declare':
      case 're':
        return this.declarer;
      case 'kontra':
        return this.nextKontraSeat();
      case 'play':
        return this.toPlay();
      case 'done':
        return null;
    }
  }

  // ---- Bidding -------------------------------------------------------

  bid(seat: number, value?: number): void {
    this.require('bidding');
    this.bidding.bid(seat, value);
    this.afterBidding();
  }

  hold(seat: number): void {
    this.require('bidding');
    this.bidding.hold(seat);
    this.afterBidding();
  }

  pass(seat: number): void {
    this.require('bidding');
    this.bidding.pass(seat);
    this.afterBidding();
  }

  private afterBidding(): void {
    if (!this.bidding.done) return;
    if (this.bidding.winner === null) {
      if (this.rules.ramsch) {
        this.kind = 'R';
        this.startPlay();
      } else {
        this.finishPassed();
      }
      return;
    }
    this.declarer = this.bidding.winner;
    this.phase = 'skat';
  }

  get bidValue(): number {
    return this.bidding.highest;
  }

  // ---- Skat and declaration -----------------------------------------

  takeSkat(seat: number): void {
    this.require('skat', seat);
    this.hands[seat].push(...this.skat);
    this.skat = [];
    this.pickedUpSkat = true;
    this.phase = 'discard';
  }

  playHand(seat: number): void {
    this.require('skat', seat);
    this.discarded = this.skat.slice();
    this.skat = [];
    this.phase = 'declare';
  }

  discard(seat: number, cards: Card[]): void {
    this.require('discard', seat);
    if (cards.length !== 2 || sameCard(cards[0], cards[1])) throw new Error('Genau zwei Karten drücken');
    const hand = this.hands[seat];
    for (const c of cards) {
      const i = hand.findIndex((h) => sameCard(h, c));
      if (i < 0) throw new Error('Karte nicht auf der Hand');
      hand.splice(i, 1);
    }
    this.discarded = cards.slice();
    this.phase = 'declare';
  }

  declare(seat: number, decl: Declaration): void {
    this.require('declare', seat);
    const hand = !this.pickedUpSkat;
    if (decl.hand !== hand) throw new Error(hand ? 'Handspiel muss als Hand angesagt werden' : 'Nach Skataufnahme kein Handspiel');
    if (decl.kind !== 'N' && (decl.schneiderAnnounced || decl.schwarzAnnounced) && !hand) {
      throw new Error('Schneider/Schwarz ansagen geht nur beim Handspiel');
    }
    if (decl.kind !== 'N' && decl.ouvert && !hand) throw new Error('Farb-/Grand Ouvert nur als Handspiel');
    if (decl.kind === 'N' && (decl.schneiderAnnounced || decl.schwarzAnnounced)) {
      throw new Error('Beim Nullspiel gibt es keine Ansagen');
    }
    this.declaration = { ...decl };
    if (decl.kind !== 'N' && decl.ouvert) {
      this.declaration.schneiderAnnounced = true;
      this.declaration.schwarzAnnounced = true;
    }
    if (decl.schwarzAnnounced) this.declaration.schneiderAnnounced = true;
    this.kind = decl.kind;
    if (this.rules.kontra) {
      this.phase = 'kontra';
      this.kontraAsked = [];
    } else {
      this.startPlay();
    }
  }

  // ---- Kontra / Re ---------------------------------------------------

  private nextKontraSeat(): number | null {
    for (let i = 0; i < 3; i++) {
      const s = (this.forehand + i) % 3;
      if (s !== this.declarer && !this.kontraAsked.includes(s)) return s;
    }
    return null;
  }

  sayKontra(seat: number, yes: boolean): void {
    this.require('kontra', seat);
    this.kontraAsked.push(seat);
    if (yes) {
      this.kontra = true;
      this.kontraBy = seat;
      this.phase = 're';
      return;
    }
    if (this.nextKontraSeat() === null) this.startPlay();
  }

  sayRe(seat: number, yes: boolean): void {
    this.require('re', seat);
    this.re = yes;
    this.startPlay();
  }

  // ---- Play ----------------------------------------------------------

  private startPlay(): void {
    this.phase = 'play';
    this.currentTrick = { leader: this.forehand, cards: [], seats: [] };
  }

  toPlay(): number | null {
    if (this.phase !== 'play' || !this.currentTrick) return null;
    return (this.currentTrick.leader + this.currentTrick.cards.length) % 3;
  }

  legalMoves(seat: number): Card[] {
    if (this.phase !== 'play' || this.toPlay() !== seat || !this.kind) return [];
    return legalMoves(this.hands[seat], this.currentTrick!.cards, this.kind);
  }

  /** Plays a card. Returns the completed trick if this card closed one. */
  play(seat: number, card: Card): Trick | null {
    this.require('play', seat);
    if (this.toPlay() !== seat) throw new Error(`Spieler ${seat} ist nicht dran`);
    const hand = this.hands[seat];
    const t = this.currentTrick!;
    if (!isLegal(card, hand, t.cards, this.kind!)) throw new Error('Farbe muss bedient werden');
    hand.splice(
      hand.findIndex((c) => sameCard(c, card)),
      1,
    );
    t.cards.push(card);
    t.seats.push(seat);
    if (t.cards.length < 3) return null;

    const wi = trickWinnerIndex(t.cards, this.kind!);
    const trick: Trick = {
      leader: t.leader,
      cards: t.cards,
      seats: t.seats,
      winner: t.seats[wi],
      points: sumPoints(t.cards),
    };
    this.tricks.push(trick);
    const nullLost = this.kind === 'N' && trick.winner === this.declarer;
    if (this.tricks.length === 10 || nullLost) {
      this.currentTrick = null;
      this.finishPlay();
    } else {
      this.currentTrick = { leader: trick.winner, cards: [], seats: [] };
    }
    return trick;
  }

  /** Points taken in tricks per seat (Skat not included). */
  trickPoints(): [number, number, number] {
    const p: [number, number, number] = [0, 0, 0];
    for (const t of this.tricks) p[t.winner] += t.points;
    return p;
  }

  private finishPlay(): void {
    this.phase = 'done';
    const tp = this.trickPoints();
    if (this.kind === 'R') {
      // House rule: the Skat goes to whoever takes the last trick.
      const last = this.tricks[this.tricks.length - 1];
      tp[last.winner] += sumPoints(this.skat);
      const r = settleRamsch(tp, this.rules.ramschFlat);
      const names = r.losers.map((s) => `Spieler ${s}`).join(' und ');
      this.record = {
        dealer: this.dealer,
        kind: 'R',
        declarer: null,
        bid: 0,
        declaration: null,
        bock: this.bock,
        kontra: false,
        re: false,
        scores: r.scores,
        result: null,
        ramsch: r,
        declarerPoints: null,
        bockTriggers: [],
        summary: `Ramsch: ${names} verliert mit ${Math.max(...tp)} Augen (-${this.rules.ramschFlat})`,
      };
      return;
    }

    const d = this.declarer!;
    const decl = this.declaration!;
    const declarerPoints = tp[d] + sumPoints(this.discarded);
    const declarerTricks = this.tricks.filter((t) => t.winner === d).length;
    const outcome: PlayOutcome = {
      declarerPoints,
      declarerTricks,
      defenderTricks: this.tricks.length - declarerTricks,
    };
    const all = [...this.initialDeal.hands[d], ...this.initialDeal.skat];
    const result = settleGame(decl, this.bidValue, all, outcome, {
      kontra: this.kontra,
      re: this.re,
      bock: this.bock,
    });
    const scores: [number, number, number] = [0, 0, 0];
    scores[d] = result.score;
    const triggers: BockTrigger[] = [];
    if (decl.kind !== 'N' && declarerPoints === 60 && this.tricks.length === 10) triggers.push('60:60');
    if (this.kontra && !result.won) triggers.push('Kontra: Spieler verliert');
    if (this.re) triggers.push('Re');
    this.record = {
      dealer: this.dealer,
      kind: decl.kind,
      declarer: d,
      bid: this.bidValue,
      declaration: decl,
      bock: this.bock,
      kontra: this.kontra,
      re: this.re,
      scores,
      result,
      ramsch: null,
      declarerPoints: decl.kind === 'N' ? null : declarerPoints,
      bockTriggers: triggers,
      summary: `${result.won ? 'gewonnen' : 'verloren'}: ${result.reason}, ${result.score > 0 ? '+' : ''}${result.score}`,
    };
  }

  private finishPassed(): void {
    this.phase = 'done';
    this.record = {
      dealer: this.dealer,
      kind: 'R',
      declarer: null,
      bid: 0,
      declaration: null,
      bock: this.bock,
      kontra: false,
      re: false,
      scores: [0, 0, 0],
      result: null,
      ramsch: null,
      declarerPoints: null,
      bockTriggers: [],
      summary: 'Eingepasst',
    };
  }

  private require(phase: Phase, seat?: number): void {
    if (this.phase !== phase) throw new Error(`Aktion in Phase ${this.phase} nicht möglich (erwartet ${phase})`);
    if (seat !== undefined && this.actor() !== seat) throw new Error(`Spieler ${seat} ist nicht dran`);
  }
}

export function shuffledDeck(seed: number): Card[] {
  const rng = createRng(seed);
  const deck = createDeck();
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
