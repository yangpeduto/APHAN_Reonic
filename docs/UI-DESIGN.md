# Visuelle Richtung & UI-Spezifikation (für Sascha)

> **Kontext:** Entwurf für die Bühnen-Demo (Big Berlin Hack 2026, Reonic-Challenge). Basiert auf `DESIGN.md`, `DEMO.md`, `16-ux-beleg-review.md`, Sichtung der echten Challenge-Fotos (Keller, alte Ferraris-Zähler, Schraubsicherungen, graue Außenaufnahmen im gemischten 9:16- und 16:9-Format) sowie Referenzen aus 2025/2026 (Linear, Vercel, Raycast, Rossum, Abridge, CompanyCam, Tractable).
> _Hinweis:_ `APHAN_Reonic/docs/RECHERCHE-USP.md` lag im Repo nicht vor; die USP-Punkte stammen aus `16-ux-beleg-review.md` und `DEMO.md`. Reonics exakte Brand-Hexcodes sind nicht öffentlich dokumentiert (ungeprüft), der Stil orientiert sich am öffentlichen B2B-Auftritt von reonic.com.

---

## 1. Design-Richtung in 3 Sätzen

1. **Wir bleiben bei der bestehenden `DESIGN.md`-Palette (Werkstattblau `#254d60`, Papier `#ffffff`, Zeichenuntergrund `#edf2f3`) und verbinden sie mit der funktionalen Klarheit von Reonic und modernen Engineering-UIs (Linear/Vercel/Rossum):** Helle, ruhige Arbeitsflächen mit 1px-Haarlinien statt schwerer Schatten, weil die echten Bestandsfotos (dunkle Keller, Blitzlicht, Beton, alte Zählerschränke) auf hellem Papier sofort scharf und lesbar wirken — auf einem Dark-Mode-Canvas würden sie optisch absaufen.
2. **Kein KI-Dashboard, sondern eine überprüfbare Arbeitsunterlage („Verifiability by Design“ wie Abridge & Rossum):** Keine lila Verläufe, keine KPI-Kachelwand und keine rohen Prozentzahlen, sondern die direkte, klickbare Verbindung zwischen Checklisten-Feld, Foto-Ausschnitt (Bounding Box) und Transkript-Zitat.
3. **Exception-First statt Formular-Wand:** Die Oberfläche lenkt den Blick auf der Bühne sofort auf die wenigen kritischen Punkte (Konflikte, fehlende Pflichtfotos, teure Risiken wie Asbest/Zählerschrank), während sicher belegte Felder ruhig im Hintergrund bleiben und per 1-Klick freigegeben werden.

---

## 2. Design-Tokens (fertiger CSS-Block)

Heller Bühnenmodus als Default (maximaler Kontrast auf Beamer/Leinwand und bei Tageslicht vor Ort); optionaler Dark-Mode über `[data-theme="dark"]` (z. B. für dunkle Keller oder Abend-Demo).

