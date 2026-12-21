# ⚡ The Epic Quiz

Partyquiz für den Spieleabend: Board am Fernseher, Spieler am Handy, mit oder ohne Quizmaster. Läuft komplett lokal auf dem Laptop im WLAN – kein Internet, kein Account.

![Das Spielbrett am Fernseher](screenshots/uebersicht/fernseher-2.jpg)

Mehr Bilder: [Fernseher](screenshots/uebersicht/fernseher-1.jpg), [Handy](screenshots/uebersicht/handy-1.jpg), [Quizmaster am Laptop](screenshots/uebersicht/laptop-1.jpg) und alle weiteren in [`screenshots/uebersicht`](screenshots/uebersicht).

## Selbst spielen

Du brauchst einen Laptop, auf dem [Node.js](https://nodejs.org) installiert ist (getestet mit Version 26 auf dem Mac), einen Fernseher oder Bildschirm mit Browser und ein Handy pro Person, alle im selben WLAN.

```bash
git clone https://github.com/TrashPandaGirl/the-epic-quiz.git
cd the-epic-quiz
npm install        # einmalig
npm start          # baut die App und startet den Server
```

## Am Abend

Das Terminal zeigt:

- **📺 Fernseher:** `http://<mac-ip>:3000/tv` im TV-Browser öffnen (oder per AirPlay/HDMI). Einmal klicken bzw. OK drücken, damit Ton an ist.
- **🎙️ Quizmaster:** `http://<mac-ip>:3000/host` + **PIN** aus dem Terminal.
- **📱 Spieler:** QR-Code am Fernseher scannen (gleiches WLAN!).

**Ohne Quizmaster:** Im Panel beim Einrichten „Ohne Quizmaster“ wählen, dann spielen alle mit. Das Spiel wertet selbst (Board und Finale mit vier Antworten am Handy) und geht automatisch weiter. Das Panel zeigt dann keine Lösungen; Pause, Rückgängig und „Frage ersetzen“ gehen weiterhin. Alle Wartezeiten stehen in `server/scoring.ts` unter `noHost`.

Beim ersten Start fragt macOS, ob `node` eingehende Verbindungen annehmen darf → **Erlauben**.

Falsch gewertet oder verklickt? Im Host-Panel **„↩ Rückgängig“** – nimmt die letzten Quizmaster-Aktionen samt Punkten zurück. Beliebige Korrekturen: auf den Punktestand des Spielers tippen (**„653 ±“**) und Betrag eingeben, z. B. `-150`.

Handy gesperrt, Browser neu geladen, Server abgestürzt? Einfach neu öffnen bzw. `npm start` – Spieler, Punkte und Spielstand sind gespeichert (`data/`). Neues Spiel: im Host-Panel „Lobby“.

## Spielmodi & Punkte

Ultimate (kurz/mittel/lang) mischt alle Runden; dazu gibt es jede Runde als Einzelmodus. Alle Punktwerte stehen in `server/scoring.ts`.

| Runde | Prinzip |
|---|---|
| Tempo | Alle gleichzeitig, Multiple Choice, Tempo-Bonus |
| Das Board | 6 × 5 Felder, Buzzer, laut antworten (ohne Quizmaster: vier Antworten am Handy), ein Doppelpack |
| Näher dran | Schätzfrage, die drei Nächsten punkten |
| Die Million | Auswahlfrage → heißer Stuhl, 15 Stufen, 3 Joker, alle anderen raten mit |
| Zehn auf einen Streich | 10 Antworten reihum, Chips sichern oder alles riskieren |
| Ein Hinweis ist falsch | Hinweise nacheinander, früh einloggen = mehr Punkte, danach den falschen Hinweis markieren = Bonus |
| Alles oder nichts | Finale mit geheimem Einsatz (mindestens ein Drittel der eigenen Punkte, damit auch ein großer Vorsprung noch kippen kann) und freier Antwort (ohne Quizmaster: vier Antworten) |

Im Ultimate-Modus zählt die erste Hälfte ×1, die zweite ×1,5, die letzte Runde vor dem Finale ×2. Wer hinten liegt, wählt Kategorien bzw. beginnt. Gleichstand am Ende → Schätzfrage als Stechen.

**Siegerehrung:** Nach dem Finale verschwinden die Punktestände, dann deckt der Fernseher die Plätze von hinten auf. Die Handys zeigen den eigenen Platz erst, wenn er am Fernseher dran war. Das Tempo steht in `shared/ceremony.ts`.

**Eigene Reihenfolge:** Im Panel unter „Ablauf“ die Runden mit ▲▼ verschieben. Das Finale bleibt am Ende, die Multiplikatoren richten sich nach der Position.

**Einloggen:** In jeder Runde gleich: antippen, dann unten in der Leiste bestätigen (Gold = noch offen, Grün = eingeloggt). Wer das vergisst, verliert nichts: Bei Zeitablauf zählt die Auswahl. Ausnahmen sind der heiße Stuhl (Ausstieg mit dem erreichten Betrag) und „Zehn auf einen Streich“ (Passen). Bei Tempo und beim Mitraten zählt der Tipp sofort. Bei „Ein Hinweis ist falsch“ lässt sich der falsche Hinweis auch nach dem Einloggen bis zur Auflösung markieren.

**Fairer Buzzer:** Jedes Handy misst selbst die Zeit von Grün bis zum Druck. Nach dem ersten Druck wartet der Server 0,25 s auf Nachzügler, dann gewinnt die kürzeste Reaktion – langsames WLAN kostet also kaum etwas. Der Fernseher zeigt die Zeiten.

## Fragen

Eine JSON-Datei pro Kategorie in `questions/`. `npm run validate` prüft den Katalog so, wie der Server ihn lädt. Im Spiel kann der Quizmaster eine Frage melden – sie wird ersetzt und landet in `data/flagged.json`.

## Entwicklung

```bash
npm run dev        # Server mit Live-Reload (Port 3000)
npm test           # Regeln & Punkte jeder Runde
npm run simulate   # Bots spielen alle Modi komplett durch
npm run typecheck
npx tsx scripts/bots.ts <RAUMCODE> 4   # vier Bots spielen am laufenden Server mit
```

Umgebungsvariablen: `PORT`, `HOST_PIN`, `QUESTIONS_DIR`, `DATA_DIR`, `PUBLIC_HOST` (falls die LAN-IP falsch erkannt wird).
