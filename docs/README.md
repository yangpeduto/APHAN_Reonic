# APHAN Reonic: Einstieg

Stand: So. 29.11.2026. Abgabe heute 14:00, Code-Freeze 11:00.

Diese Seite ist der Grundbaustein. Sie sagt, was wir bauen, welche Regeln gelten und wo was liegt. Alles andere ist von hier verlinkt. Wer etwas ändert, das hier steht, ändert es zuerst hier.

Inhalt: [1 Was wir bauen](#1-was-wir-bauen) · [2 Harte Regeln](#2-harte-regeln) · [3 Produkt- und UI-Entscheidungen](#3-produkt--und-ui-entscheidungen) · [4 Wo liegt was](#4-wo-liegt-was) · [5 Testfälle](#5-testfälle) · [6 Starten und prüfen](#6-starten-und-prüfen) · [7 Branches und Integration](#7-branches-und-integration) · [8 Alle Dokumente](#8-alle-dokumente) · [9 Geplante Struktur nach der Abgabe](#9-geplante-struktur-nach-der-abgabe)

---

## 1. Was wir bauen

APHAN ist ein Copilot für den Hausbesuch eines Energieberaters (PV, Wärmepumpe, Wallbox). Der Berater führt das Gespräch, macht Fotos und geht durchs Haus. APHAN füllt daraus die Reonic-Checkliste aus. Jede Antwort hat einen Beleg: ein Foto mit Rahmen um das Bauteil oder ein wörtliches Zitat aus dem Gespräch. Was nicht belegt ist, bleibt offen. Widersprüche zwischen Foto und Aussage werden gezeigt und von einem Menschen entschieden. Teure Überraschungen (alter Zählerschrank, Asbestdach, zu schwache Hauptsicherung) stehen mit Kostenspanne in Euro dabei. Ziel: kein zweiter Termin, kein Baustopp am Montagetag.

### Ablauf eines Hausbesuchs

1. **Termin öffnen.** Die Startseite zeigt die heutigen Termine. Ein Tipp öffnet den Besuch mit seiner Checkliste.
2. **Aufnahme wählen.** Vor der ersten Aufnahme fragt ein Blatt: „Kunde ist einverstanden“ (Gespräch aufnehmen) oder „Nur eigene Notizen“. Ohne Auswahl läuft keine Aufnahme.
3. **Gespräch führen.** Die Aufnahme läuft im Hintergrund weiter, auch im Keller ohne Netz. Die Fragekarte zeigt die nächste offene Frage. Klare Antworten haken sofort ab.
4. **Fotos machen.** Die geführte Kamera zeigt, was ins Bild gehört. Unscharfe oder zu dunkle Fotos fängt das Gerät sofort ab. Mit Netz prüft der Server zusätzlich, ob das richtige Bauteil im Bild ist. Im Rundgang-Video erkennt die Kamera selbst, welches Bauteil im Bild ist, und erfasst jeden Schritt, den sie sicher sieht, in beliebiger Reihenfolge. Ein schnelles Modell sucht, die strenge Foto-Prüfung bestätigt.
5. **Offene Punkte klären.** Die Detailkarte zeigt den Beleg und genau eine Entscheidung: Vorschlag bestätigen, Konflikt entscheiden, Wert von Hand eintragen oder diktieren.
6. **Unterschreiben.** Kunde und Berater unterschreiben von Hand auf dem Gerät.
7. **Abschließen.** Das Abschluss-Blatt zeigt, was noch offen ist. Für fehlende Fotos kann hier der Kunde per SMS gefragt werden. Die Übergabe geht als JSON-Datei und als Kurztext hinaus.

Mit Netz läuft im Hintergrund die Server-Pipeline: Fotos sortieren, Fakten aus Bild und Gespräch ziehen, beides gegeneinander prüfen, Risiken in Euro ausweisen.

---

## 2. Harte Regeln

Diese Regeln gelten für jede Änderung. Sie sind nicht verhandelbar.

### Daten- und Beleg-Vertrag

Vollständig in [`CONTRACT.md`](CONTRACT.md). Typen in [`src/domain.ts`](../src/domain.ts) und [`src/pipeline/types.ts`](../src/pipeline/types.ts).

- Jeder Punkt hat genau einen Status: `filled`, `missing`, `conflict` oder `needs_human`.
- `filled` braucht einen Beleg aus diesem Besuch (Foto oder wörtliches Zitat) oder eine Korrektur durch einen Menschen. Eine Konfidenzzahl ersetzt keinen Beleg.
- `missing` hat nie einen geratenen Wert. Der Wert ist leer.
- `conflict` behält beide Quellen. Nichts wird still überschrieben.
- Was ein Mensch geändert hat (`humanEdited`), überlebt jede neue Analyse.
- Zitate müssen wörtlich im Transkript stehen. Umschreibungen werden verworfen.
- Hinter verplombten oder geschlossenen Klappen wird nicht geraten. Der Punkt bleibt `needs_human`.
- Originalfotos und Zeitstempel bleiben erhalten.

### Ehrlichkeit und Demo-Kennzeichnung

- Demo-Daten und Beispielfotos sind immer als Beispiel erkennbar. Ein Beispielfoto zählt nie als Beleg.
- Keine erfundenen Messwerte, Prozentzahlen oder Kosten. Zahlen in README und Pitch stammen aus echten Läufen oder haben eine Quelle.
- Gecachte oder deterministische Läufe werden als solche benannt. Kein vorbereitetes Ergebnis als Live-KI ausgeben.
- Stille oder Rauschen ergibt kein Transkript. Leerer Text bleibt leer.
- Offline heißt: erfassen und speichern. Die KI-Auswertung braucht Netz.

### Datenschutz und Aufnahme-Einwilligung

- Ein Gespräch wird nur mit Einwilligung des Kunden aufgenommen (§ 201 StGB). Die Auswahl wird je Besuch gespeichert und ist änderbar.
- Im Modus „Nur eigene Notizen“ gilt alles Gesprochene als Notiz des Beraters, nie als Aussage des Kunden.
- Diktat in ein Eingabefeld ist keine Kundenaussage und geht nicht in die Gesprächsauswertung.
- Schlüssel liegen nur auf dem Server in `.env.local`. Keine Variable mit `VITE_` für Geheimnisse.
- `data/reonic-challenge/` (Originaldaten von Reonic) und `data/private/` kommen nie ins Git. Die CI bricht sonst ab.
- SMS gehen nur an die eigene Testnummer (`SMS_REDIRECT_TO`).

### Unterschriften

- Unterschriften entstehen nur von Hand. Keine KI und kein Knopf setzt eine Unterschrift.
- „Unterschrift Kunde“: Der Kunde bestätigt die Begehung und die aufgenommenen Angaben.
- „Unterschrift Berater“: Der Berater bestätigt, dass die Angaben vor Ort aufgenommen wurden.
- Nach dem Speichern schließt das Blatt.

### Sperrzonen im Team

Wer was ändern darf, steht in [`CONTRIBUTING.md`](../CONTRIBUTING.md) und [`.github/CODEOWNERS`](../.github/CODEOWNERS).

| Zone                 | Wem    | Pfade                                                                                                                             |
| -------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Pipeline und Server  | Yang   | `src/pipeline/`, `server/`, `tests/pipeline/`, `data/test-cases/`                                                                 |
| Oberfläche           | Sascha | `src/App.tsx`, `src/components/`, `src/styles.css`, `src/storage.ts`                                                              |
| Pitch                | Sascha | `docs/pitch/`                                                                                                                     |
| Gemeinsam, nach Ping | Beide  | `src/domain.ts`, `docs/CONTRACT.md`, `README.md`, `package.json`, `.github/`, `AGENTS.md`, `CONTRIBUTING.md`, `docs/README.md`    |
| Kamera (Ausnahme)    | Yang   | siehe Liste unten. Diese Dateien liegen im UI-Ordner, gehören aber zu Yangs Kamera-Arbeit. Abgesprochen am 28.11. rund um PR #21. |

Kamera-Dateien, die UI-Sitzungen nicht ändern:

- `src/components/ui-brainstorming/CameraViewfinderModal.tsx`
- `src/components/ui-brainstorming/cameraViewfinder.css`
- `src/components/ui-brainstorming/liveFrameCheck.ts`
- `src/components/photoQuality.ts`
- `server/live-frame-check.ts`, `tests/pipeline/live-frame.test.ts`, nach Möglichkeit auch `server/video-ingest.ts`
- In `AphanFieldStudio.tsx` die Props von `<CameraViewfinderModal>` nicht ändern.

Braucht die Oberfläche dort eine Änderung, wird sie für Yang beschrieben und nicht selbst gemacht.

---

## 3. Produkt- und UI-Entscheidungen

Entschieden von Sascha in der Nacht 28./29.11. Verbindliche Fassung für die Oberfläche: [`UI-RULES.md`](../src/components/ui-brainstorming/UI-RULES.md). Eine Regel „für die ganze App“ gilt für jeden Status eines Punktes, nicht nur für den im Screenshot.

### Detailkarte

- Das Beispielfoto („so fotografieren“) steht oben in der Bühne, dort wo sonst das Kamerabild ist. Nie in der Karte darunter. Das gilt für jeden offenen Fotopunkt.
- „Kunde per SMS fragen“ gibt es nur im Abschluss-Blatt. Nie in der Detailkarte.
- Kein Demo-Link in der Karte.
- Wenig Text. Eine Karte, eine Handlung.

### Fragekarte und Antworten

- Eine klare Antwort hakt den Punkt sofort ab. Die Karte springt sofort zur nächsten Frage.
- Das gilt auch für Antworten auf Fragen, die gerade nicht gestellt sind.
- Vage Antworten („ich denke 3 m“) sind nur ein Vorschlag. Der Berater bestätigt.
- Heikle Werte sind immer nur ein Vorschlag: Hauptsicherung in Ampere, Abstände und Maße, Zählerschrank-Tausch, Dacheindeckung.
- Der ✓-Knopf auf der Fragekarte hakt vorab ab. Der Beleg aus dem Ton wird im Hintergrund gesucht.
- Der End-Check ist ehrlich: Findet sich kein Zitat, steht dort „Beleg im Ton fehlt“ und der Punkt zählt als offen.
- Auf der Fragekarte steht kein Text „Aufnahme starten“.

### Kostenrisiko

- Hat ein belegter Punkt ein offenes Kostenrisiko, heißt er „Belegt · Kostenrisiko offen“.
- Der Knopf „Im Angebot eingeplant“ erledigt das Risiko mit einem Tipp.

### Geräte

- Das Handy ist der Maßstab. Jede Ansicht muss dort zuerst stimmen.
- Tablet quer: zwei Spalten. Links Gespräch und Checkliste, rechts Beleg und Entscheidung.
- Tablet hoch: wie Handy. Das Detail kommt als Blatt von unten.
- PC: wie Tablet quer.
- Maße und Einzelheiten je Gerät stehen in `UI-RULES.md`, Abschnitt 1.

### Texte

- Keine Gedankenstriche (— und –) in UI-Texten. Punkt, Komma oder Mittelpunkt (·) verwenden.
- Produkttexte auf Deutsch, kurz, ohne Fachkürzel wo ein Wort passt.

---

## 4. Wo liegt was

Die ganze Oberfläche liegt heute in einem Ordner: `src/components/ui-brainstorming/`, abgekürzt `ui/`. Der Name ist historisch und irreführend. Das ist die echte App, kein Entwurf. Einstieg: [`src/App.tsx`](../src/App.tsx) lädt `AphanFieldStudio.tsx`.

| Funktion                            | Oberfläche und Logik                                                                                                                                                                  | Server und Daten                                                                             | Tests                                                                         |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Termine                             | `ui/AppointmentsHome.tsx`, `ui/VisitCaseStates.tsx`, `ui/visitCaseHelpers.ts`, `ui/brainstormingData.ts` (Beispielbesuch)                                                             | `GET /api/test-cases`, `server/test-case-loader.ts`                                          | `tests/visit-case-mapping.test.ts`                                            |
| Gesprächsaufnahme, Sprach-Abhaken   | `ui/useContinuousVoiceCopilot.ts`, `ui/liveRollingTranscript.ts`, `ui/voiceSpeakerSplit.ts`, `ui/spokenAnswerPolicy.ts`, `ui/RecordingConsentSheet.tsx`, `ui/RecordingPlayback.tsx`   | `server/live-voice-sync.ts` (`/api/voice-live-turn`, `-batch`), `server/partners/gradium.ts` | `tests/pipeline/live-voice*.test.ts`, `live-rolling-transcript.test.ts`       |
| Fragekarte                          | `ui/NextQuestionCard.tsx`, `ui/nextQuestion.ts`, `ui/AnswerProposal.tsx`, `ui/pendingAudioEvidence.ts`, `ui/TranscriptHistory.tsx`                                                    |                                                                                              | `tests/pipeline/question-card.test.ts`                                        |
| Checkliste                          | `ui/AphanFieldStudio.tsx` (Zonen, Zeilen, Filter), `ui/checklistSyncMerge.ts`, `ui/studioPipelineBridge.ts`                                                                           | `POST /api/analyze`, `src/pipeline/client.ts`                                                | `tests/checklist-sync-merge.test.ts`                                          |
| Detailkarte                         | `ui/DetailItemManualAndExample.tsx`, `ui/detailManualAndExampleLogic.ts`, `ui/ConflictCard.tsx`, `ui/PendingAnswerNotice.tsx`, `ui/PhotoSceneSvg.tsx`                                 |                                                                                              | `tests/pipeline/manual-entry-example-photo.test.ts`                           |
| Diktat in Eingabefelder             | `ui/DictationField.tsx`, `ui/useDictation.ts`, `ui/dictationLogic.ts`, `ui/dictationSession.ts`                                                                                       | `POST /api/voice-note`                                                                       | `tests/dictation.test.ts`                                                     |
| Kamera und Foto-Prüfung (Sperrzone) | `ui/CameraViewfinderModal.tsx`, `ui/liveFrameCheck.ts`, `src/components/photoQuality.ts`                                                                                              | `server/live-frame-check.ts` (`POST /api/live-frame`)                                        | `tests/pipeline/live-frame.test.ts`                                           |
| Video                               | Aufruf über `ingestVideoViaServer` in `src/pipeline/client.ts`                                                                                                                        | `server/video-ingest.ts`, `server/media.ts` (`POST /api/video-ingest`, braucht `ffmpeg`)     | `tests/pipeline/voice-video.test.ts`                                          |
| Unterschrift                        | `ui/SignaturePad.tsx`, `ui/signaturePadLogic.ts`, Texte in `ui/visitCaseHelpers.ts` (`getSignatureCopy`)                                                                              |                                                                                              | `tests/signature-pad.test.ts`                                                 |
| Abschluss und Übergabe              | `ui/VisitSummarySheet.tsx`, `ui/visitHandover.ts`                                                                                                                                     | `POST /api/customer-request` (SMS), `server/partners/vonage.ts`                              | `tests/visit-handover.test.ts`                                                |
| Offline-Speicher                    | `ui/visitStateStore.ts`, `ui/useVisitPersistence.ts` (Besuchsstand), `ui/visitRecordingStore.ts` (Aufnahme), `ui/voiceChunkStore.ts` (Warteschlange ohne Netz), `scripts/offline.mjs` |                                                                                              | `tests/visit-persistence.test.ts`, `tests/pipeline/visit-recording.test.ts`   |
| Geräte-Layout                       | `ui/useDeviceLayout.ts`, `ui/tabletLayout.css`, `ui/aphanFieldStudio.css`                                                                                                             |                                                                                              |                                                                               |
| Server-Pipeline                     | `src/pipeline/analyze.ts`, `verifier.ts`, `risk-radar.ts`, `schema.ts`, `eval.ts`, Überblick in [`src/pipeline/README.md`](../src/pipeline/README.md)                                 | `server/index.ts` (alle Routen), `server/gemini-hooks.ts`, `server/security.ts`              | `tests/pipeline/pipeline.test.ts`, `security.test.ts`, `tests/domain.test.ts` |
| Partner                             |                                                                                                                                                                                       | `server/partners/`: `gemini.ts`, `gradium.ts`, `tavily.ts`, `vonage.ts`, `clickhouse.ts`     | `npm run check:partners`                                                      |

Nicht mehr eingebunden, Reste des ersten Prototyps: `src/storage.ts`, `src/components/EvidenceDrawing.tsx`. Nicht darauf aufbauen.

Alle Routen mit Limits stehen im [`README.md`](../README.md), Abschnitt 7.

---

## 5. Testfälle

Neun erfundene Hausbesuche mit vorab festgelegter Soll-Checkliste. Erst das Soll, dann Gespräch und Fotos dazu. Details und Fallen je Fall: [`data/test-cases/README.md`](../data/test-cases/README.md).

| Fall  | Szenario                                                         | Was er prüft                                                                                   |
| ----- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| TC-01 | Modernes Einfamilienhaus, alles in Ordnung                       | Grundfall. Alle Sachfelder belegt. Unterschriften bleiben leer.                                |
| TC-02 | Graues Wellfaserzement-Dach, Wintergarten unter Traufe           | Asbestverdacht und blockiertes Gerüst werden als hohes Risiko erkannt.                         |
| TC-03 | Alte Zählertafel mit Schraubsicherungen, HAK 3x 35 A             | Foto überstimmt die Vermutung des Kunden. Zählerschrank-Tausch und zu schwache Hauptsicherung. |
| TC-04 | Warmwasser: Kunde sagt Durchlauferhitzer, Foto Speicher          | Widerspruch Foto gegen Gespräch. Beide Belege bleiben sichtbar.                                |
| TC-05 | HAK-Foto fehlt, Zählerschrank-Foto unscharf                      | Nichts wird geraten. Fehlendes bleibt `missing`, Unscharfes `needs_human`.                     |
| TC-06 | Kunde widerspricht sich viermal im Gespräch                      | Widerspruch Gespräch gegen Gespräch, je mit beiden Zitaten.                                    |
| TC-07 | Zwei Dächer, zwei Fassaden, zwei Verteiler                       | Widerspruch Foto gegen Foto.                                                                   |
| TC-08 | Solarthermie verneint, Balkonkraftwerk vergessen, enge Kellertür | Widerspruch über mehrere Felder. Einbringmaße als Risiko.                                      |
| TC-09 | Dunkler Keller, verplombter HAK, unsicherer Kunde                | Zu dunkles Foto, nicht lesbarer Wert und „weiß nicht“ führen zu `needs_human`, nicht zu Raten. |

Je Fall liegen im Ordner: `README.md`, `expected.json` (Soll), `transcript.json`, `photos/`. `TC-03` und `TC-04` haben zusätzlich `live-result.json`, einen unveränderten echten Lauf.

---

## 6. Starten und prüfen

Voraussetzung: Node 24 oder neuer. `ffmpeg` für Video und Browser-Aufnahmen.

```sh
npm ci
cp .env.example .env.local     # Schlüssel eintragen, nie committen
npm start                      # API auf 127.0.0.1:8787 und Oberfläche auf 127.0.0.1:5173
```

| Befehl                             | Was er tut                                                                                       |
| ---------------------------------- | ------------------------------------------------------------------------------------------------ |
| `npm run dev`                      | Nur die Oberfläche auf `:5173`. Startet die API auf `:8787` selbst mit, wenn dort nichts läuft.  |
| `npm run server`                   | Nur die API auf `:8787`.                                                                         |
| `DEMO_FORCE_MOCK=1 npm run server` | API ohne Schlüssel und ohne Netz. Ergebnisse sind dann deterministisch, nicht live.              |
| `npm run check`                    | `npm test` und danach `npm run build` (Typprüfung, Bundle, Offline-Hülle). Pflicht vor Übergabe. |
| `npm run eval:deterministic`       | Alle Testfälle ohne Schlüssel durchmessen.                                                       |
| `npm run eval`                     | Dasselbe live mit Gemini und Tavily.                                                             |
| `npm run check:partners`           | Prüft, ob alle Partner-Dienste erreichbar sind.                                                  |
| `npm run format`                   | Prettier über Code und Doku.                                                                     |

**Achtung bei Tests.** `npm test` und damit `npm run check` und die CI führen nur vier Dateien aus: `tests/domain.test.ts` und in `tests/pipeline/` die Dateien `pipeline`, `security` und `voice-video` (104 Tests). Alle anderen Tests laufen dort nicht mit. Das betrifft die UI-Tests unter `tests/*.test.ts` und sieben weitere unter `tests/pipeline/`. Wer an der Oberfläche oder an der Sprachlogik arbeitet, führt zusätzlich alles aus:

```sh
node --experimental-strip-types --test tests/*.test.ts tests/pipeline/*.test.ts
```

Stand 29.11., 01:45: 186 Tests, alle grün.

UI-Änderungen werden im Browser auf `:5173` angesehen, zuerst in Handy-Breite. Wenn auf `:5173` schon etwas läuft, keinen zweiten Server starten. Ein zweites Paar in einem eigenen Worktree: `API_PORT=8851 npm run server` und `API_PORT=8851 npx vite --port 5351`; Vite leitet `/api` dann auf diesen Port.

Kamera-Rundgang messen (Testkamera, echte Prüfung, Google Chrome nötig): `node scripts/eval-camera-walk.mjs --media "Keller Rundgang" --seconds 60` zeigt, welche Schritte nach N Sekunden erfasst sind, wie oft die Pille wechselt und wie schnell der Server antwortet. Optionen stehen im Kopf der Datei.

---

## 7. Branches und Integration

Regeln im Detail: [`CONTRIBUTING.md`](../CONTRIBUTING.md). Aufgaben und Zeitplan: [`BRANCHES-UND-AUFGABEN.md`](BRANCHES-UND-AUFGABEN.md).

1. `team` ist der Hauptstand. Er ist immer grün und vorführbar. Dorthin geht es nur per Pull Request.
2. Jede Aufgabe hat einen eigenen Branch mit Präfix: `pipeline/` (Yang), `ui/` und `pitch/` (Sascha), `shared/` oder `orga/` (beide, nach Ping).
3. Jeder Agent arbeitet in einem eigenen Worktree auf einem eigenen Branch. Nie zwei Agenten im selben Ordner.
4. Für die Oberfläche gibt es einen Integrations-Branch. Im Moment ist das `ui/recording-in-background`. Er ist der Live-Stand, den Sascha im Browser sieht.
5. Ein Agent startet vom Integrations-Branch. Vor dem Commit holt er ihn noch einmal herein (`git merge`), prüft und committet dann.
6. Im Integrations-Worktree arbeitet immer nur ein Integrator. Er holt die fertigen Branches nacheinander herein und prüft nach jedem Schritt.
7. Beim Zusammenführen prüfen, dass keine Entscheidung aus Abschnitt 3 wieder verloren geht. Das ist schon passiert.
8. Der Integrations-Branch geht als kleiner Pull Request nach `team`. Vorher `origin/team` hereinholen.
9. Kein Deploy und kein Push auf `team` ohne Auftrag.

---

## 8. Alle Dokumente

| Dokument                                                                                           | Wofür                                                                                   |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [`../README.md`](../README.md)                                                                     | Abgabe-README auf Englisch für die Jury: Problem, Pipeline, Partner, Messwerte, Routen. |
| [`../AGENTS.md`](../AGENTS.md)                                                                     | Kurzregeln für KI-Agenten. `CLAUDE.md` und `GEMINI.md` verweisen darauf.                |
| [`../CONTRIBUTING.md`](../CONTRIBUTING.md)                                                         | Zonen, Branch-Namen, Git-Ablauf, Sicherheitsregeln.                                     |
| [`CONTRACT.md`](CONTRACT.md)                                                                       | Daten- und API-Vertrag zwischen Oberfläche und Server.                                  |
| [`../src/components/ui-brainstorming/UI-RULES.md`](../src/components/ui-brainstorming/UI-RULES.md) | Verbindliche Regeln für die Oberfläche.                                                 |
| [`../src/pipeline/README.md`](../src/pipeline/README.md)                                           | Überblick über die Pipeline.                                                            |
| [`../data/test-cases/README.md`](../data/test-cases/README.md)                                     | Die neun Testfälle im Detail.                                                           |
| [`BRANCHES-UND-AUFGABEN.md`](BRANCHES-UND-AUFGABEN.md)                                             | Wer macht was, Zeitplan bis zur Abgabe.                                                 |
| [`SUBMISSION-CHECKLIST.md`](SUBMISSION-CHECKLIST.md)                                               | Was vor der Abgabe noch offen ist.                                                      |
| [`RECHERCHE-USP.md`](RECHERCHE-USP.md)                                                             | Marktlücke, USP, belastbare Zahlen. Stand Sa. 16:00.                                    |
| [`pitch/PITCH-DECK.md`](pitch/PITCH-DECK.md), [`pitch/DEMO-2MIN.md`](pitch/DEMO-2MIN.md)           | Folien und Skript für das Abgabevideo.                                                  |
| [`pitch/SPRACHE-FUNKTIONEN.md`](pitch/SPRACHE-FUNKTIONEN.md)                                       | Was die Sprachfunktion kann, mit Demo-Sätzen und Messwerten.                            |
| [`archiv/`](archiv/README.md)                                                                      | Überholte Dokumente. Nicht als Vorgabe lesen.                                           |

---

## 9. Geplante Struktur nach der Abgabe

Nur ein Plan. Bis zur Abgabe wird keine Code-Datei verschoben, weil mehrere Agenten gleichzeitig in `src/components/ui-brainstorming/` arbeiten.

**Problem heute.** Der Ordner hat 53 Code-Dateien: Komponenten, CSS, reine Logik, Hooks und Speicher gemischt. Er heißt „ui-brainstorming“, ist aber die echte App. `AphanFieldStudio.tsx` hat 3.400 Zeilen, `aphanFieldStudio.css` 3.700. Der Server importiert `voiceSpeakerSplit.ts` aus dem UI-Ordner.

**Ziel.** Neuer Ordner `src/field-app/` mit fachlichen Unterordnern:

| Zielordner   | Dateien                                                                                                                                                                                                                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `visit/`     | `AphanFieldStudio.tsx`, `aphanFieldStudio.css`, `AppointmentsHome.tsx`, `VisitCaseStates.tsx`, `visitCaseStates.css`, `visitCaseHelpers.ts`, `brainstormingData.ts` (neuer Name `demoVisitData.ts`), `studioPipelineBridge.ts`, `checklistSyncMerge.ts`                                                    |
| `question/`  | `NextQuestionCard.tsx`, `nextQuestion.ts`, `AnswerProposal.tsx`, `answerProposal.css`, `PendingAnswerNotice.tsx`, `pendingAnswerNotice.css`, `pendingAudioEvidence.ts`, `spokenAnswerPolicy.ts`, `TranscriptHistory.tsx`, `transcriptHistory.css`                                                          |
| `detail/`    | `DetailItemManualAndExample.tsx`, `detailManualAndExample.css`, `detailManualAndExampleLogic.ts`, `ConflictCard.tsx`, `conflictCard.css`, `PhotoSceneSvg.tsx`                                                                                                                                              |
| `voice/`     | `useContinuousVoiceCopilot.ts`, `liveRollingTranscript.ts`, `useLiveMicWaveform.ts`, `RecordingConsentSheet.tsx`, `recordingConsentSheet.css`, `RecordingPlayback.tsx`, `recordingPlayback.css`, `DictationField.tsx`, `dictationField.css`, `dictationLogic.ts`, `dictationSession.ts`, `useDictation.ts` |
| `camera/`    | `CameraViewfinderModal.tsx`, `cameraViewfinder.css`, `liveFrameCheck.ts`, dazu `src/components/photoQuality.ts`. Sperrzone: nur zusammen mit Yang.                                                                                                                                                         |
| `signature/` | `SignaturePad.tsx`, `signaturePad.css`, `signaturePadLogic.ts`                                                                                                                                                                                                                                             |
| `handover/`  | `VisitSummarySheet.tsx`, `visitSummarySheet.css`, `visitHandover.ts`                                                                                                                                                                                                                                       |
| `storage/`   | `visitStateStore.ts`, `useVisitPersistence.ts`, `visitRecordingStore.ts`, `voiceChunkStore.ts`                                                                                                                                                                                                             |
| `layout/`    | `useDeviceLayout.ts`, `tabletLayout.css`                                                                                                                                                                                                                                                                   |

Außerhalb des UI-Ordners:

- `voiceSpeakerSplit.ts` nach `src/pipeline/` (oder `src/shared/`), weil Server und Oberfläche es beide brauchen.
- `UI-RULES.md` nach `docs/`, die `README.md` des Ordners bleibt als kurzer Wegweiser.
- UI-Tests aus `tests/pipeline/` (`question-card`, `manual-entry-example-photo`, `visit-recording`, `live-rolling-transcript`) nach `tests/ui/`. `npm test` auf alle Testdateien erweitern.
- Löschen nach Prüfung: `src/storage.ts`, `src/components/EvidenceDrawing.tsx`, `scripts/browser-smoke.py` (prüft den alten Prototyp).

**Reihenfolge, wann es gefahrlos geht.**

1. Erst nach der Abgabe und wenn alle offenen `t3/*`- und `ui/*`-Branches hereingeholt oder verworfen sind. Sonst bricht jeder offene Branch.
2. Ein Agent, ein Branch, alle anderen pausieren für diese Zeit.
3. Schritt A: `npm test` auf alle Tests erweitern. So fällt ein kaputter Import sofort auf.
4. Schritt B: nur verschieben mit `git mv`, keine Inhalte ändern, Importe anpassen (`src/App.tsx`, 14 Testdateien, `server/live-voice-sync.ts`). In dieser Reihenfolge, je ein Commit: `signature/`, `handover/`, `storage/`, `layout/`, `detail/`, `question/`, `voice/`, `camera/` (mit Yang), zuletzt `visit/`.
5. Nach jedem Commit: alle Tests und `npm run build`.
6. Schritt C, eigene Pull Requests: `AphanFieldStudio.tsx` und `aphanFieldStudio.css` in Teile schneiden (Checkliste, Detailansicht, Kopf, Werkzeugleiste).
7. Schritt D: `.github/CODEOWNERS` und die Karte in Abschnitt 4 nachziehen.
