// Double-dummy solver: exact card play with all hands open.
// Alpha-beta search with a transposition table at trick boundaries and
// pruning of equivalent cards (e.g. 7-8-9 of a suit held by one player).
import { Card, RANKS, SUITS, points } from '../engine/cards';
import { GameKind, effectiveSuit, strength } from '../engine/rules';

export const cardIndex = (c: Card): number => SUITS.indexOf(c.suit) * 8 + RANKS.indexOf(c.rank);
export const indexCard = (i: number): Card => ({ suit: SUITS[i >> 3], rank: RANKS[i & 7] });

export function maskOf(cards: readonly Card[]): number {
  let m = 0;
  for (const c of cards) m |= 1 << cardIndex(c);
  return m >>> 0;
}

export function cardsOf(mask: number): Card[] {
  const out: Card[] = [];
  for (let i = 0; i < 32; i++) if (mask & (1 << i)) out.push(indexCard(i));
  return out;
}

function popcount(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export interface SolveState {
  hands: [number, number, number]; // bitmasks per seat
  trickCards: number[]; // card indices already in the current trick
  trickSeats: number[];
  leader: number;
}

/**
 * Value semantics:
 * - Farbspiel / Grand: points the declarer still takes (current trick included).
 * - Null: number of tricks the declarer still takes (0 means Null is won).
 * - Ramsch: points the "declarer" (here: the viewer) still takes, including
 *   the Skat for the last trick. Paranoid model: the other two players both
 *   try to load points onto the viewer.
 * The declarer maximizes in trump games, minimizes in Null and Ramsch.
 */
export class DoubleDummySolver {
  readonly kind: GameKind;
  /** Ramsch only: Skat points that go to whoever wins the last trick. */
  skatPoints = 0;
  readonly declarer: number;
  nodes = 0;
  private eff = new Int8Array(32);
  private str = new Int16Array(32);
  private pts = new Int8Array(32);
  private effMask = new Uint32Array(5);
  private tt = new Map<number, number>(); // key -> packed (lo << 8 | hi)
  private bestMove = new Map<number, number>(); // key -> card that caused the cutoff
  private hands: number[] = [0, 0, 0];
  private world: number[] = [0, 0, 0];
  private scoreBuf: Float64Array[] = Array.from({ length: 40 }, () => new Float64Array(32));
  private trick: number[] = [];
  private seats: number[] = [];

  constructor(kind: GameKind, declarer: number) {
    this.kind = kind;
    this.declarer = declarer;
    for (let i = 0; i < 32; i++) {
      const c = indexCard(i);
      const e = effectiveSuit(c, kind);
      this.eff[i] = e === 'T' ? 4 : SUITS.indexOf(e);
      this.str[i] = strength(c, kind);
      this.pts[i] = points(c);
      this.effMask[this.eff[i]] |= 1 << i;
    }
  }

  /** Exact value of the position (see class comment). */
  solve(s: SolveState): number {
    this.prepare(s);
    const max = this.kind === 'N' ? 10 : 120;
    return this.search(0, max + 1, s.leader);
  }

  private prepare(s: SolveState): void {
    this.hands = [s.hands[0] >>> 0, s.hands[1] >>> 0, s.hands[2] >>> 0];
    // The table is keyed by the remaining cards only, which is valid only
    // while every card stays with the same seat. New deal => new table.
    for (let i = 0; i < 3; i++) {
      if ((this.hands[i] & ~this.world[i]) !== 0) {
        this.tt.clear();
        this.bestMove.clear();
        this.world = [this.hands[0], this.hands[1], this.hands[2]];
        break;
      }
    }
    this.trick = s.trickCards.slice();
    this.seats = s.trickSeats.slice();
  }

  /**
   * Null-window test: is the value >= target? Much cheaper than an exact
   * solve because the alpha-beta window is minimal.
   */
  reaches(s: SolveState, target: number): boolean {
    this.prepare(s);
    return this.search(target - 1, target, s.leader) >= target;
  }

  /** Value after playing `card` by the player to move. */
  solveMove(s: SolveState, card: number): number {
    const toMove = (s.leader + s.trickCards.length) % 3;
    const hands: [number, number, number] = [s.hands[0], s.hands[1], s.hands[2]];
    hands[toMove] &= ~(1 << card);
    const trickCards = [...s.trickCards, card];
    const trickSeats = [...s.trickSeats, toMove];
    if (trickCards.length < 3) {
      return this.solve({ hands, trickCards, trickSeats, leader: s.leader });
    }
    const w = trickSeats[this.winnerIdx(trickCards)];
    const v = this.trickValue(trickCards, w, (hands[0] | hands[1] | hands[2]) === 0);
    return v + this.solve({ hands, trickCards: [], trickSeats: [], leader: w });
  }

  clearCache(): void {
    this.tt.clear();
    this.bestMove.clear();
    this.world = [0, 0, 0];
  }

  private trickValue(cards: number[], winner: number, last = false): number {
    if (winner !== this.declarer) return 0;
    if (this.kind === 'N') return 1;
    const p = this.pts[cards[0]] + this.pts[cards[1]] + this.pts[cards[2]];
    return this.kind === 'R' && last ? p + this.skatPoints : p;
  }

  /** Exact value by bisection over null-window tests (reuses the table). */
  value(s: SolveState): number {
    let lo = 0;
    let hi = this.kind === 'N' ? 10 : 120 + this.skatPoints;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.reaches(s, mid)) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  private winnerIdx(cards: number[]): number {
    const led = this.eff[cards[0]];
    let best = 0;
    for (let i = 1; i < cards.length; i++) {
      const a = cards[i];
      const b = cards[best];
      const ea = this.eff[a];
      const eb = this.eff[b];
      if (ea === eb) {
        if (this.str[a] > this.str[b]) best = i;
      } else if (ea === 4 || (ea === led && eb !== 4 && eb !== led)) {
        best = i;
      }
    }
    return best;
  }

  private maximizer(seat: number): boolean {
    return (seat === this.declarer) !== (this.kind === 'N' || this.kind === 'R');
  }

  private search(alpha: number, beta: number, leader: number): number {
    this.nodes++;
    const atStart = this.trick.length === 0;
    const remaining = (this.hands[0] | this.hands[1] | this.hands[2]) >>> 0;
    if (atStart && remaining === 0) return 0;

    // Trivial bounds: the value lies in [0, everything still in play].
    let upper: number;
    if (this.kind === 'N') {
      upper = Math.ceil((popcount(remaining) + this.trick.length) / 3);
    } else {
      upper = 0;
      let m = remaining;
      while (m) {
        const i = 31 - Math.clz32(m);
        m &= ~(1 << i);
        upper += this.pts[i];
      }
      for (const c of this.trick) upper += this.pts[c];
      if (this.kind === 'R') upper += this.skatPoints;
    }
    if (beta <= 0) return 0;
    if (alpha >= upper) return upper;

    let key = 0;
    const a0 = alpha;
    const b0 = beta;
    if (atStart) {
      key = remaining * 4 + leader;
      const e = this.tt.get(key);
      if (e !== undefined) {
        const lo = e >> 8;
        const hi = e & 0xff;
        if (lo === hi) return lo;
        if (lo >= beta) return lo;
        if (hi <= alpha) return hi;
        if (lo > alpha) alpha = lo;
        if (hi < beta) beta = hi;
      }
    }

    const seat = (leader + this.trick.length) % 3;
    let inPlay = remaining;
    for (const c of this.trick) inPlay |= 1 << c;
    const moves = this.moves(seat, inPlay >>> 0);
    if (atStart) {
      const hint = this.bestMove.get(key);
      if (hint !== undefined) {
        const i = moves.indexOf(hint);
        if (i > 0) {
          moves.splice(i, 1);
          moves.unshift(hint);
        }
      }
    }
    let bestCard = moves[0];
    const isMax = this.maximizer(seat);
    let best = isMax ? -1 : 1000;
    for (const m of moves) {
      this.hands[seat] &= ~(1 << m);
      this.trick.push(m);
      this.seats.push(seat);
      let v: number;
      if (this.trick.length === 3) {
        const cards = this.trick;
        const seats = this.seats;
        const w = seats[this.winnerIdx(cards)];
        const tv = this.trickValue(cards, w, (this.hands[0] | this.hands[1] | this.hands[2]) === 0);
        this.trick = [];
        this.seats = [];
        v = tv + this.search(alpha - tv, beta - tv, w);
        this.trick = cards;
        this.seats = seats;
      } else {
        v = this.search(alpha, beta, leader);
      }
      this.trick.pop();
      this.seats.pop();
      this.hands[seat] |= 1 << m;
      if (isMax) {
        if (v > best) {
          best = v;
          bestCard = m;
        }
        if (best > alpha) alpha = best;
      } else {
        if (v < best) {
          best = v;
          bestCard = m;
        }
        if (best < beta) beta = best;
      }
      if (alpha >= beta) break;
    }

    if (atStart) {
      const prev = this.tt.get(key);
      let lo = prev !== undefined ? prev >> 8 : 0;
      let hi = prev !== undefined ? prev & 0xff : 255;
      if (best <= a0) hi = Math.min(hi, best);
      else if (best >= b0) lo = Math.max(lo, best);
      else lo = hi = best;
      this.tt.set(key, (lo << 8) | hi);
      this.bestMove.set(key, bestCard);
    }
    return best;
  }

  /** Legal moves, ordered, with equivalent cards removed. */
  private moves(seat: number, remaining: number): number[] {
    let mask = this.hands[seat];
    if (this.trick.length > 0) {
      const follow = mask & this.effMask[this.eff[this.trick[0]]];
      if (follow) mask = follow;
    }
    const list: number[] = [];
    for (let i = 0; i < 32; i++) if (mask & (1 << i)) list.push(i);
    // Sort by effective suit, then strength descending.
    list.sort((a, b) => this.eff[a] - this.eff[b] || this.str[b] - this.str[a]);
    const out: number[] = [];
    for (let k = 0; k < list.length; k++) {
      const c = list[k];
      if (out.length > 0) {
        const p = out[out.length - 1];
        if (this.eff[p] === this.eff[c] && this.pts[p] === this.pts[c] && !this.between(p, c, remaining)) continue;
      }
      out.push(c);
    }
    // Heuristic order, the main lever for alpha-beta speed.
    const score = this.scoreBuf[this.trick.length + 3 * (10 - popcount(this.hands[seat]))] ?? new Float64Array(32);
    if (this.trick.length === 0) {
      for (const c of out) score[c] = this.str[c] + this.pts[c] * 2;
    } else {
      const wi = this.winnerIdx(this.trick);
      const wCard = this.trick[wi];
      const mySide = this.maximizer(seat);
      const ownWinning = this.maximizer(this.seats[wi]) === mySide;
      const led = this.eff[this.trick[0]];
      for (const c of out) {
        const beats =
          this.eff[c] === this.eff[wCard] ? this.str[c] > this.str[wCard] : this.eff[c] === 4 || (this.eff[c] === led && this.eff[wCard] !== 4 && this.eff[wCard] !== led);
        let sc: number;
        if (this.kind === 'N') {
          // Declarer wants to stay below, defenders want to stay below as well
          // unless the declarer is winning. Keep it simple: low cards first for
          // the declarer, high cards first otherwise.
          sc = seat === this.declarer ? (beats ? -100 : this.str[c]) : beats ? 50 - this.str[c] : this.str[c];
        } else if (ownWinning) {
          sc = beats ? this.pts[c] - 20 : this.pts[c] * 2; // schmieren
        } else if (beats) {
          sc = 100 - this.str[c] + this.pts[c] * 2; // win cheaply, take points
        } else {
          sc = -this.pts[c] * 2 - this.str[c] * 0.1; // throw low
        }
        score[c] = sc;
      }
    }
    out.sort((a, b) => score[b] - score[a]);
    return out;
  }

  /** Is there a remaining card of the same effective suit strictly between a and b? */
  private between(a: number, b: number, remaining: number): boolean {
    const hi = Math.max(this.str[a], this.str[b]);
    const lo = Math.min(this.str[a], this.str[b]);
    let m = remaining & this.effMask[this.eff[a]];
    while (m) {
      const i = 31 - Math.clz32(m);
      m &= ~(1 << i);
      const s = this.str[i];
      if (s > lo && s < hi) return true;
    }
    return false;
  }
}
