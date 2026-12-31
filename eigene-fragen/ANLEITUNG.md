# Eigene Fragen ins Quiz bringen

**Am einfachsten geht es im Panel:** in der Lobby unter „Eigene Fragen“ auf „Frage schreiben“ tippen. Auswahlfragen, Schätzfragen, Reihenfolgen und falsche Hinweise sind dort sofort im Spiel, ohne Datei und ohne Neustart. Sie landen in `aus-dem-panel.json` in diesem Ordner.

Der Rest dieser Anleitung ist für Dateien von Hand: für viele Fragen auf einmal, für eigene Kategorien und für „Zehn auf einen Streich“.

## In fünf Schritten

1. In diesem Ordner die Datei `_vorlage.json` kopieren.
2. Die Kopie umbenennen, z. B. `unsere-runde.json`. Der Name darf **nicht** mit `_` beginnen, sonst wird die Datei übersprungen.
3. Mit einem einfachen Texteditor öffnen und die Beispiele durch eigene Fragen ersetzen. Fragearten, die du nicht brauchst, löschen.
4. Im Projektordner prüfen: `npm run validate`. Fehler werden mit Datei, Nummer der Frage und Feld genannt.
5. Den Server neu starten (`Ctrl+C`, dann `npm start`). Fertig.

Du kannst beliebig viele Dateien anlegen. Jede ist eine eigene Kategorie. Deine Dateien bleiben auf deinem Rechner und landen nicht in Git.

## Editor

- **Windows:** Editor (Notepad) oder VS Code.
- **Mac:** VS Code, oder TextEdit mit *Format → In reinen Text umwandeln*. Vorher unter *Bearbeiten → Ersetzungen* die **intelligenten Anführungszeichen ausschalten**.

Anführungszeichen um Texte müssen gerade sein (`"`). Zwischen zwei Einträgen steht ein Komma, nach dem letzten keines. Willst du Anführungszeichen **in** einer Frage, nimm „diese“.

## Aufbau einer Datei

```json
{
  "category": "Unsere Runde",
  "emoji": "🥳",
  "questions": [
    { "type": "mc", "prompt": "Was trinkt Alex am liebsten?", "answer": "Spezi", "wrong": ["Apfelsaft", "Kaffee", "Kakao"] }
  ]
}
```

## Die fünf Fragearten

| `type` | Was es ist | Braucht | Wo es drankommt |
|---|---|---|---|
| `mc` | Auswahlfrage | `prompt`, `answer`, 3 × `wrong`, optional `note` | Tempo, Board, Million, Finale |
| `estimate` | Schätzfrage | `prompt`, `answer` (Zahl ohne Anführungszeichen), optional `unit` | Näher dran, Stechen |
| `order` | Reihenfolge | `prompt`, 4 × `items` in der **richtigen** Reihenfolge | Million (Auswahlrunde) |
| `smart10` | Zehn auf einen Streich | `prompt`, `answerKind`, 10 × `items` mit `label` und `answer` | Zehn auf einen Streich |
| `q1` | Ein Hinweis ist falsch | `answer`, 4 × `hints`, `falseHint`, 3 × `wrong` | Ein Hinweis ist falsch |

- **`falseHint`** zählt ab 0: `0` = erster Hinweis ist falsch, `3` = vierter. Im Spiel stimmt der erste Hinweis immer: Bei `0` rückt der falsche an eine zufällige spätere Stelle. Am besten also gleich `1` bis `3` nehmen und die Hinweise von schwer nach leicht ordnen.
- **`items`** bei `smart10`: Immer 10 angeben. Das Spiel nimmt davon so viele, dass alle gleich oft drankommen, bei 4 Spielern zum Beispiel 8 zufällige.
- **`answerKind`** bei `smart10`: `"bool"` (Antworten `true`/`false`), `"number"` (Zahlen) oder `"choice"`. Bei `"choice"` zusätzlich `"choices": ["A", "B"]`, und jede `answer` ist eine davon.

## Schwierigkeit

`"difficulty"` geht von 1 (leicht) bis 5 (schwer). Ohne Angabe gilt 2. Bei Auswahlfragen entscheidet sie, wo die Frage auftaucht:

- **Tempo:** 1 bis 3
- **Board:** Die Zeile im Spielfeld. Eine eigene Spalte bekommt deine Kategorie nur mit mindestens je einer Auswahlfrage für **jede** Stufe von 1 bis 5.
- **Million:** Je höher die Stufe auf der Leiter, desto höher die Schwierigkeit.
- **Finale:** 4 (sonst 3 oder 5)

Wer gemischte Stufen vergibt, sieht die eigenen Fragen also in mehr Runden.

## Im Spiel

Beim Einrichten im Panel gibt es **„Eigene Fragen bevorzugen“** (standardmäßig an):

- **An:** Passende eigene Fragen kommen zuerst, der große Katalog füllt auf. Gibt es genug eigene für eine Tempo-Runde, entfällt dort die Kategorie-Wahl.
- **Aus:** Eigene Fragen liegen im selben Topf wie alle anderen.

Jede Frage kommt erst wieder, wenn die passenden anderen verbraucht sind („zurücksetzen“ im Panel fängt von vorne an).

**Tipp:** Wer die Fragen geschrieben hat, kennt die Lösungen. Auch die Liste im Panel zeigt sie. Am besten moderiert diese Person als Quizmaster.
