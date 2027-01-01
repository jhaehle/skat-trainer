// Joerg's rule collection ("Skat-Regelsammlung, Niveau Fortgeschritten") as
// checks. Each check only uses what the player knows at the table. A rule is
// reported only when it is clearly broken and another legal choice would have
// respected the whole collection, so forced plays are never blamed.
import { Card, SUITS, Suit, cardId, createDeck, points, sameCard } from '../engine/cards';
import { GameKind, beats, effectiveSuit, isTrump, legalMoves, strength } from '../engine/rules';
import type { Observation } from './analyze';

export interface Violation {
  /** Short rule name as shown to the player. */
  rule: string;
  /** Why this choice breaks it, one sentence. */
  why: string;
}

interface Context {
  kind: GameKind;
  hand: Card[];
  legal: Card[];
  trick: Card[];
  /** Cards the player cannot see: other hands and an unknown Skat. */
  unseen: Card[];
  isDeclarer: boolean;
  /** Declarer's position in this trick: 0 = leads, 2 = last. */
  declarerPos: number;
  obs: Observation;
}

const isHigh = (c: Card) => c.rank === 'A' || c.rank === 'T';
const isLow = (c: Card) => c.rank === '7' || c.rank === '8' || c.rank === '9';
const isPicture = (c: Card) => c.rank === 'K' || c.rank === 'Q';

function context(obs: Observation): Context {
  const hand = obs.hands[obs.viewer]!;
  const seen = [...hand, ...obs.tricks.flatMap((t) => t.cards), ...obs.current.cards, ...(obs.skat ?? [])];
  return {
    kind: obs.kind,
    hand,
    legal: legalMoves(hand, obs.current.cards, obs.kind),
    trick: obs.current.cards,
    unseen: createDeck().filter((c) => !seen.some((s) => sameCard(s, c))),
    isDeclarer: obs.viewer === obs.declarer,
    declarerPos: (obs.declarer - obs.current.leader + 3) % 3,
    obs,
  };
}

/** Cards of a plain suit (no trumps) among `cards`. */
function plain(cards: readonly Card[], suit: Suit, kind: GameKind): Card[] {
  return cards.filter((c) => c.suit === suit && !isTrump(c, kind));
}

function playedBy(obs: Observation, seat: number): Card[] {
  return [...obs.tricks, obs.current].flatMap((t) => t.cards.filter((_, i) => t.seats[i] === seat));
}

/** Cards led so far, with the seat that led them. */
function leads(obs: Observation): { seat: number; card: Card }[] {
  return obs.tricks.map((t) => ({ seat: t.seats[0], card: t.cards[0] }));
}

function winnerIndex(trick: readonly Card[], kind: GameKind): number {
  const led = effectiveSuit(trick[0], kind);
  let w = 0;
  for (let i = 1; i < trick.length; i++) if (beats(trick[i], trick[w], led, kind)) w = i;
  return w;
}

// ---- Declarer ------------------------------------------------------------

