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

## Trainer

Der Trainer (oben rechts ein- und ausschaltbar) bewertet deine Entscheidungen vom Reizen bis zum letzten Stich:

- **Reizen:** bewertet nur deine zehn Karten und deinen Platz nach Faustregeln, sofort und ohne Simulation (siehe „Reizregeln“). „Tipp“ zeigt die Punkte je Spiel und bis wohin reizbar ist, nach dem Reizen kommt das Urteil.
- **Spielwahl:** nach der Skataufnahme wird dein Spiel (mit bestem Drücken) mit bis zu drei Alternativen verglichen, über die erwartete Listenpunktzahl (+Wert bei Gewinn, −2× Wert bei Verlust).
- **Tipp beim Ausspielen:** zeigt für jede spielbare Karte die Gewinnchance deiner Partei, die beste regelkonforme Karte ist gelb markiert, Karten gegen die Regelsammlung tragen ein ⚠.
- **Regelsammlung:** Verstöße stehen vor den Prozentwerten, sofort nach dem Zug und im Rückblick (siehe unten).
- **Ramsch:** Verlustrisiko je Karte ab dem 1. Stich, also die Wahrscheinlichkeit, am Ende die meisten Augen zu haben. Dafür werden bis zu 2.000 zufällige, zu deinem Wissen passende Verteilungen je Karte zu Ende gespielt; alle drei Spieler folgen dabei den Ramsch-Regeln der Computergegner (jeder vermeidet Augen für sich). Das ist eine Schätzung, keine exakte Lösung, und auf diese Spielweise zugeschnitten.
- **Gegenspiel beim Grand, Stich 1 bis 3:** bis zu 2.000 Verteilungen werden mit verdeckten Karten nach den Regeln der Computergegner zu Ende gespielt. Der Alleinspieler bekommt dabei nur Blätter, mit denen man Grand spielt (mindestens fünf Unter, Asse und Zehnen mit Ass). Beim Ausspiel steht eine kurze Begründung dabei.
- **Gleichwertige Karten:** Liegt der Unterschied innerhalb der Messungenauigkeit, sind alle betroffenen Karten gelb markiert und keine davon gilt als Fehler.
- **Feedback nach jedem Zug:** Bester Zug / Gut / Ungenau / Fehler, mit der besseren Alternative.
- **Drücken:** vergleicht deine zwei gedrückten Karten mit den sinnvollsten Alternativen.
- **Rückblick** am Spielende, dazu alle Blätter zum Nachvollziehen.

### Reizregeln

Umgesetzt in `src/analysis/bidrules.ts`. Skat und Gegnerkarten gehen nicht ein.

| Spiel | Punkte | Reizbar |
|---|---|---|
| Farbspiel | je Trumpf 1, Trumpf-Ass und -10 je 1 extra, je sicherer Unterstich 1; daneben Ass 1, Ass-10 2, Ass-10-König 2,5, 10-König 1, 10 allein 0,5, König-Ober-x 0,5; Vorhand 0,5 | ab 8,5 bis zum Spielwert; 7,5 bis 8 Grenzfall: 18 sagen, nicht halten |
| Grand | je Unter 1, je Ass 1, Vorhand 1, lange Farbe mit Ass-10-König ab 4 Karten 1 (nur mit mindestens zwei Untern) | ab 6; 5 Grenzfall |
| Null | schwache Karten zählen (eine Farbe ist sicher, wenn man jede Karte unterlaufen kann, z. B. 7-9-Unter) | bis 1; 2 Grenzfall |

Mit weniger als 5 Trümpfen wird kein Farbspiel empfohlen, mit genau 5 Trümpfen ohne Ass daneben ist es höchstens ein Grenzfall.

