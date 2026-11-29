# Verbindliche UI-Regeln (`src/components/ui-brainstorming/`)

Jeder Agent und Worker, der an Dateien in diesem Ordner arbeitet, **MUSS** diese Regeln einhalten. Keine Seite darf eigene Container-Breiten, abweichende Rahmen oder abweichende Farben einführen.

## 1. Feste Geräte-Breiten (auf JEDER Seite identisch!)

Alle Ansichten (`Heutige Termine`, `Hausbesuch`, `Beleg-Viewer`, `Eval`, `Kamera`) nutzen exakt denselben äußeren `.ap-container` + `.ap-left-pane` / `.ap-right-pane`:

- **Handy (`data-device="handy"`):**
  - Feste Breite & schlanke iPhone-Höhe: **`375px`** (`width: 375px; max-width: calc(100vw - 16px); margin: 0 auto;`)
  - Einspaltig (`grid-template-columns: minmax(0, 1fr)`), `.ap-left-pane` mit `display: flex; flex-direction: column; min-height: 790px; border-radius: 46px; overflow: hidden;` und `.ap-sheet { flex: 1; }`
  - Detailansicht immer als Bottom-Sheet-Drawer (`max-width: 375px`).
- **Tablet und PC (`data-layout="landscape" | "portrait"`, gesetzt von `useDeviceLayout.ts`, Stile in `tabletLayout.css`):**
  - Leitsatz: höchstens zwei Flächen gleichzeitig, eine davon ist klar die Hauptsache. Gleiche Bausteine und gleiche Reihenfolge wie am Handy, nur großzügiger. Feste Fläche (`100dvh`), die Bereiche scrollen in sich.
  - **Quer (ab `1024px` Breite, Breite größer als Höhe):** zwei Spalten. Links (`clamp(380px, 36%, 432px)`, volle Höhe): Kopf (Termine zurück, Kundenname mittig in der Navigationszeile, Abschließen), Gesprächskarte genau wie am Handy (Waveform, Aufnahme, Verlauf), Zonen, dann die Checkliste, die den Rest füllt und in sich scrollt; Kamera fest am unteren Rand der Checkliste, verdeckt keine Zeile. Rechts: genau eine Lesespalte (max. `660px`, zentriert, scrollt in sich) mit Beleg-Bühne oben und Entscheidungskarte darunter. Kein Nebeneinander von Bühne und Karte, Karten so hoch wie ihr Inhalt, keine Leiste am unteren Rand.
  - **Hoch:** eine Spalte wie am Handy über die volle Breite (Kopf, Gesprächskarte, Zonen, Checkliste mit Zeilen ab `80px` und Vorschaubildern `60px`, Kamera unten in voller Breite). Ein angetippter Punkt öffnet das Detail als großes Blatt von unten (max. `80 %` der Höhe, Inhalt max. `680px` zentriert, Schließen oben rechts), die Liste bleibt abgedunkelt dahinter.
  - **PC (`data-device="pc"`):** dieselbe Quer-Anordnung, Gesamtbreite max. `1440px` zentriert; unter `1024px` Fensterbreite die Hoch-Anordnung.
  - **Demo-Steuerleiste:** in Tablet und PC eine flache Zeile (`52px`); unter `1280px` zeigen Ausrichtung, Verbindung und Farbmodus nur ihre Symbole. Am Handy unverändert.
  - **Tablet-Vorschau (`data-framed`):** Fläche `1180 x 820` (quer) bzw. `820 x 1180` (hoch), umschaltbar neben dem Geräte-Umschalter. Füllt das Fenster, sobald es nicht größer als die Fläche ist; ein echtes Tablet folgt seiner Ausrichtung. Das Detail-Blatt öffnet sich innerhalb der Fläche.
  - Touch-Ziele mindestens `44px`, Fließtext `15px` bis `17px`, Abstände `16px` / `24px`, Fotobühne `4 / 3`.

## 2. Null-Überlauf-Regel (Anti-Clip & Text-Stacking)

- Alle Container, Karten, Flex- und Grid-Kinder müssen `box-sizing: border-box;` und `min-width: 0;` respektieren.
- Mehrzeilige Karten-Inhalte (z. B. Name + Adresse + Umfang in Termin-Karten oder Titel + Untertitel in Checklisten-Zeilen) **immer vertikal stapeln** (`display: flex; flex-direction: column; gap: 2px–4px; text-align: left;`) — niemals nebeneinander laufen lassen!
- Kein Text darf jemals rechts über eine Karte oder den Handy-Rand hinausragen (`overflow-wrap: anywhere` / `overflow: hidden; text-overflow: ellipsis` wo nötig).

