# Recherche, USP und Produktumfang

Stand: Sa. 28.11.2026, ca. 16:00 CET. Grundlage: 20 Recherche-Berichte (Wettbewerb DACH und weltweit, Site-Survey-Apps, Wärmepumpe, Zählerschrank-, Dach- und WP-Regeln, Voice, UX, Business Case, frühere Gewinner) und drei unabhängige Vergleiche. Hier steht nur, was alle drei Vergleiche übereinstimmend empfehlen. Die Berichte selbst liegen außerhalb des Repos.

> **Seitdem geändert (Stand 29.11.):** Das Gespräch wird inzwischen doch laufend aufgenommen und ausgewertet, aber nur nach Einwilligung des Kunden oder als eigene Notiz des Beraters. Es sind 9 Testfälle statt 5 bis 8. Die Demo-Tabelle unten beschreibt die Oberfläche vom Samstag. Was heute gilt, steht in [`README.md`](README.md).

## Marktlücke

Kein Anbieter macht heute aus **unsortierten Fotos und dem Kundengespräch** eine **beliebige Checkliste** mit **Beleg pro Feld**, erkennt **Widersprüche zwischen Foto und Aussage** und beziffert **Risiken in Euro**. Das gilt auch für Reonic selbst und für autarc.

| Anbieter                          | Kann bei der Begehung                                                                   | Kann nicht                                                           |
| --------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Reonic                            | Offline-App, LiDAR, Fotodoku, Checklisten, Sprachmemo-Transkription, WhatsApp-Assistent | Checkliste automatisch aus Foto + Gespräch füllen, Belege, Konflikte |
| autarc (39–349 €/Monat)           | KI-Zählerschrank-Analyse per Foto (Beta), LiDAR                                         | kein Abgleich mit dem Gespräch, keine ganze Checkliste               |
| Aurora, OpenSolar, Pylon          | 3D-Dach, Auto-Design aus Satellit                                                       | Begehung vor Ort nur als Upload                                      |
| CompanyCam, SiteCapture, Scanifly | Pflichtfotos, Fotoqualität, Berichte                                                    | kein Gespräch, keine Konflikte                                       |
| HERO Report, ToolTime Echo, Rilla | Sprache → Bericht/Notiz                                                                 | keine typisierten Felder, kein Beleg                                 |

## USP (ein Satz)

**APHAN füllt aus unsortierten Hausbesuch-Fotos und dem Gespräch jede Reonic-Checkliste aus, mit geprüftem Beleg pro Feld, erkennt, wo Kunde und Foto sich widersprechen, warnt vor teuren Baustopps (Zählerschrank, Asbest, R290) in Euro und fordert fehlende Fotos mit einem Klick beim Hausbesitzer an, bevor ein zweiter Termin nötig wird.**

## Kern-Features

| #   | Feature                                  | Was es tut                                                                                                                                                                                                                                                                                                    | Wer                          | Partner         |
| --- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- | --------------- |
| F1  | Mehrstufige Pipeline, schema-agnostisch  | Foto-Triage/Qualität → Bild-Fakten mit `box_2d` → Transkript-Aussagen mit wörtlichem Zitat → Abgleich (`filled` / `missing` / `conflict` / `needs_human`) → Code-Prüfung: Zitat muss wörtlich vorkommen, nur erlaubte Optionen, sonst `needs_human` statt Raten. Liest `schema.json`, nichts fest verdrahtet. | Yang                         | Gemini          |
| F2  | Prüfansicht mit Beleg und Konflikt-Karte | Klick auf ein Feld zeigt Foto mit Rahmen oder Transkript-Stelle. Bei Widerspruch stehen beide nebeneinander, Auflösung mit einem Klick. Menschliche Korrekturen bleiben bei neuem Lauf erhalten. Filter „Handlungsbedarf“.                                                                                    | Sascha                       | –               |
| F3  | Risiko-Radar in Euro                     | Feste Regeln für Zählerschrank/HAK, Dach/Asbest, Wärmepumpe (R290, Abstand, Zugang, Warmwasser) mit Kostenspanne und Normquelle, Live-Beleg per Websuche.                                                                                                                                                     | Yang                         | Tavily          |
| F4  | Lücken schließen                         | Vor Ort: lokaler Unschärfe-/Dunkelheitscheck. Vor der Abfahrt: kurze Solo-Sprachnotiz des Beraters (STT, keine heimliche Gesprächsaufnahme, § 201 StGB). Im Büro: „Beim Kunden anfragen“ schickt SMS/WhatsApp, das nachgereichte Foto füllt den Slot live.                                                    | Yang (API) + Sascha (UI)     | Gradium, Vonage |
| F5  | Eigene Testfälle + Eval                  | 5–8 synthetische Begehungen: erst die Soll-Checkliste festlegen, dann Fotos und Transkript dazu erzeugen, mit Fallen (Asbest, Schraubsicherungen, Warmwasser-Widerspruch, fehlender HAK, unscharfes Foto). Messung je Feldtyp, Scorecard im Eval-Tab.                                                         | Yang (Runner) + Sascha (Tab) | ClickHouse      |

Vor dem Öffentlich-Schalten: Aikido-Scan. Damit nutzen wir 6 Partner (Pflicht ≥ 4).

## Bewusst nicht bauen

3D-Dach, Verschattung, LiDAR, Heizlast, Angebots-PDF (hat Reonic) · Mithören des ganzen Gesprächs live (Keller ohne Netz, § 201 StGB, Demo-Risiko) · Formular-Editor · KI-Unterschriften · Werte hinter verplombten Klappen raten.

## 5-Minuten-Demo (Reonic-Brief §9)

| Zeit      | Was passiert                                                                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 0:00–0:35 | Problem mit zwei Zahlen. Ein verwackeltes Foto wird lokal sofort abgefangen.                                                               |
| 0:35–1:45 | Besuch laden + 10 s Sprachnotiz → Pipeline läuft sichtbar, Fotos rasten in Slots, Klick auf „Frankfurter Pfanne“ zeigt Foto mit Rahmen.    |
| 1:45–3:05 | Filter „Handlungsbedarf“: alter Zählerschrank + Asbestverdacht mit €-Spanne und Normquelle. Konflikt Warmwasser: Zitat ↔ Foto Speicher.    |
| 3:05–4:05 | Planer löst den Konflikt mit einem Klick. HAK-Foto fehlt → „Beim Kunden anfragen“ → SMS aufs Bühnen-Handy → Foto zurück → Slot füllt sich. |
| 4:05–5:00 | Eval-Tab: Trefferquote über eigene Testfälle, Schema-Wechsel zeigt Allgemeinheit, ehrliche Grenzen (verplombter HAK bleibt `needs_human`). |

## Pitch-Zahlen (nur belastbare)

| Zahl                                                                                        | Vertrauen                                                                    |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Reonic: > 4.500 Installationsbetriebe in 13 Märkten                                         | hoch                                                                         |
| 65.301 offene Stellen im Elektrohandwerk (ZVEH, Anfang 2026)                                | hoch, Quelle vor dem Pitch öffnen                                            |
| Zählerschrank-Tausch 1.500–3.500 € (konservativ), Montagetrupp-Stillstand 1.200–2.400 €/Tag | mittel–hoch                                                                  |
| Zweitanfahrt ~220 €                                                                         | mittel                                                                       |
| ~17.600 € Nutzen pro Berater/Jahr                                                           | eigene Modellrechnung, als Annahme kennzeichnen, am Reonic-Stand gegenprüfen |

Nicht verwenden: „25 % der Projekte werden umgeplant“, „696 € pro Zweittermin“.
