// Reizen per ISkO: Mittelhand sagt Vorhand, then Hinterhand sagt the survivor.
// If nobody bids, Vorhand may still play at 18; otherwise the hand is ramsched.
import { BID_VALUES } from './scoring';

export type BidAction = 'bid' | 'respond' | 'final';

export interface BidTurn {
  seat: number;
  action: BidAction; // bid: say a value or pass; respond: hold ("ja") or pass; final: Vorhand plays 18 or passes
  value: number; // value that would be said (bid/final) or that must be held (respond)
}

export interface BidEvent {
  seat: number;
  text: string;
}

export class Bidding {
  readonly fore: number;
  readonly middle: number;
  readonly rear: number;
  highest = 0;
  winner: number | null = null;
  done = false;
  readonly log: BidEvent[] = [];
  private stage: 1 | 2 | 3 = 1;
  private bidder: number;
  private listener: number;
  private awaiting: BidAction = 'bid';

  constructor(dealer: number) {
    this.fore = (dealer + 1) % 3;
    this.middle = (dealer + 2) % 3;
    this.rear = dealer;
    this.bidder = this.middle;
    this.listener = this.fore;
  }

  turn(): BidTurn | null {
    if (this.done) return null;
    if (this.awaiting === 'respond') return { seat: this.listener, action: 'respond', value: this.highest };
    if (this.awaiting === 'final') return { seat: this.fore, action: 'final', value: 18 };
    return { seat: this.bidder, action: 'bid', value: this.nextValue() };
  }

  nextValue(): number {
    return BID_VALUES.find((v) => v > this.highest)!;
  }

  /** Say a value (bidder) or play at 18 (Vorhand when nobody bid). */
  bid(seat: number, value?: number): void {
    const t = this.expect(seat);
    if (t.action === 'final') {
      this.highest = 18;
      this.log.push({ seat, text: '18 (spielt)' });
      this.finish(seat);
      return;
    }
    if (t.action !== 'bid') throw new Error('Jetzt ist kein Reizgebot dran');
    const v = value ?? this.nextValue();
    if (v <= this.highest || !BID_VALUES.includes(v)) throw new Error(`Ungültiges Gebot ${v}`);
    this.highest = v;
    this.log.push({ seat, text: String(v) });
    this.awaiting = 'respond';
  }

  hold(seat: number): void {
    const t = this.expect(seat);
    if (t.action !== 'respond') throw new Error('Jetzt ist kein Halten dran');
    this.log.push({ seat, text: 'ja' });
    this.awaiting = 'bid';
  }

  pass(seat: number): void {
    const t = this.expect(seat);
    this.log.push({ seat, text: 'passe' });
    if (t.action === 'final') {
      this.finish(null);
      return;
    }
    const survivor = t.action === 'bid' ? this.listener : this.bidder;
    if (this.stage === 1) {
      this.stage = 2;
      this.bidder = this.rear;
      this.listener = survivor;
      this.awaiting = 'bid';
      return;
    }
    // Stage 2
    if (this.highest > 0) {
      this.finish(survivor);
    } else {
      // Nobody has bid: Vorhand (necessarily the survivor) may play 18.
      this.stage = 3;
      this.awaiting = 'final';
    }
  }

  private finish(winner: number | null): void {
    this.winner = winner;
    this.done = true;
  }

  private expect(seat: number): BidTurn {
    const t = this.turn();
    if (!t) throw new Error('Das Reizen ist beendet');
    if (t.seat !== seat) throw new Error(`Spieler ${seat} ist nicht dran`);
    return t;
  }
}