function declarerLead(x: Context, card: Card): Violation[] {
  const { kind, hand, unseen } = x;
  const out: Violation[] = [];
  const suit = isTrump(card, kind) ? [] : plain(hand, card.suit, kind);
  if (kind === 'G') {
    if (card.rank === 'T' && suit.length === 1 && unseen.some((u) => u.suit === card.suit && u.rank === 'A')) {
      out.push({ rule: 'Keine blanke 10 anspielen', why: 'Das Ass ist noch draußen, die blanke 10 geht verloren. Warte, bis die Gegner die Farbe bringen.' });
    }
    const jacksLeft = hand.filter((c) => c.rank === 'J').length;
    const jacksPlayed = playedBy(x.obs, x.obs.viewer).filter((c) => c.rank === 'J').length;
    if (card.rank === 'J' && jacksLeft === 1 && jacksPlayed === 1) {
      const open = SUITS.find((s) => plain(hand, s, kind).length >= 3 && hasGap(plain(hand, s, kind), unseen, kind));
      if (open) out.push({ rule: 'Unter als Übergang behalten', why: 'Deine lange Farbe hat noch eine Lücke. Spiel sie erst frei und behalte den letzten Unter als sicheren Einstich.' });
    }
    return out;
  }
  if (isTrump(card, kind) || !unseen.some((u) => isTrump(u, kind))) return out;
  const trumps = hand.filter((c) => isTrump(c, kind));
  // With four trumps or fewer the collection leaves the choice open.
  if (trumps.length < 5) return out;
  if (suit.length >= 3 && suit.some(isHigh)) {
    out.push({ rule: 'Lange Fehlfarbe: erst Trumpf ziehen', why: `Du hast ${trumps.length} Trümpfe, und die Gegner können deine lange Farbe noch stechen.` });
    return out;
  }
  const holdsTop = unseen.every((u) => !isTrump(u, kind) || trumps.some((t) => strength(t, kind) > strength(u, kind)));
  // Luring the ace with a King or Ober early is a rule of its own.
  const luresAce = suit.some(isPicture) && !suit.some((c) => c.rank === 'A') && unseen.some((u) => u.suit === card.suit && u.rank === 'A');
  if (holdsTop && !luresAce) {
    out.push({ rule: 'Trumpf ziehen', why: `Du hast ${trumps.length} Trümpfe mit der Spitze, und die Gegner haben noch Trumpf zum Stechen.` });
  }
  return out;
}

/** True if the opponents can still win a trick in a suit we want to run. */
function hasGap(mine: Card[], unseen: Card[], kind: GameKind): boolean {
  const theirs = plain(unseen, mine[0].suit, kind);
  if (!theirs.length) return false;
  const top = Math.max(...theirs.map((c) => strength(c, kind)));
  const needed = Math.min(mine.length, theirs.length);
  return mine.filter((c) => strength(c, kind) > top).length < needed;
}

function declarerFollow(x: Context, card: Card): Violation[] {
  const { kind, hand, unseen, trick } = x;
  if (kind === 'G' || trick.length !== 1) return [];
  const ruffs = isTrump(card, kind) && !isTrump(trick[0], kind);
  if (!ruffs || card.rank !== 'T' || !hand.some((c) => c.rank === 'J')) return [];
  if (!unseen.some((u) => isTrump(u, kind) && strength(u, kind) > strength(card, kind))) return [];
  return [{ rule: 'In Mittelhand hoch genug stechen', why: 'Hinterhand kann deine Trumpf-10 überstechen. Stich im Zweifel mit einem Unter.' }];
}

// ---- Defenders -----------------------------------------------------------