```css
/* ==========================================================================
   APHAN · Reonic Beleg-Review Design Tokens
   Basis: DESIGN.md (Werkstattblau) + Haarlinien-Craft (Linear/Vercel/Rossum)
   ========================================================================== */

:root {
  /* --- Schriftfamilien (offline-fähig, kein Webfont-Blocker) --- */
  --font-sans: 'Inter Variable', 'Inter', 'Segoe UI Variable', 'Segoe UI', system-ui, -apple-system,
    sans-serif;
  --font-mono: 'JetBrains Mono', 'Cascadia Mono', 'Consolas', ui-monospace, monospace;

  /* --- Typo-Skala (1rem = 16px, tight tracking auf Headlines) --- */
  --text-xs: 0.75rem; /* 12px · Meta, Zeitstempel, Beleg-Chips */
  --text-sm: 0.8125rem; /* 13px · Tabellenzellen, Status-Chips, Hilfstext */
  --text-base: 0.875rem; /* 14px · Standard-UI, Feldtitel, Werte */
  --text-md: 1rem; /* 16px · Karten-Überschriften, Konflikt-Titel */
  --text-lg: 1.25rem; /* 20px · Sektions-Header */
  --text-xl: 1.5rem; /* 24px · Seiten-Titel (tracking: -0.02em) */

  --leading-tight: 1.25;
  --leading-normal: 1.45;
  --leading-relaxed: 1.6;

  --weight-regular: 400;
  --weight-medium: 500; /* Feldtitel, Chips, aktive Tabs */
  --weight-semibold: 600; /* Werte, Überschriften, CTAs */

  /* --- Flächen & Text (Heller Bühnenmodus) --- */
  --bg-canvas: #f5f7f8; /* App-Hintergrund (ruhiger als #edf2f3) */
  --bg-surface: #ffffff; /* Karten, Checklisten-Spalte, Header */
  --bg-subtle: #edf2f3; /* Zeichenuntergrund, Filter-Leiste, Hover */
  --bg-media: #161d22; /* Neutraler dunkler Träger für Fotos (9:16 & 16:9) */

  --text-primary: #182b34; /* Tinte dunkel (hoher Beamer-Kontrast) */
  --text-secondary: #49606c; /* Labels, Erklärtexte */
  --text-muted: #708590; /* Platzhalter, Metadaten */
  --text-inverse: #ffffff;

  /* --- Haarlinien & Ränder --- */
  --border-subtle: rgba(33, 62, 75, 0.1);
  --border-default: rgba(33, 62, 75, 0.16);
  --border-strong: rgba(33, 62, 75, 0.28);

  /* --- Marken- & Interaktionsakzent (DESIGN.md Werkstattblau) --- */
  --accent-primary: #254d60;
  --accent-primary-hover: #1c3c4b;
  --accent-primary-soft: rgba(37, 77, 96, 0.09);
  --accent-focus-ring: rgba(37, 77, 96, 0.28);

  /* --- Status-Tokens (immer mit Text + Icon, nie nur Farbe) --- */
  /* 1. filled: Sicher belegt / bestätigt */
  --status-filled-fg: #14533c;
  --status-filled-bg: #dcebe6;
  --status-filled-border: #b4d8cc;
  --status-filled-dot: #1f7a58;

  /* 2. missing: Pflichtbeleg fehlt */
  --status-missing-fg: #7c2d12;
  --status-missing-bg: #fef2ec;
  --status-missing-border: #f5c6b3;
  --status-missing-dot: #c2410c;

  /* 3. conflict: Widerspruch Foto vs. Gespräch */
  --status-conflict-fg: #991b1b;
  --status-conflict-bg: #fef2f2;
  --status-conflict-border: #f5b8b8;
  --status-conflict-dot: #dc2626;

  /* 4. needs_human: Unsicher / Fachprüfung offen */
  --status-human-fg: #854d0e;
  --status-human-bg: #f8ebdc;
  --status-human-border: #e8cfa8;
  --status-human-dot: #ca8a04;

  /* 5. risk: Teures Risiko (Asbest, alter Zählerschrank) */
  --status-risk-fg: #7f1d1d;
  --status-risk-bg: #fff1f2;
  --status-risk-border: #fda4af;
  --status-risk-dot: #e11d48;

  /* --- Foto-Bounding-Box & Transkript-Highlight --- */
  --bbox-stroke: #38bdf8;
  --bbox-fill: rgba(56, 189, 248, 0.16);
  --bbox-conflict-stroke: #ef4444;
  --bbox-conflict-fill: rgba(239, 68, 68, 0.18);
  --quote-highlight-bg: #fef08a;

  /* --- Radien (sachlich, nicht spielerisch) --- */
  --radius-sm: 4px; /* Status-Chips, Beleg-Tags, Badges */
  --radius-md: 8px; /* Buttons, Inputs, kleine Karten */
  --radius-lg: 12px; /* Haupt-Panels, Konflikt-Karte, Modal */
  --radius-pill: 999px;

  /* --- Schatten (minimal, Struktur kommt über Haarlinien) --- */
  --shadow-xs: 0 1px 2px rgba(24, 43, 52, 0.04);
  --shadow-sm: 0 2px 6px rgba(24, 43, 52, 0.06);
  --shadow-md: 0 8px 24px rgba(24, 43, 52, 0.1);

  /* --- Abstände (4px-Raster) --- */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 20px;
  --space-6: 24px;
  --space-8: 32px;

  /* --- Motion --- */
  --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --dur-fast: 140ms;
  --dur-base: 220ms;
  --dur-slow: 360ms;
}

/* Optionaler Dark-Mode (z. B. für dunkle Keller oder Abend-Demo) */
[data-theme='dark'] {
  --bg-canvas: #0e1317;
  --bg-surface: #151c21;
  --bg-subtle: #1c262d;
  --bg-media: #090d10;

  --text-primary: #eef3f5;
  --text-secondary: #a4b5be;
  --text-muted: #6f8490;

  --border-subtle: rgba(238, 243, 245, 0.08);
  --border-default: rgba(238, 243, 245, 0.14);
  --border-strong: rgba(238, 243, 245, 0.24);

  --accent-primary: #5aa3c2;
  --accent-primary-hover: #73b6d3;
  --accent-primary-soft: rgba(90, 163, 194, 0.14);

  --status-filled-fg: #86efac;
  --status-filled-bg: rgba(31, 122, 88, 0.22);
  --status-filled-border: rgba(134, 239, 172, 0.25);

  --status-missing-fg: #fdba74;
  --status-missing-bg: rgba(194, 65, 12, 0.22);
  --status-missing-border: rgba(253, 186, 116, 0.25);

  --status-conflict-fg: #fca5a5;
  --status-conflict-bg: rgba(220, 38, 38, 0.22);
  --status-conflict-border: rgba(252, 165, 165, 0.25);

  --status-human-fg: #fde047;
  --status-human-bg: rgba(202, 138, 4, 0.22);
  --status-human-border: rgba(253, 224, 71, 0.25);

  --status-risk-fg: #fda4af;
  --status-risk-bg: rgba(225, 29, 72, 0.24);
  --status-risk-border: rgba(253, 164, 175, 0.3);

  --quote-highlight-bg: rgba(250, 204, 21, 0.26);
}
```

