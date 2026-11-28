# Verbindliche UI-Regeln (`src/components/ui-brainstorming/`)

Jeder Agent und Worker, der an Dateien in diesem Ordner arbeitet, **MUSS** diese Regeln einhalten. Keine Seite darf eigene Container-Breiten, abweichende Rahmen oder abweichende Farben einführen.

## 1. Feste Geräte-Breiten (auf JEDER Seite identisch!)

Alle Ansichten (`Heutige Termine`, `Hausbesuch`, `Beleg-Viewer`, `Eval`, `Kamera`) nutzen exakt denselben äußeren `.ap-container` + `.ap-left-pane` / `.ap-right-pane`:

- **Handy (`data-device="handy"`):**
  - Feste Breite & schlanke iPhone-Höhe: **`375px`** (`width: 375px; max-width: calc(100vw - 16px); margin: 0 auto;`)
  - Einspaltig (`grid-template-columns: minmax(0, 1fr)`), `.ap-left-pane` mit `display: flex; flex-direction: column; min-height: 790px; border-radius: 46px; overflow: hidden;` und `.ap-sheet { flex: 1; }`
  - Detailansicht immer als Bottom-Sheet-Drawer (`max-width: 375px`).
- **Tablet (`data-device="tablet"`):**
  - Feste Breite: **`834px`** (`width: 834px; max-width: calc(100vw - 24px); margin: 0 auto;`)
  - Immer zweispaltig: `grid-template-columns: 360px minmax(0, 1fr); gap: 20px;`
- **PC (`data-device="pc"`):**
  - Feste Maximalbreite: **`1280px`** (`width: 100%; max-width: 1280px; margin: 0 auto;`)
  - Immer zweispaltig: `grid-template-columns: 450px minmax(0, 1fr); gap: 32px;`

## 2. Null-Überlauf-Regel (Anti-Clip & Text-Stacking)

- Alle Container, Karten, Flex- und Grid-Kinder müssen `box-sizing: border-box;` und `min-width: 0;` respektieren.
- Mehrzeilige Karten-Inhalte (z. B. Name + Adresse + Umfang in Termin-Karten oder Titel + Untertitel in Checklisten-Zeilen) **immer vertikal stapeln** (`display: flex; flex-direction: column; gap: 2px–4px; text-align: left;`) — niemals nebeneinander laufen lassen!
- Kein Text darf jemals rechts über eine Karte oder den Handy-Rand hinausragen (`overflow-wrap: anywhere` / `overflow: hidden; text-overflow: ellipsis` wo nötig).

## 3. Einheitliches Schwarz-Weiß-Design (Monochrom)

- **`ap-mono-dark` (Standard):** Oben mattes Schwarz (`#111113`), alle Inhalts-Karten & das untere Sheet **reines Weiß (`#FFFFFF`)** mit schwarzer Schrift (`#09090B`) und schwarzen Haupt-Buttons (`#111113`).
- **`ap-mono-light`:** Komplett klares Weiß (`#FFFFFF` / `#F5F5F7`) mit schwarzer Schrift (`#09090B`) und neutralen grauen Haarlinien.
- **Einheitliche Radien auf allen Seiten:** Handy-Shell `46px`, oberes Sheet `32px 32px 0 0`, Hero-/Detail-Karten `26px`, Listenkarten `16px`.
- Keine bunten Farbflächen, kein Creme/Beige im Schwarz-Weiß-Modus.
