import { describe, expect, it } from 'vitest';
import { Bidding } from '../src/engine/bidding';

describe('Bidding (dealer = seat 2 => Vorhand 0, Mittelhand 1, Hinterhand 2)', () => {
  it('everybody passes => no winner', () => {
    const b = new Bidding(2);
    b.pass(1);
    b.pass(2);
    expect(b.turn()).toEqual({ seat: 0, action: 'final', value: 18 });
    b.pass(0);
    expect(b.done).toBe(true);
    expect(b.winner).toBeNull();
  });
  it('Vorhand may play 18 if nobody bids', () => {
    const b = new Bidding(2);
    b.pass(1);
    b.pass(2);
    b.bid(0);
    expect(b.winner).toBe(0);
    expect(b.highest).toBe(18);
  });
  it('Mittelhand outbids Vorhand, Hinterhand passes', () => {
    const b = new Bidding(2);
    b.bid(1, 18);
    b.hold(0);
    b.bid(1, 20);
    b.pass(0);
    expect(b.turn()).toEqual({ seat: 2, action: 'bid', value: 22 });
    b.pass(2);
    expect(b.winner).toBe(1);
    expect(b.highest).toBe(20);
  });
  it('Hinterhand wins against the survivor', () => {
    const b = new Bidding(2);
    b.bid(1, 18);
    b.pass(0);
    b.bid(2, 20);
    b.hold(1);
    b.bid(2, 22);
    b.pass(1);
    expect(b.winner).toBe(2);
    expect(b.highest).toBe(22);
  });
  it('rejects out-of-turn actions', () => {
    const b = new Bidding(2);
    expect(() => b.bid(0, 18)).toThrow();
  });
});