Quellen: 8,5- und 5-Punkte-Regel aus [Mein Skat-Kompendium](https://skatclub-alter-peter.de/onewebmedia/Skatkompendium/Mein%20Skat-Kompendium-1.pdf) (S. 28-29), Trumpfzahl aus [Besser Skat spielen](https://dskv.de/app/uploads/sites/59/2021/02/besser-Skat-spielen-V1b.pdf) (W. Rui, S. 38). Eigene Ergänzungen: der Punkt für die lange Farbe im Grand (nach der Regelsammlung „Länge schlägt oft Buben“) und die Null-Grenzen.

### Regelsammlung

Der Trainer prüft jede deiner Karten und dein Drücken gegen eine Sammlung von Faustregeln (`src/analysis/rulebook.ts`). Ein Verstoß wird nur gemeldet, wenn eine Karte spielbar war, die keine Regel bricht. Widersprechen sich Regel und Rechnung um mehr als 5 Punkte, sagt der Trainer das dazu.

| Bereich | Geprüft |
|---|---|
| Alleinspieler Farbspiel | Trumpf ziehen ab 5 Trümpfen, lange Fehlfarbe erst nach dem Trumpfziehen, in Mittelhand mit Unter statt 10 stechen, sauber drücken |
| Alleinspieler Grand | keine blanke 10 anspielen, letzten Unter als Übergang behalten |
| Gegenspieler | kurzer Weg lange Farbe / langer Weg kurze Farbe (Fassung des Deutschen Skatverbands), kein Trumpf anspielen (Ausnahmen unten), im Grand die längste Farbe, Ass-10-x zusammenhalten, richtig schmieren, Lusche abwerfen, Gabel halten, Partner nicht überstechen |
| Ramsch | nie mit dem Eichel-Unter eröffnen, kleine Unter früh, blanke Volle nie anspielen, aber abwerfen, von unten nach oben, Ausstieg behalten |

Trumpf anspielen ist im Gegenspiel erlaubt, wenn der Alleinspieler selbst nie Trumpf gezogen hat, obwohl er am Ausspiel war, oder wenn du den höchsten verbleibenden Trumpf ausspielst und dein Partner nachweislich keinen Trumpf mehr hat oder nach deinen höchsten Trümpfen höchstens ein fremder übrig bleibt. Es zählen nur Karten, die du kennst; Trümpfe im Skat gelten als „draußen“.

Nicht geprüft: Mitzählen und Abwurfsignale (an der Karte nicht erkennbar), „Länge schlägt Buben“ sowie König/Ober früh anspielen (nur als Ausnahme beim Trumpfziehen), Durchmarsch, Jungfrau und Schieben (spielt die App nicht). Für Null enthält die Sammlung keine Regeln.

So funktioniert es (PIMC): Der Trainer erzeugt viele zufällige Kartenverteilungen, die zu deinem Wissen passen
(eigene Karten, gespielte Karten, gezeigte Fehlfarben, und eine Spielerhand, die zum Reizwert und zur Ansage passt).
Außer im Ramsch und in den ersten Stichen gegen einen Grand löst jede Verteilung ein Double-Dummy-Solver exakt (alle Karten offen, alle spielen perfekt).
Die Gewinnchance ist der Anteil der Verteilungen, in denen deine Partei gewinnt; Schneider fließt als kleiner Zusatz ein.
Die Rechnung läuft parallel in Web Workern. Beim ersten Stich ist sie wegen der vielen offenen Karten am langsamsten (einige Sekunden).

Grenzen: PIMC unterschätzt den Wert von Informationsverschleierung, und Rückschlüsse aus dem Reizen der Gegenspieler fließen noch nicht ein. Die starken Computergegner reizen weiter nach ihrer Simulation, nicht nach den Reizregeln.

## Entwicklung

```bash
npm install
npm run dev     # lokaler Server
npm test        # Regel-Engine und Bot-Simulation
npm run build   # statischer Build nach dist/
```

Aufbau:

- `src/engine/`: Regel-Engine (Karten, Reizen, Stiche, Spielwert, Ramsch, Bock, Liste). Kein DOM, voll getestet.
- `src/analysis/`: Double-Dummy-Solver, Stichproben und PIMC-Analyse, Web Worker.
- `src/bots/`: Computergegner. `simple.ts` = Stufe „Anfänger“ (Regeln), `strong.ts` = Stufe „stark“ (PIMC für Reizen, Spielwahl, Drücken, Kontra/Re und Kartenspiel; Ramsch noch regelbasiert).
- `src/ui/`: Oberfläche in TypeScript ohne Framework, eigene SVG-Karten.

Jeder Push auf `main` testet, baut und veröffentlicht die Seite über GitHub Actions.

## Fahrplan

1. Regel-Engine und spielbarer Prototyp ✓
2. Starke Computergegner (PIMC, Stärkestufen Anfänger/stark) ✓
3. Trainer: Analyse jedes Zugs, Drücken, Reizen, Spielwahl, Ramsch ✓; offen: Übungsaufgaben
4. Handy-Layout ✓ (Hoch- und Querformat, Menü, Hand in zwei Reihen); offen: Offline-Modus (PWA), Statistik
