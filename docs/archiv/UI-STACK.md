# 30 — Open-Source-UI-Bausteine & Referenz-Apps (Stand: 28.11.2026)

## Kurzfazit

Für unseren Stack (**React 19.3 + Vite 8.4 (Rolldown/Oxc) + TypeScript 7.0**) und das bestehende Design-System in `src/styles.css` (Werkstattblau `#254d60`, Papier/Salbei, `scripts/offline.mjs`, natives IndexedDB in `src/storage.ts`) ist **gezieltes Ergänzen kleiner, abhängigkeitsfreier Primitives** um Größenordnungen schneller und risikoärmer als der Umbau auf ein schweres Komplett-Framework. Die beste Kombination für ~18 Stunden Bauzeit ist **Tailwind CSS v4 (`@tailwindcss/vite`) + Base UI / shadcn-Primitives (nur Dialog/Drawer/Tabs/Popover) + `react-zoom-pan-pinch` (mit nativem SVG-Overlay für Gemini-`box_2d`) + `react-resizable-panels` + `@formkit/auto-animate` + `lucide-react`**. Für Kamera, Audio-Aufnahme, Offline-Shell und IndexedDB sind native Browser-APIs bzw. der bereits im Repo vorhandene Code (`storage.ts`, `offline.mjs`) den meisten npm-Wrappern bei React 19 + Mobile-Safari überlegen; nur für Sprachnotiz-Wellenformen (`@wavesurfer/react`) und optionale Eval-Charts (`recharts` v3) lohnen Zusatzpakete.

---

## 1. Bild-Annotation, Bounding-Box-Overlay & Zoom („Foto mit Rahmen um den Beleg“)

**Hinweis zur Gemini-Geometrie:** Gemini liefert Bounding Boxes normalisiert als `[ymin, xmin, ymax, xmax]` auf einer Skala `0–1000`. Ein `<svg viewBox="0 0 1000 1000">` exakt über dem `<img>` innerhalb eines Zoom-Containers rendert Rahmen gestochen scharf ohne Koordinaten-Umrechnung bei Resize.

