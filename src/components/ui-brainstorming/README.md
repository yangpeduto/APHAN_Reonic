# Oberfläche der App (`src/components/ui-brainstorming/`)

Der Ordnername ist historisch. Hier liegt die echte App, kein Entwurf. Frühere Varianten (`warm-field`, `werkstatt-studio`, eigene Ports 5174 und 5175) gibt es nicht mehr.

- **Einstieg:** [`src/App.tsx`](../../App.tsx) lädt `AphanFieldStudio.tsx`. Standard ist Schwarz-Weiß dunkel, `?ui=mono-light` schaltet auf hell.
- **Regeln:** [`UI-RULES.md`](UI-RULES.md) ist verbindlich (Gerätebreiten, kein Überlauf, Schwarz-Weiß, Produktentscheidungen).
- **Wo liegt was:** Karte je Funktion in [`docs/README.md`](../../../docs/README.md), Abschnitt 4.
- **Starten:** `npm start`, dann `http://127.0.0.1:5173`. Zuerst in Handy-Breite prüfen.
- **Tests:** `npm test` führt die Tests dieses Ordners nicht aus. Alle Tests: `node --experimental-strip-types --test tests/*.test.ts tests/pipeline/*.test.ts`.
- **Sperrzone:** Die Kamera-Dateien gehören Yang, siehe `UI-RULES.md` Abschnitt 4.6.
- **Aufräumen:** Die Aufteilung in fachliche Unterordner ist geplant und steht in [`docs/README.md`](../../../docs/README.md), Abschnitt 9. Bis zur Abgabe wird hier nichts verschoben oder umbenannt.

Zone: Sascha (`ui/*`).