function defenderLead(x: Context, card: Card): Violation[] {
  const { kind, hand, unseen, obs } = x;
  const out: Violation[] = [];
  const old = leads(obs);
  const isNew = (s: Suit) => !old.some((l) => !isTrump(l.card, kind) && l.card.suit === s);
  const length = (s: Suit) => plain(hand, s, kind).length;
  const has = (s: Suit, rank: Card['rank']) => plain(hand, s, kind).some((c) => c.rank === rank);
  const mine = SUITS.filter((s) => length(s) > 0);

  if (kind === 'G') {
    // A-10-x is meant to stay together, so it does not count as the suit to build.
    const keep = (s: Suit) => length(s) === 3 && has(s, 'A') && has(s, 'T');
    const build = mine.filter((s) => !keep(s));
    const longest = Math.max(0, ...build.map(length));
    if (longest < 3) return out;
    const names = 'Bau deine längste Farbe auf, um dem Alleinspieler am Ende Stiche abzunehmen.';
    if (isTrump(card, kind)) out.push({ rule: 'Im Grand lange Farbe anspielen', why: `Ein Unter ist kein Ausspiel. ${names}` });
    else if (!isNew(card.suit)) return out;
    else if (keep(card.suit)) out.push({ rule: 'Ass-10-x nicht auseinanderreißen', why: 'Du hast eine andere lange Farbe, die du aufbauen kannst.' });
    else if (length(card.suit) < longest) out.push({ rule: 'Im Grand lange Farbe anspielen', why: names });
    return out;
  }

  if (isTrump(card, kind)) {
    // Exception: a declarer who was on lead but never drew trumps has few.
    const own = old.filter((l) => l.seat === obs.declarer);
    const fewTrumps = own.length > 0 && !own.some((l) => isTrump(l.card, kind));
    if (!fewTrumps && !drawsSafely(x, card)) {
      const fork = x.declarerPos === 1 ? ' Ausnahme: Du zerschlägst gezielt seine Gabel in Mittelhand.' : '';
      const top = isTopTrump(x, card) ? ' Deiner ist zwar der höchste, aber es sind noch zu viele draußen, und dein Partner kann welche davon haben.' : '';
      out.push({ rule: 'Als Gegenspieler kein Trumpf anspielen', why: `Trumpf hilft fast immer dem Alleinspieler.${top}${fork}` });
    }
    return out;
  }

  // Deutscher Skatverband: "Kurzer Weg, lange Farbe; langer Weg, kurze Farbe."
  // Joerg chose this wording over the reversed one in his collection.
  if (isNew(card.suit)) {
    const n = length(card.suit);
    const fresh = mine.filter(isNew);
    if (x.declarerPos === 1 && n <= 2 && fresh.some((s) => length(s) >= 3)) {
      out.push({ rule: 'Kurzer Weg, lange Farbe', why: 'Der Alleinspieler sitzt in Mittelhand. Spiel deine lange Farbe an, nicht die kurze.' });
    } else if (x.declarerPos === 2 && n >= 3 && fresh.some((s) => length(s) <= 2)) {
      out.push({ rule: 'Langer Weg, kurze Farbe', why: 'Der Alleinspieler sitzt in Hinterhand. Spiel deine kurze Farbe an, nicht die lange.' });
    }
  }
  if (x.declarerPos === 2 && isFork(plain(hand, card.suit, kind), unseen)) {
    out.push({ rule: 'Gabel hinter dem Alleinspieler halten', why: 'Du sitzt hinter ihm. Halte die Gabel zusammen und lass ihn die Farbe anspielen.' });
  }
  return out;
}

/** No trump the player cannot see beats this one. */
function isTopTrump({ kind, unseen }: Context, card: Card): boolean {
  return isTrump(card, kind) && !unseen.some((u) => isTrump(u, kind) && strength(u, kind) > strength(card, kind));
}

/**
 * Joerg's exception: with the highest remaining trumps a defender may draw the
 * declarer's. Holding the top one is not enough, because the lead also costs the
 * partner a trump. In simulated deals it paid off once the partner had shown to
 * be out of trumps, or when our top trumps leave at most one other trump out.
 */
function drawsSafely(x: Context, card: Card): boolean {
  const { kind, hand, unseen, obs } = x;
  if (!isTopTrump(x, card)) return false;
  const partner = 3 - obs.viewer - obs.declarer;
  const partnerVoid = obs.tricks.some((t) => isTrump(t.cards[0], kind) && !isTrump(t.cards[t.seats.indexOf(partner)], kind));
  const out = unseen.filter((u) => isTrump(u, kind)).length;
  return partnerVoid || out - hand.filter((c) => isTopTrump(x, c)).length <= 1;
}

/** Ass-Ober or 10-Ober with a card in between still out. */
function isFork(mine: Card[], unseen: Card[]): boolean {
  if (!mine.length) return false;
  const has = (r: Card['rank']) => mine.some((c) => c.rank === r);
  const out = (r: Card['rank']) => unseen.some((u) => u.suit === mine[0].suit && u.rank === r);
  if (!has('Q') || has('K')) return false;
  if (has('A')) return !has('T') && (out('T') || out('K'));
  return has('T') && out('K');
}

