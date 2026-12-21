// Own SVG drawings for a German-suited deck (Eichel, Grün, Rot, Schellen).
// Deliberately simple and not derived from any commercial card artwork.
import { Card, RANK_LABELS, Suit } from '../engine/cards';

export const SUIT_COLOR: Record<Suit, string> = {
  C: '#6b4423',
  S: '#2b8a3e',
  H: '#d62828',
  D: '#d9a400',
};

/** <symbol> definitions; insert once into the document. */
export const SUIT_DEFS = `
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
  <defs>
    <symbol id="suit-H" viewBox="0 0 100 100">
      <path d="M50 90 C22 68 6 50 6 31 C6 15 18 6 31 6 C40 6 47 11 50 19 C53 11 60 6 69 6 C82 6 94 15 94 31 C94 50 78 68 50 90Z" fill="#d62828" stroke="#8b0000" stroke-width="3"/>
      <path d="M26 22 C20 26 18 32 19 38" stroke="#ff9b9b" stroke-width="5" fill="none" stroke-linecap="round"/>
    </symbol>
    <symbol id="suit-D" viewBox="0 0 100 100">
      <circle cx="50" cy="52" r="40" fill="#f2c230" stroke="#8a5a00" stroke-width="3"/>
      <path d="M13 40 Q50 22 87 40 L84 50 Q50 33 16 50Z" fill="#d62828" stroke="#8a5a00" stroke-width="2"/>
      <circle cx="50" cy="74" r="7" fill="#5a3a00"/>
      <rect x="47" y="74" width="6" height="16" fill="#5a3a00"/>
      <circle cx="50" cy="10" r="6" fill="none" stroke="#8a5a00" stroke-width="4"/>
    </symbol>
    <symbol id="suit-S" viewBox="0 0 100 100">
      <path d="M50 97 L50 84" stroke="#1b5e20" stroke-width="6" stroke-linecap="round"/>
      <path d="M50 84 C18 74 6 48 14 18 C30 26 44 14 50 4 C56 14 70 26 86 18 C94 48 82 74 50 84Z" fill="#2b9348" stroke="#1b5e20" stroke-width="3"/>
      <path d="M50 80 L50 16 M50 60 L32 44 M50 60 L68 44 M50 40 L36 28 M50 40 L64 28" stroke="#b7e4c7" stroke-width="3" fill="none" stroke-linecap="round"/>
    </symbol>
    <symbol id="suit-C" viewBox="0 0 100 100">
      <path d="M50 2 L50 14" stroke="#4a2c12" stroke-width="6" stroke-linecap="round"/>
      <ellipse cx="50" cy="66" rx="26" ry="30" fill="#c8893d" stroke="#6b4423" stroke-width="3"/>
      <path d="M30 58 Q50 70 70 58" stroke="#e8b878" stroke-width="4" fill="none"/>
      <path d="M18 44 C18 22 34 12 50 12 C66 12 82 22 82 44 C70 50 30 50 18 44Z" fill="#6b4423" stroke="#3d2410" stroke-width="3"/>
      <path d="M28 30 L36 42 M40 22 L46 40 M54 22 L56 40 M66 26 L64 42 M76 34 L72 44" stroke="#9c6b3c" stroke-width="3"/>
    </symbol>
    <pattern id="card-back" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="8" height="8" fill="#1d3557"/>
      <rect width="4" height="8" fill="#274a78"/>
    </pattern>
  </defs>
</svg>`;

const PIPS: Record<string, [number, number][]> = {
  '7': [[19, 22], [41, 22], [30, 34], [19, 47], [41, 47], [19, 72], [41, 72]],
  '8': [[19, 22], [41, 22], [30, 34], [19, 47], [41, 47], [30, 60], [19, 72], [41, 72]],
  '9': [[19, 20], [41, 20], [19, 37], [41, 37], [30, 46], [19, 55], [41, 55], [19, 72], [41, 72]],
  T: [[19, 20], [41, 20], [30, 29], [19, 37], [41, 37], [19, 55], [41, 55], [30, 63], [19, 72], [41, 72]],
};

function use(suit: Suit, x: number, y: number, size: number): string {
  return `<use href="#suit-${suit}" x="${x - size / 2}" y="${y - size / 2}" width="${size}" height="${size}"/>`;
}

export function cardSvg(card: Card): string {
  const label = RANK_LABELS[card.rank];
  const color = SUIT_COLOR[card.suit];
  let center = '';
  if (PIPS[card.rank]) {
    center = PIPS[card.rank].map(([x, y]) => use(card.suit, x, y, 13)).join('');
  } else if (card.rank === 'A') {
    center = use(card.suit, 30, 46, 36);
  } else {
    // Court cards: framed panel. Ober carries the suit high, Unter low.
    const symY = card.rank === 'Q' ? 30 : card.rank === 'J' ? 62 : 30;
    const letterY = card.rank === 'Q' ? 66 : card.rank === 'J' ? 42 : 66;
    center =
      `<rect x="12" y="16" width="36" height="60" rx="4" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="1.5"/>` +
      use(card.suit, 30, symY, 20) +
      `<text x="30" y="${letterY}" text-anchor="middle" font-size="22" font-weight="700" fill="${color}" font-family="Georgia, serif">${label}</text>` +
      (card.rank === 'K' ? `<path d="M21 50 L24 42 L27 47 L30 40 L33 47 L36 42 L39 50Z" fill="#f2c230" stroke="#8a5a00" stroke-width="0.8"/>` : '');
  }
  const corner = (x: number, y: number, rot: boolean) =>
    `<g transform="${rot ? `rotate(180 30 45) ` : ''}translate(${x} ${y})">` +
    `<text x="0" y="8" text-anchor="middle" font-size="9" font-weight="700" fill="${color}" font-family="system-ui, sans-serif">${label}</text>` +
    use(card.suit, 0, 14, 7) +
    `</g>`;
  return (
    `<svg viewBox="0 0 60 90" class="card-svg" role="img" aria-label="${label} ${card.suit}">` +
    `<rect x="0.5" y="0.5" width="59" height="89" rx="5" fill="#fffdf7" stroke="#999"/>` +
    corner(6, 2, false) +
    corner(6, 2, true) +
    center +
    `</svg>`
  );
}

export function cardBackSvg(): string {
  return (
    `<svg viewBox="0 0 60 90" class="card-svg" aria-hidden="true">` +
    `<rect x="0.5" y="0.5" width="59" height="89" rx="5" fill="url(#card-back)" stroke="#0b1d33"/>` +
    `<rect x="5" y="5" width="50" height="80" rx="3" fill="none" stroke="#f1faee" stroke-opacity="0.6"/>` +
    `</svg>`
  );
}
