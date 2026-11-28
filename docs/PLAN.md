# Ein Ablauf für Yang und Sascha

Stand: 28.11.2026. Arbeitsvorschlag; Zuständigkeiten beim ersten gemeinsamen Durchlauf bestätigen.

## Unsere Vision

Der Handwerker geht durch das Haus, nimmt auf und spricht. Die Aufnahmen gehen auch im Keller ohne Empfang nicht verloren. Bei Verbindung erstellt der Copilot eine Checkliste mit Quellen. Vor der Übergabe werden Lücken und Widersprüche geklärt.

**Erster Meilenstein:** Ein vollständiger Besuch aus Fotos und Transkript → drei bis fünf belegte Antworten → eine fehlende Information → eine Korrektur.

**USP und Kern-Features aus der Recherche:** [`RECHERCHE-USP.md`](RECHERCHE-USP.md). Aktuelle Pakete, Branches und Zeitplan: [`BRANCHES-UND-AUFGABEN.md`](BRANCHES-UND-AUFGABEN.md).

## Aufteilung ohne Dateikonflikte

| Person | Aufgabe                                                                                         | Dateien                                                                              |
| ------ | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Yang   | Originalschema einlesen, serverseitige Gemini-Auswertung, Quellen zuordnen, Konflikte und Tests | `src/pipeline/`, neue Server-Dateien, `tests/pipeline/`                              |
| Sascha | Aufnahme-/Prüfansicht, Offline-Daten, verständliche Fehler, Demo/Pitch                          | `src/App.tsx`, `src/components/`, `src/styles.css`, `src/storage.ts`, `docs/DEMO.md` |
| Beide  | Datenvertrag und Integration                                                                    | `src/domain.ts`, `docs/CONTRACT.md`, Paket-/Builddateien nur nach kurzer Absprache   |

Eigene Branches, Pull Requests nach `team`. Keine parallelen Änderungen im selben Arbeitsverzeichnis. API-Vertrag zuerst absprechen; zum ersten vollständigen Durchlauf wieder zusammenkommen.

## Reihenfolge

1. **Daten sichern:** Reonic-ZIP holen, Originalschema und eine Beispielcheckliste prüfen. Ein zusammenhängender Testfall mit vorher festgelegten Sollantworten. Die gelieferten Fotos/Transkripte bilden nicht automatisch denselben Besuch.
2. **Echte Auswertung:** Foto-Beobachtungen und Transkript-Fakten getrennt extrahieren, erlaubte Feldwerte validieren, jede Antwort auf echte Quell-IDs zurückführen. Kein geratenes Ausfüllen fehlender Angaben.
3. **Frontend verbinden:** Den festen Demofall durch das Analyseergebnis ersetzen. Eigene Aufnahmen und Demo müssen getrennt bleiben. Fehler und ausstehende Auswertung sichtbar machen.
4. **Offline härten:** Aufnahme, Neustart, Import und Wiederaufnahme testen; lokale Dunkelheits-/Schärfeprüfung ergänzen. Eine technische Bildqualität ist keine semantische Vollständigkeitsprüfung.
5. **Vorführen:** Ein fehlender Beleg und ein nachvollziehbarer Konflikt werden ergänzt/geklärt. Gemessene Tests und Grenzen zeigen.

## Umfang halten

- Pocket zunächst per Dateiimport. Keine Meta-Brille vorhanden.
- Kein Geräte-SDK, kein 3D, kein universeller Formularbauer vor dem funktionierenden Kern.
- Keine automatisch bestätigten technischen Freigaben, Maße oder Signaturen.
- Unbekannt bleibt unbekannt. Foto und Kundenaussage können beide unvollständig sein.
- Zusatzpartner erst sinnvoll einbinden; globale Abgaberegeln separat prüfen. Dieses Grundgerüst erfüllt noch keine Partner-Mindestzahl.

## Zeitanker

Sonntag: Code-Freeze als Ziel 11:00, interne Abgabe 13:00, offizielle Deadline laut Brief 14:00. Eine zuverlässige kleine Demo hat Vorrang vor Erweiterungen.
