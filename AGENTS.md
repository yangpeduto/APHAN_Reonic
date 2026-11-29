# APHAN Reonic

Lies zuerst [`docs/README.md`](docs/README.md). Dort steht, was wir bauen, welche Regeln gelten und wo was liegt. Diese Datei ist nur die Kurzfassung für Agenten.

- Deutsch in Produkttexten und Teamdokumenten. Code-Bezeichner auf Englisch. Keine Gedankenstriche in UI-Texten.
- Vor Änderungen lesen: [`docs/README.md`](docs/README.md), [`docs/CONTRACT.md`](docs/CONTRACT.md), [`CONTRIBUTING.md`](CONTRIBUTING.md) und den aktuellen Git-Status. Für die Oberfläche zusätzlich [`UI-RULES.md`](src/components/ui-brainstorming/UI-RULES.md).
- Mehrere Menschen und Agenten arbeiten parallel. Eigener Branch, eigenes Worktree. Keine fremden Änderungen zurücksetzen. Nur eigene Dateien committen.
- Sperrzonen beachten: Pipeline und Server gehören Yang, Oberfläche gehört Sascha, Kamera-Dateien im UI-Ordner gehören Yang. Liste in [`docs/README.md`](docs/README.md), Abschnitt 2.
- Standardbranch `team`, Änderungen per Pull Request. Kein Deploy und kein Push ohne Auftrag.
- Vor Übergabe `npm run check`. Das führt nur einen Teil der Tests aus. Bei Arbeit an Oberfläche oder Sprachlogik zusätzlich alle Tests, Befehl in [`docs/README.md`](docs/README.md), Abschnitt 6.
- Neue Tests für echte Risiken, nicht zur Abbildung des Codes.
- Keine Schlüssel, keine `.env`, keine Originaldaten von Reonic (`data/reonic-challenge/`), keine Kundendaten (`data/private/`) committen.
- Ehrlich bleiben: Demo als Demo kennzeichnen. Die Auswertung mit Gemini ist echt, gecachte und deterministische Läufe werden als solche benannt. Keine erfundenen Fortschritte oder Messwerte.
- Offline heißt erfassen, nicht auswerten. Originalbelege erhalten. Korrekturen von Menschen schützen. Unterschriften nie automatisch setzen.
- Längere Arbeit: eigene `HANDOFF.md` führen (nicht im Git) und am Ende die Übergabe in den Pull Request schreiben.