---

## 3. Die 4 Schlüssel-Screens + Live-Fill-Moment

### (a) Mobil: „Vor der Abfahrt“-Check (Berater vor Ort, 390px)

```text
+---------------------------------------+
| <- Objekt: Bergstraße 14    [Offline] |
| 18/22 belegt · 2 fehlen · 1 Risiko    |
| [=================-----] 82 %         |
+---------------------------------------+
|  [ 📷 Foto nachlegen ] [ 🎙️ Notiz ]   |  <-- Sticky Action-Bar
+---------------------------------------+
| ! RISIKO · Immer prüfen               |
| Alter Zählerschrank (Schraubsich.)    |
| Detailfoto Typenschild empfohlen      |
| [ 📷 Detailfoto aufnehmen ]           |
+---------------------------------------+
| FEHLT (2)                             |
| +-----------------------------------+ |
| | ● Fehlt · Hausanschlusskasten     | |
| | Pflicht für Netzbetreiber-Anfrage | |
| | [ 📷 Foto aufnehmen ]             | |
| +-----------------------------------+ |
| +-----------------------------------+ |
| | ● Prüfen · Dachziegel (unscharf)  | |
| | Foto #04 leicht verwackelt        | |
| | [ 📷 Neu aufnehmen ] [ Beibeh. ]  | |
| +-----------------------------------+ |
|                                       |
| > 18 sicher belegte Felder anzeigen   |  <-- Standardmäßig eingeklappt
+---------------------------------------+
```

