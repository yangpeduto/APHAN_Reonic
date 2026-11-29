# Ein Ablauf für Yang und Sascha

Stand: 28.11.2026. Arbeitsvorschlag; Zuständigkeiten beim ersten gemeinsamen Durchlauf bestätigen.

## Unsere Vision

Der Handwerker geht durch das Haus, nimmt auf und spricht. Die Aufnahmen gehen auch im Keller ohne Empfang nicht verloren. Bei Verbindung erstellt der Copilot eine Checkliste mit Quellen. Vor der Übergabe werden Lücken und Widersprüche geklärt.

**Erster Meilenstein:** Ein vollständiger Besuch aus Fotos und Transkript → drei bis fünf belegte Antworten → eine fehlende Information → eine Korrektur.

**USP und Kern-Features aus der Recherche:** [`RECHERCHE-USP.md`](../RECHERCHE-USP.md). Aktuelle Pakete, Branches und Zeitplan: [`BRANCHES-UND-AUFGABEN.md`](../BRANCHES-UND-AUFGABEN.md).

## Aufteilung ohne Dateikonflikte

| Person | Aufgabe                                                                                         | Dateien                                                                              |
| ------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Yang   | Originalschema einlesen, serverseitige Gemini-Auswertung, Quellen zuordnen, Konflikte und Tests | `src/pipeline/`, neue Server-Dateien, `tests/pipeline/`                              |
| Sascha | Aufnahme-/Prüfansicht, Offline-Daten, verständliche Fehler, Demo/Pitch                          | `src/App.tsx`, `src/components/`, `src/styles.css`, `src/storage.ts`, `docs/DEMO.md` |
| Beide  | Datenvertrag und Integration                                                                    | `src/domain.ts`, `docs/CONTRACT.md`, Paket-/Builddateien nur nach kurzer Absprache   |

Eigene Branches, Pull Requests nach `team`. Keine parallelen Änderungen im selben Arbeitsverzeichnis. API-Vertrag zuerst absprechen; zum ersten vollständigen Durchlauf wieder zusammenkommen.

## Status & Reihenfolge (Stand Sa. 28.11. abends)

1. **[Erledigt] Daten & Adapter:** Reonic-Schema-Adapter (`server/reonic-loader.ts`) + 5 eigene Ground-Truth-Testfälle (`TC-01`–`TC-05`) gebaut; Originaldaten strikt gitignored.
2. **[Erledigt] Echte 5-Stufen-Auswertung & 5 Live-Partner:** Parallele Gemini-Vision- (`box_2d` + Vollbild-Wächter) und Transkript-Extraktion, deterministischer Verifier (wörtliche Zitatprüfung, 0 % Halluzination auf fehlenden Feldern), Euro-Risiko-Radar mit Tavily, Gradium STT/TTS + Video-Ingest, Vonage 2FA-Rückfrage, ClickHouse-Analytics.
3. **[Erledigt] Frontend-Integration (PR #16):** Studio-UI mit Live-Pipeline (`/api/analyze`, Video/Audio, Anton-TTS, `box_2d`, 100-%-Skalierungs-Fixes) auf `team` gemergt; finaler UI-Feinschliff (`ui-brainstorming`-Cleanup, ClickHouse-Analytics-Badge) vor Code-Freeze.
4. **[Erledigt] Offline & Qualität:** IndexedDB-Speicherung, Service-Worker-Shell (`scripts/offline.mjs`) und lokale Schärfe-/Helligkeitsprüfung.
5. **[Offen für So. bis 13:00] Abgabe:** 2-Min.-Loom-Video, Pitch-Deck, Public-Switch, finaler Aikido-Scan (`0/0/0/0`).

## Bewusster Fokus

- Pocket/Handy per Datei-/Video-Upload (`POST /api/video-ingest`); kein externes Geräte-SDK.
- Kein 3D-Modell, kein universeller Formular-Editor, keine automatisch bestätigten Signaturen.
- Unbekannt bleibt unbekannt (`missing` / `needs_human` ohne Raten hinter verplombten Abdeckungen).

## Zeitanker

Sonntag: Code-Freeze als Ziel 11:00, interne Abgabe 13:00, offizielle Deadline laut Brief 14:00. Eine zuverlässige kleine Demo hat Vorrang vor Erweiterungen.
