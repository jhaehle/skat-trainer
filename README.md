# Skat-Trainer

Skat im Browser gegen zwei Computergegner, mit dem Ziel, das eigene Spiel zu verbessern.
Läuft als statische Seite auf GitHub Pages, ohne Server und ohne Login. Die Liste wird lokal im Browser gespeichert.

**Spielen:** https://jhaehle.github.io/skat-trainer/

## Regeln

Grundlage ist die Internationale Skatordnung (ISkO), ergänzt um diese Hausregeln:

| Regel | Umsetzung |
|---|---|
| Blatt | Deutsches Blatt: Eichel (♣ 12), Grün (♠ 11), Rot (♥ 10), Schellen (♦ 9) |
| Abrechnung | Gewonnen: +Spielwert, verloren: −2 × Spielwert (Liste ohne Seeger-Fabian-Punkte) |
| Ramsch | Wenn alle passen. Unter sind Trumpf. Wer die meisten Augen hat, bekommt pauschal −120 (bei Gleichstand alle mit den meisten Augen). Unter werden nicht verdoppelt, kein Schieben, keine Jungfrau, kein Durchmarsch. Der Skat geht an den Gewinner des letzten Stichs. |
| Kontra/Re | Vor dem ersten Ausspiel. Kontra verdoppelt den Spielwert, Re verdoppelt nochmals. |
| Bock | Auslöser: Spiel 60:60, Spieler verliert ein Spiel, gegen das Kontra gegeben wurde, jedes Re. Jeder Auslöser bringt eine Bockrunde (3 Spiele, jedes zählt doppelt). Mehrere Bockrunden werden nacheinander gespielt, nicht übereinander. Ramsch zählt auch im Bock 120. |

## Entwicklung

```bash
npm install
npm run dev     # lokaler Server
npm test        # Regel-Engine und Bot-Simulation
npm run build   # statischer Build nach dist/
```

Aufbau:

- `src/engine/`: Regel-Engine (Karten, Reizen, Stiche, Spielwert, Ramsch, Bock, Liste). Kein DOM, voll getestet.
- `src/bots/`: Computergegner. Derzeit einfache Regeln; Schritt 2 ersetzt das Kartenspiel durch PIMC-Suche (Monte-Carlo über mögliche Kartenverteilungen plus Double-Dummy-Solver).
- `src/ui/`: Oberfläche in TypeScript ohne Framework, eigene SVG-Karten.

Jeder Push auf `main` testet, baut und veröffentlicht die Seite über GitHub Actions.

## Fahrplan

1. Regel-Engine und spielbarer Prototyp ← *aktueller Stand*
2. Starke Computergegner (PIMC, Reiz- und Drückheuristiken, Stärkestufen)
3. Trainer: Analyse jedes Zugs, Replay, Übungen zu Reizen, Drücken, Gegenspiel
4. Mobil-Feinschliff, Offline-Modus (PWA), Statistik