- **Einhand-Bedienung:** Alle primären Buttons mind. `44px` hoch, volle Breite in der Karte.
- **Offline-Ehrlichkeit:** Kleiner Status-Chip oben rechts (`Offline · lokal gesichert` oder `Synchronisiert`), nie stillschweigend fehlschlagen.
- **Null Ablenkung:** Die 18 grünen Felder sind eingeklappt — der Berater sieht in 3 Sekunden, was vor der Abfahrt noch fehlt.

---

### (b) Desktop: Prüfansicht Split-View (Planer im Büro, ≥ 1280px)

```text
+-----------------------------------------------------------------------------+
| APHAN · Begehung Bergstraße 14    [ Prüfen ] [ Aufnehmen ] [ Eval ]  [JSON] |
+-----------------------------------------------------------------------------+
| Filter: [Alle 24] [*Handlungsbedarf 4*] [Konflikte 1] [Fehlt 2] [Risiko 2]  |
|                                         [ ✓ Alle 18 sicheren bestätigen ]   |
+--------------------------------------+--------------------------------------+
| CHECKLISTE (55%)                     | BELEG-VIEWER (45%, synchronisiert)   |
|                                      | [ Foto ] [ Transkript ] [ Alle (12)] |
| +----------------------------------+ | +----------------------------------+ |
| | ! RISIKO · Zählerschrank         | | |  (dunkler Träger #161d22)        | |
| | Schraubsicherungen erkannt       | | |      +--------------------+      | |
| | [📷 Foto 01]  [Fachprüfung ✓]    | | |      |  [  Ferraris   ]   |      | |
| +----------------------------------+ | |      |  [ 27519,4 kWh ]   |      | |
|                                      | |      |  +--------------+  |      | |
| +----------------------------------+ | |      |  | Schraubsich. |  | <--  | |
| | ● KONFLIKT · Warmwasser          | | |      |  +--------------+  | BBox | |
| | Foto: Speicher vs. Text: Durchl. | | |      +--------------------+      | |
| | [📷 Foto 07] [🎙️ 04:12] [Klären] | | | Foto 01 · Keller · 9:16 · [Zoom] | |
| +----------------------------------+ | +----------------------------------+ |
|                                      | | TRANSKRIPT-ZITAT (04:12)         | |
| +----------------------------------+ | | Kunde: „...wir haben da nur so   | |
| | ● SICHER · Zählerstand           | | | ==einen kleinen Durchlauferhitzer| |
| | 27 519,4 kWh                     | | | unter der Spüle==, nichts Großes"| |
| | [📷 Foto 04]       [✓] [✎]       | | | [ ▶ Abspielen 04:10 ]            | |
| +----------------------------------+ | +----------------------------------+ |
+--------------------------------------+--------------------------------------+
```

- **Synchronisierte Koppelung:** Klick links auf eine Zeile oder einen Beleg-Chip (`[📷 Foto 01]`, `[🎙️ 04:12]`) wechselt rechts verzögerungsfrei auf das Foto (mit Bounding Box) bzw. scrollt im Transkript direkt zur gelb markierten Stelle.
- **Kein Seitenwechsel:** Der Planer arbeitet die Exception-Queue von oben nach unten durch (`J`/`K` oder Klick), ohne je die Ansicht zu verlassen.

---

### (c) Konflikt-Karte (Modal oder aufgeklappte Inline-Karte in der Prüfansicht)

```text
+-------------------------------------------------------------------+
| ● KONFLIKT · Warmwasserbereitung                    [ Schließen ] |
| Foto und Kundenaussage widersprechen sich. Beide Quellen bleiben. |
+-------------------------------+-----------------------------------+
| QUELLE A · FOTO (Empfohlen)   | QUELLE B · GESPRÄCH (04:12)       |
| +---------------------------+ |                                   |
| |  [ Foto 07: 300L Speicher | | „Wir haben nur so einen kleinen   |
| |    mit roter BoundingBox] | |  Durchlauferhitzer unter der      |
| +---------------------------+ |  Spüle, keinen Speicher.“         |
| Erkannt: Warmwasserspeicher   | Extrahiert: Durchlauferhitzer     |
|                               |                                   |
| [ ✓ Foto übernehmen (Speicher)] [ Aussage übernehmen ]            |
+-------------------------------+-----------------------------------+
| Optional: Rückfrage / Begründung für Protokoll                    |
| [ z. B. Speicher im Keller sichtbar, ggf. alt/stillgelegt?      ] |
+-------------------------------------------------------------------+
```

