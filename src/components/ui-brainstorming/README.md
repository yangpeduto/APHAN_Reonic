# UI-Brainstorming Studio (`src/components/ui-brainstorming/`)

Dieser Ordner gehört exklusiv zu **Zone 2 (`@saschaalexanderwirth`)** und dient zum schnellen Bauen, Vergleichen und Testen verschiedener UI-Richtungen auf **Handy, iPad und PC** — ohne Konflikte mit Yangs `src/pipeline/`-Branch oder bestehenden Smoke-Tests.

## Lokale Ports & Direktlinks

| Port / URL                                               | Variante                                   | Fokus                                                                                                                                                                                                                                       |
| -------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http://127.0.0.1:5174/` _(oder `?ui=warm-field`)_       | **Variante 01 · APHAN Warm Field & Sheet** | Basierend auf Saschas Referenz-Mockup (Obsidian `#171614` + Warm Stone `#F2EDE4`), erweitert um Konflikt-Karte, `box_2d`-Rahmen, €-Risiko-Radar, Solo-Sprachnotiz (§ 201 StGB konform), lokalen Foto-Qualitätscheck und Vonage-SMS-Anfrage. |
| `http://127.0.0.1:5175/` _(oder `?ui=werkstatt-studio`)_ | **Variante 02 · Werkstatt-Beamer Hell**    | Gleiche Interaktions-Architektur im hellen Bühnen-/Beamer-Farbraum aus `docs/UI-DESIGN.md` (Werkstattblau `#254d60`, Papier `#FFFFFF`, Haarlinien).                                                                                         |
| `http://127.0.0.1:5173/` _(oder `?ui=classic`)_          | **Basis-Stand + Varianten-Umschalter**     | Hält den ursprünglichen Stand inkl. `scripts/browser-smoke.py` grün und bietet oben den 1-Klick-Einstieg ins UI-Studio.                                                                                                                     |

## Geräte-Breakpoints (immer aktiv)

- **Handy (`< 768px`):** Einspaltiger Vor-Ort-Modus mit Zonen-Karten, abgerundetem Checklisten-Sheet, Daumen-Aktionsleiste unten (`Foto machen`, `10s Notiz`) und aufziehendem Beleg-/Konflikt-Bottom-Sheet.
- **iPad (`768px – 1179px`):** Zweispaltige Touch-Arbeitsmappe (Links: Zonen + Checkliste + Kamera-Leiste · Rechts sticky: Beleg-Zoom mit `box_2d`, Konflikt-Karte & Risiko-Radar).
- **PC / Beamer (`≥ 1180px`):** Großzügiges Studio-Split-Layout + optionaler Viewport-Simulator (`Auto`, `Handy 390px`, `iPad 834px`) in der einklappbaren Studio-Leiste.

## Neue Variante ergänzen

1. Neue Datei `Variant03MeinEntwurf.tsx` in diesem Ordner anlegen.
2. In `AphanFieldStudio.tsx` (oder `src/App.tsx`) unter eigenem `?ui=...`-Schlüssel / Port registrieren.
3. Mit `npx vite --port 5176 --host 127.0.0.1` sofort im eigenen lokalen Port öffnen.