## 3. Einheitliches Schwarz-Weiß-Design (Monochrom)

- **`ap-mono-dark` (Standard):** Oben mattes Schwarz (`#111113`), alle Inhalts-Karten & das untere Sheet **reines Weiß (`#FFFFFF`)** mit schwarzer Schrift (`#09090B`) und schwarzen Haupt-Buttons (`#111113`).
- **`ap-mono-light`:** Komplett klares Weiß (`#FFFFFF` / `#F5F5F7`) mit schwarzer Schrift (`#09090B`) und neutralen grauen Haarlinien.
- **Einheitliche Radien auf allen Seiten:** Handy-Shell `46px`, oberes Sheet `32px 32px 0 0`, Hero-/Detail-Karten `26px`, Listenkarten `16px`.
- Keine bunten Farbflächen, kein Creme/Beige im Schwarz-Weiß-Modus.

## 4. Produktentscheidungen (Stand 29.11.2026)

Entschieden von Sascha. Jede Regel gilt für jeden Status eines Punktes (`missing`, `needs_human`, `conflict`, `filled`), nicht nur für den im Screenshot. Beim Zusammenführen von Branches prüfen, dass keine davon wieder verloren geht. Überblick über das Produkt: [`docs/README.md`](../../../docs/README.md).

### 4.1 Detailkarte

- Das Beispielfoto („so fotografieren“) steht oben in der Bühne, dort wo sonst das Kamerabild ist. Nie in der Karte darunter. Gilt für jeden offenen Fotopunkt.
- „Kunde per SMS fragen“ steht nur im Abschluss-Blatt, je offenem Fotopunkt. Nie in der Detailkarte.
- Kein Demo-Link in der Karte („Demo: nachgereichtes Foto testen“ gibt es dort nicht).
- Wenig Text. Keine erklärenden Absätze. Eine Karte, eine Handlung.

### 4.2 Fragekarte und Antworten

- Eine klare Antwort hakt den Punkt sofort ab. Die Karte zeigt sofort die nächste Frage.
- Das gilt auch für Antworten auf Fragen, die gerade nicht gestellt sind.
- Vage Antworten („ich denke 3 m“) sind nur ein Vorschlag. Der Berater bestätigt mit OK.
- Heikle Werte sind immer nur ein Vorschlag: Hauptsicherung in Ampere, Abstände und Maße, Zählerschrank-Tausch, Dacheindeckung.
- Der ✓-Knopf hakt vorab ab („Im Gespräch geklärt · Beleg folgt“). Der Beleg aus dem Ton wird im Hintergrund gesucht. Der Wert bleibt bis dahin leer.
- Ehrlicher End-Check: Findet sich kein Zitat, heißt der Punkt „Beleg im Ton fehlt“ und zählt als offen.
- Kein Text „Aufnahme starten“ auf der Fragekarte.

### 4.3 Kostenrisiko

- Ein belegter Punkt mit offenem Kostenrisiko heißt „Belegt · Kostenrisiko offen“.
- Der Knopf „Im Angebot eingeplant“ erledigt das Risiko mit einem Tipp.

### 4.4 Unterschriften

- Nur von Hand auf dem Unterschriftsfeld. Nie automatisch.
- „Unterschrift Kunde“: Kunde bestätigt die Begehung und die aufgenommenen Angaben.
- „Unterschrift Berater“: Berater bestätigt, dass die Angaben vor Ort aufgenommen wurden.
- Nach dem Speichern schließt das Blatt.

### 4.5 Texte

- Keine Gedankenstriche (— und –) in UI-Texten. Punkt, Komma oder Mittelpunkt (·) verwenden.
- Deutsch, kurz, ausgeschriebene Bauteilnamen statt Kürzel, wo Platz ist.

### 4.6 Sperrzone Kamera

`CameraViewfinderModal.tsx`, `cameraViewfinder.css`, `liveFrameCheck.ts` und `../photoQuality.ts` gehören zu Yangs Kamera-Arbeit. UI-Sitzungen ändern sie nicht und lassen in `AphanFieldStudio.tsx` die Props von `<CameraViewfinderModal>` unverändert.