- **Visuelle Hierarchie:** Beide Belege stehen **gleichberechtigt nebeneinander**, aber die Foto-Option hat den primären Button (Werkstattblau), weil Bestandsfotos in der Praxis zuverlässiger sind als Kundenschätzungen.
- **Audit-Spur:** Nach Klick auf „Foto übernehmen“ springt der Status auf `Bestätigt (Mensch)`, die originale Quelle B bleibt eingeklappt erhalten und überlebt eine erneute KI-Analyse.

---

### (d) Eval-Tab (Qualitäts- & Grenzen-Nachweis für die Jury)

```text
+-----------------------------------------------------------------------------+
| Eval · Echte Messläufe (3 Testfälle, Stand: 28.11.2026)   [ Lauf starten ]  |
+-----------------------------------------------------------------------------+
|  Feld-Genauigkeit     |  Konflikt-Erkennung  |  Fehlende Belege (kein Raten)|
|  19 / 22 Felder       |  2 / 2 erkannt       |  4 / 4 korrekt „Fehlt“       |
+-----------------------------------------------------------------------------+
| TESTFALL               | STATUS   | FELDER | KONFLIKTE | BEKANNTE GRENZE    |
|------------------------|----------|--------|-----------|--------------------|
| 01 · Konsistent (Soll) | Bestanden| 22/22  | 0         | —                  |
| 02 · Warmwasser-Konfl. | Bestanden| 21/22  | 1/1       | Unscharfes Schild  |
| 03 · Fehlender HAK     | Bestanden| 18/20  | 0         | Kein Halluzinieren |
+-----------------------------------------------------------------------------+
| ℹ Transparenz-Hinweis: Alle Werte stammen aus echten Pipeline-Läufen auf    |
|   eigenen Testfällen. Keine geschätzten Prozentwerte.                       |
+-----------------------------------------------------------------------------+
```

- **Kein Fake-KPI-Feuerwerk:** Statt „98,7 % AI Accuracy“ zeigen wir **echte Brüche** (`19 / 22 Felder`, `2 / 2 Konflikte`) und explizit eine Spalte **„Bekannte Grenze“** — exakt wie `DEMO.md` es verlangt.

---

### Der „Checkliste füllt sich live“-Moment (Animation & Timing)

Wenn in der Demo die unsortierten Fotos + das Transkript eingespielt werden, darf es **weder** ein 8-Sekunden-Spinner sein **noch** ein plötzliches „Plopp, alles da“. So wirkt es lebendig und glaubwürdig:

1. **Phase 1 — Eingang & Zuordnung (`0 – 600 ms`):** Die Checklisten-Zeilen stehen bereits als ruhige Skelett-Zeilen mit Feldtiteln (kein generisches graues Flackern, sondern echte Feldnamen mit Status `Prüfe…`).
2. **Phase 2 — Gestaffeltes Einrasten (`Stagger: 90–140 ms` pro Feld):** Sobald die echte Pipeline Ergebnisse liefert (oder pro abgeschlossenem Block: Dach → Keller → Elektro → Warmwasser), gleitet der Wert mit `opacity: 0 → 1` und `translateY(4px → 0)` (`220ms`, `--ease-out`) ein. Der Status-Chip wechselt weich auf `Sicher`, `Fehlt` oder `Konflikt`.
3. **Phase 3 — Risiko- & Konflikt-Pinning (`+250 ms` Pause):** Ein erkanntes Risiko (z. B. _Alter Zählerschrank_) oder ein Konflikt bekommt einmalig einen subtilen `1px`-Rahmen-Impuls (`rgba(220, 38, 38, 0.35)` → ruhig) und pinnt sich oben in der Exception-Queue an. **Kein Hüpfen, kein Konfetti, kein Glow.**
4. **Fortschrittszähler:** Zählt synchron mit (`tabular-nums`), damit Zahlen beim Hochzählen nicht horizontal wackeln.

