# ⚡ The Epic Quiz

Partyquiz für den Spieleabend: Board am Fernseher, Spieler am Handy, mit oder ohne Quizmaster. Läuft komplett lokal auf dem Laptop im WLAN – kein Internet, kein Account.

![Das Spielbrett am Fernseher](screenshots/uebersicht/fernseher-2.jpg)

Mehr Bilder: [Fernseher](screenshots/uebersicht/fernseher-1.jpg), [Handy](screenshots/uebersicht/handy-1.jpg), [Quizmaster am Laptop](screenshots/uebersicht/laptop-1.jpg) und alle weiteren in [`screenshots/uebersicht`](screenshots/uebersicht).

## Selbst spielen

Du brauchst einen Laptop mit Windows, macOS oder Linux, auf dem [Node.js](https://nodejs.org) installiert ist, einen Fernseher oder Bildschirm mit Browser und ein Handy pro Person, alle im selben WLAN.

```bash
git clone https://github.com/TrashPandaGirl/the-epic-quiz.git
cd the-epic-quiz
npm install        # einmalig
npm start          # baut die App und startet den Server
```

Auf Windows die Befehle in **Windows Terminal** oder PowerShell eingeben (im alten schwarzen Eingabefenster erscheinen die Emojis als Kästchen).

### Handys kommen nicht rein?

- **Firewall:** Beim ersten Start fragt das System, ob Node.js Verbindungen annehmen darf → **Erlauben**. Auf Windows muss außerdem das WLAN als **privates Netzwerk** eingestellt sein (Einstellungen → Netzwerk und Internet → WLAN → dein Netzwerk → Netzwerkprofiltyp „Privat“). Bei „Öffentlich“ blockiert Windows die Handys.
- **Falsche Adresse:** Das Terminal zeigt die Adresse, die im QR-Code steckt. Hat der Laptop mehrere Netzwerke (VPN, WSL, Docker, VirtualBox), nennt das Terminal die anderen gleich darunter. Die richtige ist die WLAN-Adresse, meist `192.168.…` (auf Windows mit `ipconfig` nachsehen). Dann den Server mit dieser Adresse starten:

  ```bash
  # Windows (PowerShell)
  $env:PUBLIC_HOST="192.168.1.23"; npm start
  # macOS und Linux
  PUBLIC_HOST=192.168.1.23 npm start
  ```

## Am Abend

Das Terminal zeigt:

- **📺 Fernseher:** `http://<mac-ip>:3000/tv` im TV-Browser öffnen (oder per AirPlay/HDMI). Einmal klicken bzw. OK drücken, damit Ton an ist.
- **🎙️ Quizmaster:** `http://<mac-ip>:3000/host` + **PIN** aus dem Terminal.
- **📱 Spieler:** QR-Code am Fernseher scannen (gleiches WLAN!).

**Ohne Quizmaster:** Im Panel beim Einrichten „Ohne Quizmaster“ wählen, dann spielen alle mit. Das Spiel wertet selbst (Board und Finale mit vier Antworten am Handy) und geht automatisch weiter. Das Panel zeigt dann keine Lösungen; Pause, Rückgängig und „Frage ersetzen“ gehen weiterhin. Alle Wartezeiten stehen in `server/scoring.ts` unter `noHost`.

Falsch gewertet oder verklickt? Im Host-Panel **„↩ Rückgängig“** – nimmt die letzten Quizmaster-Aktionen samt Punkten zurück. Beliebige Korrekturen: auf den Punktestand des Spielers tippen (**„653 ±“**) und Betrag eingeben, z. B. `-150`.

Handy gesperrt, Browser neu geladen, Server abgestürzt? Einfach neu öffnen bzw. `npm start` – Spieler, Punkte und Spielstand sind gespeichert (`data/`). Neues Spiel: im Host-Panel „Lobby“.

## Online spielen

Das Quiz läuft weiter auf einem Laptop, die anderen spielen übers Internet mit. Dafür gibt ein Tunnel dem Laptop für den Abend eine öffentliche Adresse, zum Beispiel [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) von Cloudflare (kostenlos, ohne Konto).

1. Tunnel starten und das Fenster offen lassen. Er zeigt eine Adresse wie `https://abc-def.trycloudflare.com`:

   ```bash
   cloudflared tunnel --url http://localhost:3000
   ```

2. In einem zweiten Fenster das Quiz mit dieser Adresse starten:

   ```bash
   # Windows (PowerShell)
   $env:PUBLIC_URL="https://abc-def.trycloudflare.com"; npm start
   # macOS und Linux
   PUBLIC_URL=https://abc-def.trycloudflare.com npm start
   ```

3. Den Link zum Mitspielen verschicken: `https://abc-def.trycloudflare.com/play`. Den Raumcode zeigt der Fernseher, der QR-Code enthält beides.
4. Wer woanders sitzt, öffnet zusätzlich `https://abc-def.trycloudflare.com/tv` auf einem zweiten Gerät. Beim Board steht die Frage vor dem Buzzern nur dort. Eine Bildschirmübertragung geht auch, kommt aber verzögert an.
5. Nebenher einen Anruf starten, denn mit Quizmaster wird laut geantwortet.

**Sicherheit:** Wer die Adresse kennt, kann zuschauen und mitspielen. Das Panel bleibt durch die PIN geschützt, online hat sie acht Ziffern (steht im Terminal). Nach dem Abend den Tunnel mit `Ctrl+C` beenden. Beim nächsten Start bekommt er eine neue Adresse.

## Spielmodi & Punkte

Ultimate (kurz/mittel/lang) mischt alle Runden; dazu gibt es jede Runde als Einzelmodus. Alle Punktwerte stehen in `server/scoring.ts`.

| Runde | Prinzip |
|---|---|
| Tempo | Alle gleichzeitig, Multiple Choice, Tempo-Bonus |
| Das Board | 6 × 5 Felder (Ultimate mittel: 4 × 5), Buzzer, laut antworten (ohne Quizmaster: vier Antworten am Handy), ein Doppelpack |
| Näher dran | Schätzfrage, die drei Nächsten punkten |
| Die Million | Auswahlfrage → heißer Stuhl, 15 Stufen, 3 Joker, alle anderen raten mit |
| Zehn auf einen Streich | Bis zu 10 Antworten reihum, Chips sichern oder alles riskieren. Alle haben gleich viele Züge: bei 3 Spielern 9 Felder, bei 4 sind es 8, bei 5 sind es 10. Ab 6 Spielern hat jeder einen Zug pro Frage. |
| Ein Hinweis ist falsch | Hinweise nacheinander, der erste stimmt immer. Früh festlegen = mehr Punkte, danach den falschen Hinweis markieren = Bonus |
| Alles oder nichts | Finale mit geheimem Einsatz (mindestens ein Drittel der eigenen Punkte, damit auch ein großer Vorsprung noch kippen kann) und freier Antwort (ohne Quizmaster: vier Antworten) |

**Ultimate mittel** ist so abgestimmt, dass das Board den Abend nicht allein entscheidet: zwei kleinere Boards mit 4 Kategorien, dafür 5 Schätzfragen und 5 Rätsel. Tempo bringt 200 Punkte plus bis zu 200 Bonus, ein Chip 250, richtiges Mitraten bei der Million 100. Beim Doppelpack sind höchstens 1000 Punkte Einsatz möglich, mal Multiplikator. Kurz, Lang und die Einzelmodi haben die normalen Werte. Die Werte stehen in `server/scoring.ts` unter `MEDIUM_POINTS`, die Rundenlängen in `server/plan.ts`.

Im Ultimate-Modus zählt die erste Hälfte ×1, die zweite ×1,5, die letzte Runde vor dem Finale ×2. Wer hinten liegt, wählt Kategorien bzw. beginnt. Gleichstand am Ende → Schätzfrage als Stechen.

**Wie lange dauert das?** Auf den Knöpfen Kurz, Mittel und Lang steht die ungefähre Dauer, passend zu Modus, weggelassenen Runden und Spielerzahl. Sie stammt aus simulierten Spielen ohne Quizmaster, wer viel plaudert, braucht länger. Ändert sich die Länge einer Runde, `planMinutes` in `server/plan.ts` anpassen.

**Siegerehrung:** Nach dem Finale verschwinden die Punktestände, dann deckt der Fernseher die Plätze von hinten auf. Die Handys zeigen den eigenen Platz erst, wenn er am Fernseher dran war. Kurz nach dem Sieger kommt das Schlussbild mit allen Punkten, den Siegen und den Auszeichnungen. Das Tempo steht in `shared/ceremony.ts`.

**Auszeichnungen:** Schnellster Buzzer, beste Schätzung (höchstens 10 % daneben), größte Aufholjagd (mindestens zwei Plätze) und stärkste Runde (ab drei Runden). Wofür es im Spiel nichts gab, das fehlt. Die Regeln stehen in `server/honors.ts`.

**Siege über mehrere Abende:** Jedes beendete Spiel ab zwei Personen zählt, bei Gleichstand gewinnen alle auf Platz 1. Wer jemand ist, erkennt das Spiel am Namen, also immer denselben verwenden. „Heute“ geht bis sechs Uhr früh. In der Lobby zeigt das Panel alle Siege, „Letztes Spiel nicht werten“ streicht zum Beispiel ein Probespiel. Gespeichert wird in `data/games.json`, wer die Datei löscht, fängt bei null an.

**Wer ist dran?** Weiß heißt in jeder Runde: Auf diese Person warten alle. Ihr ganzes Handy wird weiß, auf den anderen Handys steht ihr Name in einem weißen Balken, am Fernseher ist ihr Schild weiß. Keine Runde und kein Spieler hat Weiß als eigene Farbe, und Rot bleibt für „falsch“ und Minuspunkte. Zusätzlich spielt das Handy, das dran ist, einen kurzen Ton und vibriert, am heißen Stuhl nur beim Hinsetzen. iPhones können im Browser nicht vibrieren und bleiben im Stumm-Modus eventuell still.

**Rausgeflogen?** Während des Spiels zeigt das Panel den QR-Code unter der Spielerliste, dazu, wer gerade offline ist. Im selben Browser wie vorher geht es sofort mit Namen und Punkten weiter. Auf einem anderen Handy denselben Namen eingeben: Ist diese Person gerade offline, fragt das Handy „Bist du das?“. Mit „Ja“ übernimmt es Platz und Punkte, das alte Handy ist dann raus. Das Spiel prüft nicht, wer da antwortet, online also ein Auge darauf haben.

**Musik:** Der Fernseher spielt Hintergrundmusik, sobald dort einmal für den Ton geklickt wurde. Jede Runde hat ihr eigenes Stück, bei laufender Uhr spielt es sparsamer. Beim Vorlesen am Board und bis zum Buzzern ist es still. Im Panel lässt sich die Musik jederzeit auf Aus, Leise oder Laut stellen. Die Stücke stehen als Noten in `client/src/tv/music.ts`, es gibt keine Audiodateien.

**Abwechslung:** Fragen und Board-Kategorien kommen zuerst aus den Themen, die in diesem Spiel am seltensten dran waren. Eigene Fragen haben weiterhin Vorrang. Sind alle passenden Fragen verbraucht, kommen die ältesten zuerst wieder. Unten beim Einrichten steht, für wie viele Spiele neue Fragen ungefähr reichen.

**Eigene Reihenfolge:** Im Panel unter „Ablauf“ die Runden mit ▲▼ verschieben. Das Finale bleibt am Ende, die Multiplikatoren richten sich nach der Position.

**Angetippt zählt:** Was am Handy ausgewählt ist, zählt bei Zeitablauf, auch wenn es falsch ist. Das Spiel kennt die Auswahl ab dem Antippen, ein Abriss der Verbindung kurz vor Schluss schadet also nicht. In der Leiste unten steht, was zählt, in den letzten 3 Sekunden mit Countdown. „Festlegen“ macht die Auswahl vorher endgültig: Dann geht es schneller weiter, und bei „Ein Hinweis ist falsch“ gibt es mehr Punkte. Wer nichts auswählt, bekommt nichts, am Board kostet das den Feldwert. Beendet die Spielleitung eine Frage für alle vorzeitig, zählt die Auswahl ebenso. Schätzungen lassen sich nach dem Abgeben noch ändern, eine Änderung gilt aber erst, wenn sie auch abgegeben ist.

- **Heißer Stuhl:** Hier zählt nur, was endgültig eingeloggt ist. Bei Zeitablauf steigt man mit dem erreichten Betrag aus.
- **Tempo und Mitraten:** Der Tipp zählt sofort, bei Tempo ist schon der erste endgültig.
- **Ein Hinweis ist falsch:** Den falschen Hinweis kann man auch nach dem Festlegen bis zur Auflösung markieren.

**Faire Zeiten:** Jedes Handy misst selbst, eine langsame Leitung kostet also kaum etwas, auch online:

- **Buzzer, Tempo und Auswahlfrage:** Es zählt die Zeit am Handy, vom Erscheinen bis zum Tippen. Beim Buzzer wartet der Server kurz auf Nachzügler, dann gewinnt die kürzeste Reaktion.
- **Ein Hinweis ist falsch:** Es zählen die Hinweise, die am Handy zu sehen waren.
- **Countdowns:** Der Server wartet am Ende auf das langsamste Handy, das noch antworten kann (höchstens 1 s).

Der Server misst dafür laufend die Verzögerung jedes Handys und rechnet höchstens 1,5 s an, damit niemand schummeln kann. Die Grenzen stehen in `server/scoring.ts` unter `lag`.

**Alle sehen dasselbe zur selben Zeit:** Eine neue Frage erscheint erst, wenn alle Geräte sie haben, und dann überall gleichzeitig. Die Zeit läuft erst ab dann. Gewartet wird höchstens 5 s, beim grünen Buzzer höchstens 2 s, bei Auflösungen gar nicht. Dauert es länger als 1 s, steht am Fernseher „Warte auf Tobi …“, und die Spielleitung kann mit „Ohne Tobi weiter“ abkürzen. Wer nicht rechtzeitig da ist, wird nicht noch einmal abgewartet, bis das Handy wieder antwortet. Hängt ein Handy öfter, steht oben am Fernseher „Schlechter Empfang“ mit dem Namen.

**Wenn die Verbindung abreißt:** Das Handy merkt es nach wenigen Sekunden und verbindet sich von selbst neu. Ein Tipp geht dabei nicht verloren: Es steht „Wird gesendet …“ da, bis er angekommen ist, und bei Fragen auf Zeit zählt der Moment des Antippens. Kurz vor Schluss getippt? Ist die Zeit um, wartet das Spiel bis zu 3 s (beim Buzzer 1 s) auf Handys, deren Tipp noch unterwegs sein kann. Danach zählt er nicht mehr.

**Alle Handys gleichzeitig weg?** Dann liegt es am Netz, meist am WLAN des Laptops. Läuft gerade eine Uhr, hält das Spiel nach etwa 5 s von selbst an und geht weiter, sobald die Handys zurück sind. Die Spielleitung kann mit „Weiter“ auch ohne sie fortfahren.

**Was das Spiel nicht ausgleichen kann:** Manche Gast- und Firmennetze lassen Geräte nicht miteinander reden. Dann einen Hotspot aufmachen oder [online spielen](#online-spielen). Wechselt der Laptop das Netz, den Server neu starten und den QR-Code neu scannen.

**Es ruckelt oder die Geräte laufen auseinander?** Meist hat der Laptop schlechten Empfang, denn alles läuft über ihn. Näher an den Router stellen oder vor dem Start per Netzwerkkabel anschließen. Auf dem Mac zeigt Option-Klick auf das WLAN-Symbol den Empfang (RSSI): bis etwa −65 dBm ist gut, unter −75 dBm wird es zäh.

## Fragen

Eine JSON-Datei pro Kategorie in `questions/`. `npm run validate` prüft den Katalog so, wie der Server ihn lädt. Im Spiel kann der Quizmaster eine Frage melden – sie wird ersetzt und landet in `data/flagged.json`.

### Eigene Fragen

Eigene Fragen (über eure Clique, die Familie, die Firma …) schreibt man am einfachsten im Panel: in der Lobby unter „Eigene Fragen“. Sie sind sofort im Spiel und lassen sich dort auch ändern und löschen. Gespeichert werden sie in `eigene-fragen/aus-dem-panel.json`, die Datei bleibt auf dem eigenen Rechner.

Für viele Fragen auf einmal, eigene Kategorien oder „Zehn auf einen Streich“ gibt es weiterhin Dateien: Vorlage in `eigene-fragen/` kopieren, ausfüllen, `npm run validate`, Server neu starten. Im Panel lässt sich „Eigene Fragen bevorzugen“ ein- und ausschalten. Schritt für Schritt: [eigene-fragen/ANLEITUNG.md](eigene-fragen/ANLEITUNG.md).

## Entwicklung

```bash
npm run dev        # Server mit Live-Reload (Port 3000)
npm test           # Regeln & Punkte jeder Runde
npm run simulate   # Bots spielen alle Modi komplett durch
npx tsx scripts/smoke.ts   # ganzes Spiel am laufenden Server (braucht HOST_PIN und DATA_DIR wie der Server)
npm run typecheck
npx tsx scripts/bots.ts <RAUMCODE> 4   # vier Bots spielen am laufenden Server mit
```

Umgebungsvariablen: `PORT`, `HOST_PIN`, `QUESTIONS_DIR`, `OWN_QUESTIONS_DIR`, `DATA_DIR`, `PUBLIC_HOST` (falls die LAN-IP falsch erkannt wird), `PUBLIC_URL` (öffentliche Adresse beim Online-Spielen).
