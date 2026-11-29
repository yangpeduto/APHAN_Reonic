# Verbindliche UI-Regeln (`src/components/ui-brainstorming/`)

Jeder Agent und Worker, der an Dateien in diesem Ordner arbeitet, **MUSS** diese Regeln einhalten. Keine Seite darf eigene Container-Breiten, abweichende Rahmen oder abweichende Farben einführen.

## 1. Feste Geräte-Breiten (auf JEDER Seite identisch!)

Alle Ansichten (`Heutige Termine`, `Hausbesuch`, `Beleg-Viewer`, `Eval`, `Kamera`) nutzen exakt denselben äußeren `.ap-container` + `.ap-left-pane` / `.ap-right-pane`:

- **Handy (`data-device="handy"`):**
  - Feste Breite & schlanke iPhone-Höhe: **`375px`** (`width: 375px; max-width: calc(100vw - 16px); margin: 0 auto;`)
  - Einspaltig (`grid-template-columns: minmax(0, 1fr)`), `.ap-left-pane` mit `display: flex; flex-direction: column; min-height: 790px; border-radius: 46px; overflow: hidden;` und `.ap-sheet { flex: 1; }`
  - Detailansicht immer als Bottom-Sheet-Drawer (`max-width: 375px`).
- **Tablet und PC (`data-layout="landscape" | "portrait"`, gesetzt von `useDeviceLayout.ts`, Stile in `tabletLayout.css`):**
  - Ein Konzept, zwei Anordnungen. Keine zwei Handy-Spalten nebeneinander: die linke Handy-Spalte löst sich auf (`display: contents`), ihre Teile werden Bereiche einer festen Fläche (`100dvh`), die Bereiche scrollen in sich.
  - **Quer (ab `1024px` Breite, Breite größer als Höhe):** Checklisten-Leiste links (`clamp(320px, 31%, 420px)`) mit Kamera am unteren Rand, daneben Beleg und Entscheidungskarte nebeneinander, darunter die Gesprächsleiste (nächste Frage, Aufnahme, Antwort mit OK).
  - **Hoch:** Checkliste über die volle Breite, Gesprächsleiste am unteren Rand, Kamera schwebend unten rechts. Ein angetippter Punkt öffnet Beleg und Entscheidungskarte oberhalb der Checkliste (Verhältnis `1.7fr / 1fr`), die Checkliste bleibt sichtbar.
  - **PC (`data-device="pc"`):** dieselbe Quer-Anordnung, Maximalbreite `1560px`; unter `1024px` Fensterbreite die Hoch-Anordnung.
  - **Tablet-Vorschau (`data-framed`):** Fläche `1180 x 820` (quer) bzw. `820 x 1180` (hoch), umschaltbar neben dem Geräte-Umschalter. Füllt das Fenster, sobald es nicht größer als die Fläche ist; ein echtes Tablet folgt seiner Ausrichtung.
  - Touch-Ziele mindestens `44px`, Fließtext ab `14px`, Fotobühne `4 / 3`.

## 2. Null-Überlauf-Regel (Anti-Clip & Text-Stacking)

- Alle Container, Karten, Flex- und Grid-Kinder müssen `box-sizing: border-box;` und `min-width: 0;` respektieren.
- Mehrzeilige Karten-Inhalte (z. B. Name + Adresse + Umfang in Termin-Karten oder Titel + Untertitel in Checklisten-Zeilen) **immer vertikal stapeln** (`display: flex; flex-direction: column; gap: 2px–4px; text-align: left;`) — niemals nebeneinander laufen lassen!
- Kein Text darf jemals rechts über eine Karte oder den Handy-Rand hinausragen (`overflow-wrap: anywhere` / `overflow: hidden; text-overflow: ellipsis` wo nötig).

## 3. Einheitliches Schwarz-Weiß-Design (Monochrom)

- **`ap-mono-dark` (Standard):** Oben mattes Schwarz (`#111113`), alle Inhalts-Karten & das untere Sheet **reines Weiß (`#FFFFFF`)** mit schwarzer Schrift (`#09090B`) und schwarzen Haupt-Buttons (`#111113`).
- **`ap-mono-light`:** Komplett klares Weiß (`#FFFFFF` / `#F5F5F7`) mit schwarzer Schrift (`#09090B`) und neutralen grauen Haarlinien.
- **Einheitliche Radien auf allen Seiten:** Handy-Shell `46px`, oberes Sheet `32px 32px 0 0`, Hero-/Detail-Karten `26px`, Listenkarten `16px`.
- Keine bunten Farbflächen, kein Creme/Beige im Schwarz-Weiß-Modus.