function defenderFollow(x: Context, card: Card): Violation[] {
  const { kind, legal, unseen, trick, obs } = x;
  const led = effectiveSuit(trick[0], kind);
  const w = winnerIndex(trick, kind);
  const winning = trick[w];
  const partnerWins = obs.current.seats[w] !== obs.declarer;
  // Nobody still to play can beat the winning card (only the declarer matters
  // behind a winning partner, but we do not know who holds what).
  const settled = trick.length === 2 || !unseen.some((u) => beats(u, winning, led, kind));
  const overruffs = (c: Card) => isTrump(c, kind) && beats(c, winning, led, kind);

  if (partnerWins && settled) {
    if (overruffs(card)) {
      return [{ rule: 'Partner nicht unnötig überstechen', why: 'Der Stich gehörte ihm schon sicher. Ausnahme: Du musst zwingend ans Ausspiel.' }];
    }
    const options = legal.filter((c) => !overruffs(c));
    const bareTen = (c: Card) => c.rank === 'T' && unseen.some((u) => u.suit === c.suit && u.rank === 'A');
    if (card.rank === 'T') return [];
    if (options.some(bareTen)) {
      return [{ rule: 'Richtig schmieren: zuerst die 10', why: 'Der Stich gehört sicher deinem Partner, und deine 10 ist ohne Ass ungeschützt.' }];
    }
    const picture = options.some(isPicture);
    if (card.rank === 'A' && !isTrump(card, kind) && !aceInDanger(x, card)) {
      const instead = picture ? 'Schmier König oder Ober.' : 'Wirf es nur ab, wenn es sonst gestochen würde.';
      return [{ rule: 'Ass nicht verschenken', why: `Ein Ass ist ein eigener Stich. ${instead}` }];
    }
    if (points(card) < 3 && picture) {
      return [{ rule: 'Richtig schmieren', why: 'Der Stich gehört sicher deinem Partner. Gib ihm König oder Ober mit.' }];
    }
    return [];
  }

  if (!partnerWins && settled && effectiveSuit(card, kind) !== led && !isTrump(card, kind) && points(card) > 0) {
    if (legal.some((c) => isLow(c) && !isTrump(c, kind))) {
      return [{ rule: 'Lusche abwerfen', why: 'Der Stich geht an den Alleinspieler. Wirf eine 7, 8 oder 9 ab statt Augen.' }];
    }
  }
  return [];
}

/** Would the declarer probably ruff this ace if we kept it? */
function aceInDanger(x: Context, ace: Card): boolean {
  const { kind, unseen, obs } = x;
  if (!unseen.some((u) => isTrump(u, kind))) return false;
  const declarerVoid = [...obs.tricks, obs.current].some((t) => {
    if (!t.cards.length || effectiveSuit(t.cards[0], kind) !== ace.suit) return false;
    const i = t.seats.indexOf(obs.declarer);
    return i > 0 && effectiveSuit(t.cards[i], kind) !== ace.suit;
  });
  return declarerVoid || plain(unseen, ace.suit, kind).length <= 3;
}

// ---- Ramsch --------------------------------------------------------------

function ramschLead(x: Context, card: Card): Violation[] {
  const { kind, hand, unseen } = x;
  if (card.rank === 'J') {
    if (card.suit === 'C') return [{ rule: 'Nie mit dem Eichel-Unter eröffnen', why: 'Den Stich bekommst du immer selbst.' }];
    const higher = unseen.some((u) => u.rank === 'J' && strength(u, kind) > strength(card, kind));
    if ((card.suit === 'D' || card.suit === 'H') && !higher) {
      return [{ rule: 'Kleine Unter früh spielen', why: 'Es ist kein höherer Unter mehr draußen, der dich überstechen muss.' }];
    }
    return [];
  }
  const suit = plain(hand, card.suit, kind);
  if (isHigh(card) && suit.length === 1) {
    return [{ rule: 'Blanke Volle nie anspielen', why: 'Wirf sie ab, sobald du eine Farbe nicht bedienen musst.' }];
  }
  const theirs = plain(unseen, card.suit, kind);
  const surelyUnder = theirs.length > 0 && theirs.every((u) => strength(u, kind) > strength(card, kind));
  const lowLead = SUITS.some((s) => plain(hand, s, kind).length >= 3 && plain(hand, s, kind).some(isLow));
  if (!isLow(card) && !surelyUnder && lowLead) {
    return [{ rule: 'Von unten nach oben anspielen', why: 'Du hast eine lange Farbe mit 7, 8 oder 9. Damit bleibst du drunter.' }];
  }
  return [];
}