---

## 4. 10 Detail-Regeln gegen den „Hackathon-Look“

1. **Status-Chips immer mit Punkt + Text, nie nur Farbe:** Jeder Chip hat ein `6px`-Status-Dot + klares deutsches Wort (`Sicher`, `Prüfen`, `Fehlt`, `Konflikt`, `Risiko`), `border: 1px solid var(--status-*-border)` und `height: 22px`. Keine knalligen Vollflächen-Pills.
2. **Fotos im Viewer nie beschneiden (`object-fit: contain`):** Unsere Challenge-Fotos sind gemischt `9:16` (Hochformat-Zählerschrank) und `16:9` (Keller/Haus). Im Haupt-Viewer sitzen sie auf `--bg-media` (`#161d22`) mit `object-fit: contain`, damit Sicherungen und Typenschilder nie abgeschnitten werden und Bounding-Boxes exakt sitzen. Nur kleine Thumbnails nutzen `object-fit: cover` mit `aspect-ratio: 4 / 3`.
3. **Tabellarische Ziffern (`font-variant-numeric: tabular-nums`):** Überall für Zählerstände (`27 519,4 kWh`), Zeitstempel (`04:12`), Zähler (`18 / 22`) und Eval-Spalten. Nichts wirkt unprofessioneller als wackelnde Zahlen.
4. **Deutsche Zahlen- und Einheiten-Formatierung:** Komma als Dezimaltrenner, geschütztes Leerzeichen vor Einheiten (`27.519,4 kWh`, `12,5 kWp`, `300 l`). Zeitstempel immer `MM:SS` in `--font-mono`.
5. **Haarlinien statt Schatten-Salat:** Karten trennen sich über `1px solid var(--border-subtle)` und ruhige Flächenstufen (`--bg-canvas` vs. `--bg-surface`), nicht über dicke `box-shadow`s.
6. **Echte Leerzustände mit nächster Aktion:** Ein fehlender Beleg zeigt nie einfach `-` oder `null`, sondern eine ruhige, gestrichelte Fläche (`1px dashed var(--border-strong)`) mit kurzem Grund (_„Pflichtfoto für Netzbetreiber“_) und genau einem Button (_„Foto nachlegen“_ oder _„Anfragen“_).
7. **Ruhige Ladezustände ohne hüpfende Layouts:** Feste Höhen/Spaltenbreiten im Split-View (`55% / 45%`), sodass beim Laden von Fotos oder Transkript nichts springt. Beim Analysieren läuft ein schmaler `2px`-Fortschrittsbalken in `--accent-primary` am oberen Kartenrand statt eines riesigen Spinners.
8. **Maximal ein primärer Button pro Sichtbereich:** Werkstattblau (`--accent-primary`) ist exklusiv für die Hauptaktion reserviert (z. B. _„Alle 18 sicheren bestätigen“_ oder _„Foto übernehmen“_). Alle anderen Aktionen sind sekundäre Ghost-/Outline-Buttons.
9. **Kein abgeschnittener Text ohne Fallback:** Lange Dateinamen (`Gemini_Generated_Image_1l7ird…`) werden nie roh angezeigt! Immer menschenlesbare Slot-Namen (_„Foto 01 · Zählerschrank“_) zeigen, Original-Dateiname nur im Tooltip oder Export.
10. **Beamer-Test vor dem Pitch:** Mindest-Schriftgröße `13px` für alles, was die Jury lesen soll (nur Metadaten `12px`), Kontrast mind. `4.5:1` (Werkstattblau `#254d60` auf `#ffffff` liegt bei `8.9:1` — auch bei hellem Saallicht glasklar lesbar).