| Name                                      | Link                                                                                                | Stars / Stand (11/2026)                                               | Lizenz       | Passt wegen                                                                                                                                                                                   | Risiko                                                                                                                                                            |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **react-zoom-pan-pinch**                  | [BetterTyped/react-zoom-pan-pinch](https://github.com/BetterTyped/react-zoom-pan-pinch)             | ~2,0k ★ · v4.4.0 (19.11.2026) · React 19 ✓ · ~12 kB gzip              | MIT          | `TransformWrapper` + `zoomToElement(node, scale, ms)` springt per Klick auf ein Checklisten-Feld butterweich direkt auf den Beleg-Rahmen im Foto; Touch-Pinch am Handy/Tablet out-of-the-box. | Kein eigenes Zeichen-Tool — Rahmen legt man als SVG-`<rect>` mit ins `TransformComponent` (für Read-Only-Belege sogar ein Vorteil).                               |
| **Annotorious v3 (`@annotorious/react`)** | [annotorious/annotorious](https://github.com/annotorious/annotorious)                               | ~875 ★ · v3.x aktiv (Releases bis 11/2026) · React 19 ✓ · ~45 kB gzip | BSD-3-Clause | Echtes Annotations-UI inkl. Erstellen/Verschieben von Rechtecken & Polygonen, falls der Planer im UI selbst Rahmen nachziehen soll; optional mit OpenSeadragon kombinierbar.                  | Intern in Svelte gebaut; eigenes Styling/Event-Modell kostet 1–2 h Einarbeitung und kollidiert leicht mit eigenem Pinch-Zoom.                                     |
| **react-konva (`konva` + `react-konva`)** | [konvajs/react-konva](https://github.com/konvajs/react-konva)                                       | ~6,4k ★ · v19.3.x (speziell für React ≥ 19.3) · ~55 kB gzip           | MIT          | Volle 2D-Canvas-Kontrolle für hunderte Boxen, Pfeile oder Messlinien; explizites Release `19.3.x` exakt passend zu unserem `react@19.3.1`.                                                    | Canvas skaliert auf Retina/Mobile nicht automatisch wie DOM/SVG; Text-Labels, Fokus-Ringe (A11y) und CSS-Farbvariablen aus `styles.css` gehen im Canvas verloren. |
| **OpenSeadragon**                         | [openseadragon/openseadragon](https://github.com/openseadragon/openseadragon)                       | ~3,5k ★ · v6.1.1 (09/2026) · ~65 kB gzip                              | BSD-3-Clause | Referenz für riesige Baupläne oder Drohnen-Orthofotos (Deep-Zoom / Tile-Pyramiden).                                                                                                           | Imperative DOM-API ohne offiziellen schlanken React-19-Core; für normale Smartphone-Fotos (3–8 MB) völliger Overkill.                                             |
| **react-image-annotate**                  | [UniversalDataTool/react-image-annotate](https://github.com/UniversalDataTool/react-image-annotate) | ~443 ★ · Original inaktiv (Fork `@starwit` v7.0.2 Mitte 2026)         | MIT          | Komplettes Labeling-Widget mit Sidebar, Klassen und Regionen.                                                                                                                                 | **Finger weg:** Original-Repo verwaist, alte Material-UI/React-Peer-Deps brechen unter React 19.3 + Vite 8.                                                       |

---

## 2. Split-View & Resizable Panels (Beleg links ↔ Checkliste rechts)

| Name                       | Link                                                                                | Stars / Stand (11/2026)                                                         | Lizenz | Passt wegen                                                                                                                                                                       | Risiko                                                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **react-resizable-panels** | [bvaughn/react-resizable-panels](https://github.com/bvaughn/react-resizable-panels) | ~5,5k ★ · v4.x aktiv (Releases bis Ende 2026) · React 19 ✓ · ~7 kB gzip, 0 Deps | MIT    | Industriestandard (auch Unterbau von shadcn `Resizable`). v4 unterstützt `px`/`%`/`rem`, Tastatur-Steuerung (ARIA `separator`), Einklappen per Doppelklick und Layout-Persistenz. | Unter `< 700px` Viewport muss per Media-Query auf einspaltiges Layout bzw. Bottom-Drawer gewechselt werden (kein Auto-Stacking).                  |
| **Allotment**              | [johnwalley/allotment](https://github.com/johnwalley/allotment)                     | ~1,3k ★ · aktiv · React 17/18/19 ✓ · ~16 kB gzip                                | MIT    | Direkt aus dem VS-Code-SplitView extrahiert; exzellentes Sash-Hover-Gefühl und Snap-to-Close.                                                                                     | Bringt eigenes CSS mit, das mit `styles.css` abgeglichen werden muss; `ResizeObserver`-Glitches bei schnellen Tab-Wechseln gelegentlich gemeldet. |

---

## 3. Komponenten- & Design-System (Vite-8-Setup & Passung zu `DESIGN.md`)

**Architektur-Kontext im Repo:** `APHAN_Reonic` hat noch **keine** `vite.config.ts` und nutzt Vite 8.4 (Rolldown statt esbuild/Rollup) sowie bereits 659 Zeilen sauberes Custom-CSS (`src/styles.css`) mit exakt den Farben aus `DESIGN.md` (`#254d60` Werkstattblau, `#edf2f3` Hintergrund, `#dcebe6` Salbei, lokale `Segoe UI Variable`).

| Name                                                      | Link                                                                                                                                                                      | Stars / Stand (11/2026)                                                                                   | Lizenz | Passt wegen                                                                                                                                                                                                                                                                                              | Risiko                                                                                                                                                         |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **shadcn/ui + Tailwind CSS v4**                           | [shadcn-ui/ui](https://github.com/shadcn-ui/ui) · [tailwindlabs/tailwindcss](https://github.com/tailwindlabs/tailwindcss)                                                 | ~129,3k ★ · TW v4.3+ (`@tailwindcss/vite` unterstützt Vite 8 offiziell seit v4.2.2, 03/2026) · React 19 ✓ | MIT    | Copy-Paste-Komponenten direkt in `src/components/ui/`; keine `forwardRef`-Altlasten mehr; unsere CSS-Variablen (`--ink`, `--blue`, `--sage`, `--warning`) lassen sich in 5 Minuten per `@theme` mappen; kein „generischer SaaS-Look“, wenn wir unsere Palette behalten. Setup in Vite 8: ~10 Min.        | Wenn man zu viele Standard-Karten kopiert, verwässert der ruhige „Arbeitsunterlage“-Charakter aus `DESIGN.md`.                                                 |
| **Base UI (`@base-ui-components/react`) + Vaul + Sonner** | [mui/base-ui](https://github.com/mui/base-ui) · [emilkowalski/vaul](https://github.com/emilkowalski/vaul) · [emilkowalski/sonner](https://github.com/emilkowalski/sonner) | Base UI ~11,5k ★ · Vaul ~13k ★ · Sonner ~13k ★ · alle React 19 ✓                                          | MIT    | **Leichtester Weg für Sascha**, falls `src/styles.css` führend bleiben soll: Nur ungestylte A11y-Primitives für Dialog („Beim Kunden anfragen“), Mobile-Bottom-Sheet (`vaul` für Foto-Beleg am Handy) und Live-Toasts (`sonner` bei eingehender Vonage-Antwort). Setup: 2 Min., kein Build-Plugin nötig. | Man stylt die 3–4 Overlays selbst mit den vorhandenen Klassen aus `styles.css` (ca. 40 Zeilen CSS).                                                            |
| **Radix UI Primitives**                                   | [radix-ui/primitives](https://github.com/radix-ui/primitives)                                                                                                             | ~19,5k ★ · React 19 ✓ · ~3–8 kB pro Primitive                                                             | MIT    | Extrem erprobt für `Dialog`, `Tabs`, `Popover`, `Tooltip`; Basis vieler bestehender shadcn-Snippets.                                                                                                                                                                                                     | Entwicklungstempo seit WorkOS-Übernahme spürbar langsamer als bei Base UI; einzelne Einzelpakete (`@radix-ui/react-*`) blähen `package.json` etwas auf.        |
| **Mantine v9**                                            | [mantinedev/mantine](https://github.com/mantinedev/mantine)                                                                                                               | ~32,0k ★ · v9.8.2 (11/2026) · React 19 ✓ (`deduplicateInlineStyles`) · ~35–60 kB gzip                     | MIT    | Komplettbaukasten (`@mantine/core`, `@mantine/dropzone`, `@mantine/notifications`, `Tabs`, `Modal`) — wenn man null CSS schreiben will, steht ein Formular-Tool in 1 h. Setup mit PostCSS: ~15 Min.                                                                                                      | Starker eigener Look (`MantineProvider` + globales `@mantine/core/styles.css`), überschreibt/konkurriert direkt mit Saschas bereits gebautem `src/styles.css`. |
| **HeroUI v3 (ehem. NextUI)**                              | [heroui-inc/heroui](https://github.com/heroui-inc/heroui)                                                                                                                 | ~31,3k ★ · v3.x Rewrite (Anfang 2026, TW v4 + OKLCH, ohne Provider) · React 19 ✓                          | MIT    | Schicke Compound-Components auf React-Aria-Basis, native Tailwind-v4-Integration.                                                                                                                                                                                                                        | Glänzender Consumer-/AI-SaaS-Stil widerspricht explizit `DESIGN.md` („Kein allgemeines KI-Dashboard … Werkstattblau auf Papier“).                              |
| **Park UI (Ark UI)**                                      | [cschroeter/park-ui](https://github.com/cschroeter/park-ui)                                                                                                               | ~1k+ ★ (Ökosystem mit `@ark-ui/react`) · React 19 ✓ · TW v4 / Panda                                       | MIT    | Saubere Copy-Paste-Alternative zu shadcn auf Basis von Ark UI State-Machines.                                                                                                                                                                                                                            | Deutlich kleinere Snippet-/KI-Trefferdichte als shadcn/ui — kostet im 18-h-Hackathon unnötig Nachschlagezeit.                                                  |

**Empfehlung Kategorie 3:** Entweder **Tailwind v4 (`@tailwindcss/vite`) + 5 gezielte shadcn-Primitives** (wenn Sascha schnell mit Utility-Klassen bauen will) **oder** das bestehende `src/styles.css` behalten und nur **Base UI / Radix Dialog + `vaul` + `sonner`** dazunehmen. Kein Mantine/HeroUI über das vorhandene Stylesheet stülpen.

---

## 4. Animation & Micro-Interactions („Checkliste füllt sich live“)

| Name                                             | Link                                                              | Stars / Stand (11/2026)                                                      | Lizenz | Passt wegen                                                                                                                                                                                                                                                | Risiko                                                                                                                                                           |
| ------------------------------------------------ | ----------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AutoAnimate (`@formkit/auto-animate`)**        | [formkit/auto-animate](https://github.com/formkit/auto-animate)   | ~13,6k ★ · stabil · React 19 ✓ · **~2,2 kB gzip**                            | MIT    | **1 Zeile Code** (`const [parent] = useAutoAnimate()`): Wenn der Filter „Handlungsbedarf“ umschaltet oder Gemini live Felder von `missing` auf `filled`/`conflict` setzt, gleiten Karten automatisch an ihren Platz. Respektiert `prefers-reduced-motion`. | Nur für Listen-Insert/Remove/Reorder gedacht, nicht für komplexe Keyframe-Choreografien.                                                                         |
| **Motion (`motion/react`, ehem. Framer Motion)** | [motiondivision/motion](https://github.com/motiondivision/motion) | ~35,0k+ ★ · aktiv 2026 · React 19 ✓ · ~34 kB gzip (~4,6 kB mit `LazyMotion`) | MIT    | `layoutId` für fliegende Beleg-Badges, sanftes Aufklappen der Konflikt-Karte (`AnimatePresence`), pulsierender Rahmen auf dem Foto beim Feldwechsel. Wichtig: Paket heißt jetzt `motion` (`import { motion } from "motion/react"`).                        | Volles Bundle ~34 kB; Layout-Animationen innerhalb von `react-resizable-panels` brauchen `layout="position"`, sonst verzerren Inhalte beim Ziehen des Splitters. |

---

## 5. Audio/Sprachnotiz, Kamera-Capture & PWA/Offline

**Wichtiger Befund im Repo:** `APHAN_Reonic` besitzt bereits eine funktionierende Offline-Shell (`scripts/offline.mjs` erzeugt `dist/sw.js` mit SHA-256-Precache) und eine saubere, serialisierte IndexedDB-Schicht (`src/storage.ts`, 47 Zeilen, speichert `File`/`Blob` direkt).

| Name                                                                                       | Link                                                                                                            | Stars / Stand (11/2026)                                                                         | Lizenz           | Passt wegen                                                                                                                                                                                                                                                                                                       | Risiko                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **wavesurfer.js v8 + `@wavesurfer/react`**                                                 | [katspaugh/wavesurfer.js](https://github.com/katspaugh/wavesurfer.js)                                           | ~10,5k ★ (`@wavesurfer/react` ~133 ★) · **v8.1.0 (12.11.2026)** · React 19 ✓ · ~22 kB gzip      | BSD-3-Clause     | Bringt das offizielle **Record-Plugin** (Live-Mikrofon-Wellenform für die 10-s-Solo-Sprachnotiz vor Abfahrt → Gradium STT) + klickbare Wiedergabe mit Zeitmarken passend zu Transkript-Zitaten.                                                                                                                   | `AudioContext` darf im Browser erst nach echtem User-Click starten; auf iOS Safari `audio/mp4` als Fallback zu `audio/webm` prüfen (`MediaRecorder.isTypeSupported`).                                            |
| **react-audio-voice-recorder**                                                             | [samhirtarif/react-audio-voice-recorder](https://github.com/samhirtarif/react-audio-voice-recorder)             | ~261 ★ · wenig Aktivität 2025/26 · Peer `>=16.2`                                                | MIT              | Fertiger Aufnahme-Button mit Pause/Stopp und Blob-Callback in 5 Minuten.                                                                                                                                                                                                                                          | Kaum gepflegt, festes eigenes Styling, keine anklickbaren Transkript-Segmente. `MediaRecorder` + Wavesurfer Record-Plugin ist stärker.                                                                           |
| **Native `<input type="file" accept="image/*" capture="environment">` + `react-dropzone`** | [react-dropzone/react-dropzone](https://github.com/react-dropzone/react-dropzone)                               | ~11,0k ★ · **v20.2.1 (11/2026)** · React 19 ✓ · ~6,2 kB gzip                                    | MIT              | Öffnet am Smartphone **sofort die echte Systemkamera** (volle Sensorauflösung, Blitz, Autofokus im dunklen Heizungskeller!) und bietet am Desktop Drag-&-Drop für den ganzen Hausbesuch-Ordner. Für den lokalen Unschärfe-/Helligkeitscheck reicht ein 20-Zeilen-`<canvas>`-Laplacian/Luminanz-Check beim Import. | Keins.                                                                                                                                                                                                           |
| **react-webcam**                                                                           | [mozmorris/react-webcam](https://github.com/mozmorris/react-webcam)                                             | ~1,8k ★ · Reifegrad stabil · ~5 kB gzip                                                         | MIT              | Live-Sucher direkt im Browser-Tab (z. B. für Laptop-Bühnendemo ohne Handy).                                                                                                                                                                                                                                       | Im Web-Stream auf iOS/Android schlechtere Auflösung, kein echter Hardware-Blitz im dunklen Zählerschrank, Kamera-Berechtigungsdialoge brechen im In-App-Browser oft ab. Nur als Desktop-Zusatz sinnvoll.         |
| **vite-plugin-pwa**                                                                        | [vite-pwa/vite-plugin-pwa](https://github.com/vite-pwa/vite-plugin-pwa)                                         | ~4,2k+ ★ · v1.3+ / v2.x (Vite-8-Support nachgezogen, Node ≥ 20.19)                              | MIT              | Workbox-Strategien, Web-App-Manifest und Auto-Update-Prompt.                                                                                                                                                                                                                                                      | **Nicht nötig / Risiko:** `scripts/offline.mjs` im Repo baut bereits deterministisch `dist/sw.js` ohne Workbox-Magie. Ein Umbau auf `vite-plugin-pwa` unter Vite 8 (Rolldown) riskiert unnötige Build-Konflikte. |
| **Dexie.js (`dexie` + `dexie-react-hooks`)** vs. **idb**                                   | [dexie/Dexie.js](https://github.com/dexie/Dexie.js) · [jakearchibald/idb](https://github.com/jakearchibald/idb) | Dexie ~14,7k ★ (~28 kB gzip, Apache-2.0) · `idb` ~7,4k ★ (~1,3 kB gzip, ISC) · beide React 19 ✓ | Apache-2.0 / ISC | `useLiveQuery` (Dexie) hält mehrere Stores (`visits`, `evalRuns`, `pendingUploads`) reaktiv synchron; `idb` ist minimaler Promise-Wrapper.                                                                                                                                                                        | `src/storage.ts` funktioniert bereits fehlerfrei! Nur auf `idb` oder `dexie` wechseln, falls mehrere parallele Besuche + Offline-Sync-Queue getrennt indiziert werden müssen.                                    |

---

## 6. Icons & Diagramme für den Eval-Tab

| Name                         | Link                                                          | Stars / Stand (11/2026)                                                        | Lizenz     | Passt wegen                                                                                                                                                                                                                                              | Risiko                                                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Lucide (`lucide-react`)**  | [lucide-icons/lucide](https://github.com/lucide-icons/lucide) | ~23,9k+ ★ · **v1.0+ (06/2026)** · React 19 ✓ · ~0,5 kB pro Icon (Tree-Shaking) | ISC        | Klare, technische Strich-Icons (`Zap`, `ShieldAlert`, `Camera`, `Mic`, `SplitSquareHorizontal`, `CheckCircle2`, `FileWarning`), passen perfekt zur sachlichen Begehungs-Ästhetik.                                                                        | **Wichtig seit v1.0 (Juni 2026):** Marken-Logos (WhatsApp, GitHub etc.) wurden aus Rechtsgründen entfernt — für Vonage/WhatsApp ein kurzes Inline-SVG nutzen. |
| **Recharts v3**              | [recharts/recharts](https://github.com/recharts/recharts)     | ~27,8k+ ★ · **v3.11.2 (11/2026)** · React 19 nativ ✓ · ~45 kB gzip             | MIT        | Schnellster Weg für den **Eval-Tab** (gestapeltes Balkendiagramm: `filled` vs. `conflict` vs. `needs_human` über 6–8 synthetische Begehungen; Genauigkeit pro Feldtyp). Wichtig: `recharts@^3.11` installieren (alte 2.x hatten React-19-Peer-Probleme). | Für 2 schlichte Balken im Eval-Tab reicht oft auch reines CSS-Grid/SVG-Balken (spart 45 kB und entspricht `DESIGN.md`: „keine generische KPI-Reihe“).         |
| **visx (`@visx/*`)**         | [airbnb/visx](https://github.com/airbnb/visx)                 | ~21,1k ★ · **v4.0.0 (11.06.2026, React-19-Release!)** · modular                | MIT        | Volle SVG-Kontrolle, falls wir eine maßgeschneiderte Konfidenz-Matrix bauen wollen; seit Juni 2026 offiziell React-19-kompatibel.                                                                                                                        | Viel Boilerplate (Scales, Axes, Group von Hand) — frisst im Hackathon leicht 2 Stunden für einen simplen Eval-Chart.                                          |
| **Tremor (`@tremor/react`)** | [tremorlabs/tremor](https://github.com/tremorlabs/tremor)     | ~3,7k–16k ★ (Paket/Org) · `@tremor/react` steht bei v3.18.7 (01/2025)          | Apache-2.0 | Schöne fertige Dashboard-Karten & BarLists (heute eher als Copy-Paste „Tremor Raw“ genutzt).                                                                                                                                                             | **Nicht als npm-Paket installieren:** `@tremor/react` hat Stand 11/2026 keinen offiziellen React-19-Support und erzeugt `ERESOLVE`-Warnungen.                 |

---

## 7. Komplette Open-Source-Apps & UI-Kits zum Abschauen von Mustern

_(Hinweis: Lizenz beachten! Aus **MIT / Apache-2.0**-Repos dürfen wir UI-Komponenten und Logik direkt adaptieren; **AGPL/GPL**-Projekte nur als visuelle UX-Inspiration nutzen, keinen Code kopieren.)_

| Name                                     | Link                                                                                                                                                | Stars / Stand (11/2026)                                   | Lizenz         | Was wir konkret übernehmen können                                                                                                                                                                                                                                 | Risiko / Grenze                                                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Extend UI (`extend-hq/ui`)**           | [extend-hq/ui](https://github.com/extend-hq/ui)                                                                                                     | ~1,7k ★ · aktiv 2026 · React + Tailwind + shadcn-Registry | **MIT**        | **Volltreffer für unser Kern-Pattern:** Ausgekuppeltes UI-Kit von Extend.ai speziell für KI-Dokumenten-Extraktion. Enthält fertige React-Muster für **Bounding-Box-Citations** (Klick auf Feld → Zoom & Highlight im Beleg), Konfidenz-Badges und Edit-Overrides. | Primär auf PDFs ausgelegt; die Citation-Overlay- und Split-Review-Logik lässt sich aber 1:1 auf unsere Hausbesuch-Fotos übertragen. |
| **OpenContracts**                        | [Open-Source-Legal/OpenContracts](https://github.com/Open-Source-Legal/OpenContracts)                                                               | ~1,55k ★ · aktiv 2026 · React + TypeScript                | **MIT**        | Sauberes React-UI für „Frage/Datenfeld rechts ↔ verknüpfte Text-/Bild-Annotationen links“ inkl. Sprungmarken in langen Dokumenten/Transkripten.                                                                                                                   | Backend (Django/GraphQL) ignorieren — nur die Frontend-Komponenten für Source-Pinning anschauen.                                    |
| **Voxel51 FiftyOne (`app/`)**            | [voxel51/fiftyone](https://github.com/voxel51/fiftyone)                                                                                             | ~11,0k+ ★ · **v2.27.0 (18.11.2026)** · React + TS         | **Apache-2.0** | Beste UX-Referenz für **Foto-Triage + Filterchips** („Nur Konflikte / niedrige Konfidenz / fehlende Pflichtfelder“) und scharfe Bounding-Box-Labels auf unruhigen Realwelt-Fotos.                                                                                 | Monorepo ist riesig — nicht einbinden, nur das Overlay- & Filter-Design im `app/packages`-Ordner als Vorbild nehmen.                |
| **Label Studio (`web/`)**                | [HumanSignal/label-studio](https://github.com/HumanSignal/label-studio)                                                                             | ~29,0k ★ · aktiv 2026 · React                             | **Apache-2.0** | Bewährte **Tastatur-Shortcuts für Schnell-Review** (`1`/`2` für Quelle A/B bei Konflikt, `Space` für Audio-Zitat abspielen, `Enter` = Bestätigen & nächstes offenes Feld) sowie gekoppelte Audio-Waveform + Transkript-Segmente.                                  | Nutzt intern `mobx-state-tree` — keinen Code kopieren, nur das Shortcut- und Review-Queue-Interaktionsmuster nachbauen.             |
| **Langfuse** & **Promptfoo (`src/app`)** | [langfuse/langfuse](https://github.com/langfuse/langfuse) (~37,7k ★) · [promptfoo/promptfoo](https://github.com/promptfoo/promptfoo) (~28,0k ★)     | beide hochaktiv 11/2026 · React                           | **MIT**        | Perfekte Vorlage für unseren **Eval-Tab (Minute 4:05 der Demo)**: Pass/Fail-Matrix je Testhaus × Checklisten-Sektion, Latenz/Kosten-Badge und ehrliche Hervorhebung von `needs_human` (z. B. verplombter HAK) statt 100-%-Fake-Score.                             | Komplette Plattformen; wir bauen nur die kompakte Matrix-Ansicht für unsere 5–8 synthetischen Begehungen nach.                      |
| **DocuSeal** / **Documenso**             | [docusealco/docuseal](https://github.com/docusealco/docuseal) (~19,2k ★) · [documenso/documenso](https://github.com/documenso/documenso) (~15,9k ★) | aktiv 2026                                                | **AGPL-3.0**   | Reine **UX-Inspiration** für den Kunden-Link per Vonage-SMS („1 fehlendes Foto vom Hausanschlusskasten hochladen — ohne Login, 2 Klicks am Handy“).                                                                                                               | **AGPL-3.0: Keinen Code übernehmen!** Unser Repo wird vor Sonntag 13:00 öffentlich (MIT/Hackathon).                                 |

---

## Empfohlene Kombination für APHAN_Reonic (~18 h, minimaler Reibungsverlust)

Da `src/styles.css` (Palette + Typografie gemäß `DESIGN.md`), `src/storage.ts` (IndexedDB) und `scripts/offline.mjs` (Service Worker) im Repo bereits sauber stehen, installieren wir **kein** schweres Komponenten-Framework, das unser CSS zerschießt, sondern exakt die **7 hochspezialisierten MIT/ISC/BSD-Bausteine**, die echten Mehrwert auf der Bühne liefern:

1. **Zoom & Beleg-Fokus im Foto:** `react-zoom-pan-pinch` + natives `<svg viewBox="0 0 1000 1000">`-Overlay (rendert Gemini `box_2d` ohne Umrechnungsfehler).
2. **Split-View Desktop & Drawer Mobile:** `react-resizable-panels` (Desktop) + `vaul` (zieht am Smartphone den Foto-/Zitat-Beleg von unten auf).
3. **Live-Listen & Status-Feedback:** `@formkit/auto-animate` (Checkliste & Filter sortieren weich um) + `sonner` (Live-Toast: _„Kunde hat HAK-Foto per SMS nachgereicht — Slot aktualisiert“_).
4. **Audio-Sprachnotiz & Icons & Eval-Chart:** `wavesurfer.js` + `@wavesurfer/react` (10-s-Berater-Sprachnotiz + Zitat-Player), `lucide-react` (Icons), `recharts` v3 (Eval-Tab).
5. **Vite-8-React-Plugin** ergänzen (`@vitejs/plugin-react` v6 nutzt Oxc für Fast Refresh in Vite 8), optional `@tailwindcss/vite` falls Sascha Utility-Klassen neben `styles.css` nutzen möchte.

### `npm i`-Zeile (für Saschas `ui/*`-Branch, geprüft auf React 19.3 + Vite 8.4)

```bash
npm i react-zoom-pan-pinch react-resizable-panels @formkit/auto-animate lucide-react wavesurfer.js @wavesurfer/react sonner vaul recharts
npm i -D @vitejs/plugin-react
```

_(Optional, falls Tailwind v4 gewünscht ist: `npm i -D tailwindcss @tailwindcss/vite` — in `styles.css` bestehende Variablen einfach behalten.)_

---

## Die 3 wichtigsten Code-Muster für Sascha

### Muster 1: Foto mit Gemini-`box_2d`-Rahmen + Auto-Zoom per Klick auf ein Feld

Gemini liefert `box2d: [ymin, xmin, ymax, xmax]` normiert auf `0..1000`. Durch das `viewBox="0 0 1000 1000"`-SVG über dem Bild stimmen die Rahmen bei jeder Bildgröße, und `zoomToElement` fährt beim Klick in der Checkliste direkt auf das Bauteil (z. B. Schraubsicherung oder Typenschild):

```tsx
import { useEffect, useRef } from 'react';
import {
  TransformWrapper,
  TransformComponent,
  type ReactZoomPanPinchRef,
} from 'react-zoom-pan-pinch';

type Box2D = [ymin: number, xmin: number, ymax: number, xmax: number]; // 0..1000

export function PhotoEvidence({
  src,
  boxes,
  activeId,
}: {
  src: string;
  boxes: { id: string; label: string; box: Box2D; tone: 'ok' | 'warn' | 'conflict' }[];
  activeId?: string;
}) {
  const zoomRef = useRef<ReactZoomPanPinchRef>(null);

  useEffect(() => {
    if (!activeId || !zoomRef.current) return;
    const el = document.getElementById(`bbox-${activeId}`);
    if (el) zoomRef.current.zoomToElement(el, 2.4, 320, 'easeOut');
  }, [activeId]);

  return (
    <TransformWrapper ref={zoomRef} minScale={1} maxScale={6} centerOnInit>
      <TransformComponent wrapperStyle={{ width: '100%', borderRadius: 8 }}>
        <div style={{ position: 'relative', display: 'inline-block', width: '100%' }}>
          <img
            src={src}
            alt="Belegfoto"
            style={{ display: 'block', width: '100%', height: 'auto' }}
          />
          <svg
            viewBox="0 0 1000 1000"
            preserveAspectRatio="none"
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
            }}
          >
            {boxes.map(({ id, box: [y1, x1, y2, x2], tone }) => (
              <rect
                key={id}
                id={`bbox-${id}`}
                x={x1}
                y={y1}
                width={x2 - x1}
                height={y2 - y1}
                rx={8}
                fill={id === activeId ? 'rgba(37, 77, 96, 0.16)' : 'none'}
                stroke={tone === 'conflict' ? '#8c3b46' : tone === 'warn' ? '#8b4b23' : '#254d60'}
                strokeWidth={id === activeId ? 8 : 4}
                vectorEffect="non-scaling-stroke"
              />
            ))}
          </svg>
        </div>
      </TransformComponent>
    </TransformWrapper>
  );
}
```

### Muster 2: Resizable Split-View + Live-animierte Checkliste (`react-resizable-panels` + `auto-animate`)

Verbindet links den Beleg-Viewer und rechts die Fragenliste; wenn Pipeline-Ergebnisse eintreffen oder „Nur Handlungsbedarf“ gefiltert wird, animiert `useAutoAnimate` alle Statuswechsel mit 2 kB Overhead:

```tsx
import { Panel, PanelGroup, PanelResizeHandle } from 'react-resizable-panels';
import { useAutoAnimate } from '@formkit/auto-animate/react';

export function ReviewWorkspace({
  evidencePane,
  answers,
  renderAnswer,
}: {
  evidencePane: React.ReactNode;
  answers: { id: string }[];
  renderAnswer: (a: any) => React.ReactNode;
}) {
  const [listRef] = useAutoAnimate<HTMLDivElement>({ duration: 220 });

  return (
    <PanelGroup direction="horizontal" autoSaveId="aphan-review-split">
      <Panel defaultSize={48} minSize={30}>
        {evidencePane}
      </Panel>
      <PanelResizeHandle
        style={{ width: 12, cursor: 'col-resize', display: 'grid', placeItems: 'center' }}
        aria-label="Spaltenbreite anpassen"
      >
        <div style={{ width: 2, height: 36, background: 'var(--line)', borderRadius: 2 }} />
      </PanelResizeHandle>
      <Panel defaultSize={52} minSize={35}>
        <div ref={listRef}>
          {answers.map((a) => (
            <div key={a.id}>{renderAnswer(a)}</div>
          ))}
        </div>
      </Panel>
    </PanelGroup>
  );
}
```

### Muster 3: Lokaler Foto-Qualitätscheck vor Ort (0 kB Deps, Millisekunden im Browser)

Fängt verwackelte oder zu dunkle Kellerfotos **sofort offline beim Aufnehmen** ab (Demo-Moment `0:00–0:35`), noch bevor das Bild hochgeladen wird:

```ts
export async function checkImageQuality(file: Blob): Promise<{
  ok: boolean;
  brightness: number;
  sharpness: number;
  reason?: 'too_dark' | 'blurry';
}> {
  const bmp = await createImageBitmap(file);
  const w = 256;
  const h = Math.max(1, Math.round((bmp.height / bmp.width) * w));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();

  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  let lumSum = 0;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const y = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    gray[p] = y;
    lumSum += y;
  }
  const brightness = lumSum / gray.length; // 0..255

  // Varianz des Laplace-Operators als schnelles Schärfemaß
  let lapSum = 0,
    lapSq = 0,
    n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const lap = 4 * gray[idx] - gray[idx - 1] - gray[idx + 1] - gray[idx - w] - gray[idx + w];
      lapSum += lap;
      lapSq += lap * lap;
      n++;
    }
  }
  const mean = lapSum / n;
  const sharpness = lapSq / n - mean * mean;

  if (brightness < 42) return { ok: false, brightness, sharpness, reason: 'too_dark' };
  if (sharpness < 90) return { ok: false, brightness, sharpness, reason: 'blurry' };
  return { ok: true, brightness, sharpness };
}
```

---

## Konfidenz & Prüfgrenzen

- **Konfidenz: Hoch.** Stack-Versionen im Ziel-Repo (`react@19.3.1`, `vite@8.4.0`, `typescript@7.0.2`), vorhandenes CSS/Offline-Setup (`src/styles.css`, `src/storage.ts`, `scripts/offline.mjs`) und die aktuellen 2026er Paketstände (`react-zoom-pan-pinch` v4.4, `wavesurfer.js` v8.1, `recharts` v3.11, `visx` v4.0, `lucide-react` v1.0+, `@vitejs/plugin-react` v6 + `@tailwindcss/vite` v4.2.2+ für Vite 8) wurden per Websuche und Repo-Read verifiziert.
- **Nicht live ausgeführt (gemäß Auftrag nichts installiert):** Kein `npm install --dry-run` gegen die exakte Peer-Dependency-Auflösung unter `typescript@7.0.2` gefahren; alle empfohlenen Pakete führen jedoch React 19 in ihren Peer-Dependencies und bringen eigene `.d.ts`-Typen mit.
