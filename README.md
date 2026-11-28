# APHAN Reonic

**Einmal vor Ort. Alles nachvollziehbar.**

Gemeinsamer Hackathon-Arbeitsbereich von **Yang und Sascha** für den Reonic-Track beim Big Berlin Hack 2026. Fotos und Gespräch sollen eine Checkliste mit nachvollziehbaren Quellen ergeben. Fehlende Angaben und Widersprüche werden sichtbar und lassen sich korrigieren.

## Starten

Node.js **24.15 oder neuer innerhalb der 24er-Version** empfohlen.

```sh
npm ci
npm run dev
```

Öffne die ausgegebene lokale Adresse. Für die gebaute Version mit Offline-App-Hülle:

```sh
npm run check
npm run preview
```

Die gebaute App einmal online öffnen, Installation des Service Workers abwarten, danach ohne Internet neu laden. Offline funktioniert auf localhost oder HTTPS. Der Entwicklungsserver bietet keine Offline-App-Hülle.

## Was heute funktioniert

- Klickbare Produktvision mit klar gekennzeichnetem, erfundenem Demofall.
- Eigene Bilder, Audio und kurze Videos importieren (höchstens 30 MB pro Datei), lokal in IndexedDB speichern, wieder öffnen und entfernen.
- Besuchsnotiz lokal speichern; kein Upload und kein API-Key nötig.
- Demo-Belege anzeigen, fehlenden Beispielbeleg ergänzen und eine Antwort mit Begründung manuell korrigieren. Quellen bleiben erhalten.
- Checkliste als JSON exportieren. **Mediendateien sind nicht Bestandteil des Exports.**
- Rollenplan in der App unter „Unser Bauplan“.

## Was noch nicht funktioniert

**Keine echte KI-Auswertung**, keine Transkription und kein Bildqualitätscheck. Importierte Dateien werden nicht analysiert. Ergebnisse unter „Prüfen“ gehören ausschließlich zum festen Demofall. Kein Reonic-API-Anschluss, kein Multiuser-Backend, kein Geräte-Livestream, keine vollständige lokale KI.

Die Offline-Simulation in der Oberfläche ändert nur die Anzeige. Echte Offline-Fähigkeit muss separat mit deaktiviertem Netzwerk geprüft werden. Browserdaten können gelöscht werden; dies ist keine verschlüsselte Produktionsablage und kein dauerhafter Backup-Dienst.

## Gemeinsam arbeiten

GitHub-Standardbranch: **`team`**. Änderungen auf kurzen Feature-Branches, dann Pull Request nach `team`. Keine Schlüssel oder echten Kundendaten ins Repo.

```sh
git clone https://github.com/yangpeduto/APHAN_Reonic.git
cd APHAN_Reonic
git switch -c feat/meine-aufgabe
npm ci
```

- [Zusammenarbeit & Branch-Regeln](CONTRIBUTING.md)
- [Aufgaben- & Branch-Übersicht (Wer macht was?)](docs/BRANCHES-UND-AUFGABEN.md)
- [Arbeitsplan und Zuständigkeiten](docs/PLAN.md)
- [Datenvertrag für Frontend und Pipeline](docs/CONTRACT.md)
- [Abgabe- & Regel-Checkliste (BBH + Reonic)](docs/SUBMISSION-CHECKLIST.md)
- [Produktvision](docs/vision.html) — lokal im Browser öffnen; auf GitHub wird der Quelltext gezeigt.
- [Demo und Testfälle](docs/DEMO.md)
- [Gestaltung](docs/DESIGN.md)

## Technische Basis

React, TypeScript und Vite. `src/App.tsx` bildet die Oberfläche ab, `src/domain.ts` die Antworten und Korrekturen, `src/storage.ts` die lokale Speicherung. `src/pipeline/` ist die Schnittstelle für Yangs nächste Arbeit. API-Schlüssel gehören später ausschließlich auf den Server; niemals in `VITE_*`-Variablen.

```sh
npm test        # Belege, Korrekturen und Export
npm run build  # Typprüfung, Produktionsbuild und Offline-App-Hülle
```

Optionaler lokaler Browsertest mit Python, installiertem Chrome und `pip install playwright`: nach dem Build `python scripts/browser-smoke.py`. Prüft echte Offline-Neuladung, lokale Medien/Notiz, Korrektur, Export und schmale Ansichten. CI führt zunächst die Domain-Tests und den Build aus.

## Herkunft und Grenzen

Dieses Reonic-Grundgerüst wurde am Hackathon-Tag neu erstellt. Es enthält keinen Produktcode oder Git-Verlauf aus dem vorherigen Aphan-Projekt. Vorhandene Recherchen und Konzepte wurden bei der Planung verwendet. Der Demo-Datenvertrag ist **unser eigener**, nicht Reonics `schema.json`. Die technischen Zeichnungen sind eigene schematische Illustrationen, keine echten Beweisfotos. Original-Reonic-Daten fehlen noch und werden nicht öffentlich ins Repo kopiert.

[Offizieller Reonic-Brief](https://gzvqcrohgpzewcnfecrk.supabase.co/storage/v1/object/public/techeurope-assets/track-media/ad07e4f51869.md)

Der Track verlangt belegtes Ausfüllen, fehlende/widersprüchliche Informationen, Korrekturen und eigene Tests. Offline-Erfassung ist unsere Ergänzung. Der erste Umfang analysiert bei Verbindung über Gemini; vollständig lokale KI ist kein zugesagtes Feature. Reonic ist der Challenge-Partner, keine behauptete Produktpartnerschaft.