function ramschFollow(x: Context, card: Card): Violation[] {
  const { kind, hand, legal, trick } = x;
  const led = effectiveSuit(trick[0], kind);
  const follows = effectiveSuit(card, kind) === led;
  const suit = isTrump(card, kind) ? [] : plain(hand, card.suit, kind);
  if (!follows && !legal.some((c) => effectiveSuit(c, kind) === led)) {
    const bare = legal.some((c) => isHigh(c) && plain(hand, c.suit, kind).length === 1);
    if (bare && !isHigh(card)) {
      return [{ rule: 'Blanke Volle abwerfen', why: 'Du musst nicht bedienen. Das ist die Gelegenheit, die blanke 10 oder das blanke Ass loszuwerden.' }];
    }
  }
  // Keep a 7 or 8 as exit in long suits, unless it was needed to stay under.
  const exit = (c: Card) => c.rank === '7' || c.rank === '8';
  if (hand.length >= 5 && exit(card) && suit.length >= 3 && suit.filter(exit).length === 1) {
    const winning = trick[winnerIndex(trick, kind)];
    if (legal.some((c) => !exit(c) && !beats(c, winning, led, kind))) {
      return [{ rule: 'Ausstieg behalten', why: 'Das war deine letzte 7 oder 8 in einer langen Farbe, und du hättest auch höher drunter bleiben können.' }];
    }
  }
  return [];
}

// ---- Public API ----------------------------------------------------------

function breaks(x: Context, card: Card): Violation[] {
  const lead = x.trick.length === 0;
  if (x.kind === 'N') return []; // the collection does not cover Null
  if (x.kind === 'R') return lead ? ramschLead(x, card) : ramschFollow(x, card);
  if (x.isDeclarer) return lead ? declarerLead(x, card) : declarerFollow(x, card);
  return lead ? defenderLead(x, card) : defenderFollow(x, card);
}

/**
 * Rules broken by each legal card, keyed by card id. Empty when no legal card
 * respects all rules, because then the collection gives no clear advice.
 */
export function checkMoves(obs: Observation): Map<string, Violation[]> {
  const x = context(obs);
  const result = new Map<string, Violation[]>();
  for (const c of x.legal) {
    const v = breaks(x, c);
    if (v.length) result.set(cardId(c), v);
  }
  return result.size === x.legal.length ? new Map() : result;
}

/** Discard rules (suit games): bare tens and two half-hearted short suits. */
export function checkDiscard(twelve: readonly Card[], chosen: readonly [Card, Card], kind: GameKind, isForehand: boolean): Violation[] {
  if (kind === 'N' || kind === 'R' || kind === 'G') return [];
  const test = (pair: readonly Card[]): Violation[] => {
    const rest = twelve.filter((c) => !pair.some((p) => sameCard(p, c)));
    const out: Violation[] = [];
    const sides = SUITS.filter((s) => s !== kind).map((s) => ({ before: plain(twelve, s, kind), after: plain(rest, s, kind) }));
    if (!isForehand && sides.some((s) => s.after.length === 1 && s.after[0].rank === 'T')) {
      out.push({ rule: 'Sauber drücken: keine blanke 10', why: 'Du hast das Ausspiel nicht und lässt eine ungeschützte 10 stehen.' });
    }
    const half = sides.filter((s) => s.after.length === 2 && !s.after.some((c) => c.rank === 'A')).length;
    const freed = sides.some((s) => s.before.length > 0 && s.after.length === 0);
    if (half >= 2 && !freed) {
      out.push({ rule: 'Sauber drücken: Farbe freimachen', why: 'Du behältst zwei halbe Farben zu zweit. Eine davon ganz zu drücken ist fast immer stärker.' });
    }
    return out;
  };
  const mine = test(chosen);
  if (!mine.length) return [];
  const side = twelve.filter((c) => !isTrump(c, kind));
  const avoidable = side.some((a, i) => side.slice(i + 1).some((b) => test([a, b]).length === 0));
  return avoidable ? mine : [];
}
