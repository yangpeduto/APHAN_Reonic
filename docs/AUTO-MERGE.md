# Automatischer 30-Minuten-Merge (`APHAN_Reonic`)

Damit Yangs (`pipeline/*`) und Saschas (`ui/*`, `pitch/*`) gepushte Stände im gemeinsamen GitHub-Repository `yangpeduto/APHAN_Reonic` regelmäßig zusammenlaufen, ohne `team` jemals kaputtzumachen, führt [`.github/workflows/auto-merge.yml`](../.github/workflows/auto-merge.yml) alle **30 Minuten** (`*/30 * * * *`) das Skript [`scripts/auto-merge.mjs`](../scripts/auto-merge.mjs) aus.

## Wie das Tool arbeitet

1. **Kandidaten finden:** Sucht alle gepushten Remote-Branches unter `origin/pipeline/*`, `origin/ui/*` und `origin/pitch/*`, die neue Commits gegenüber `team` enthalten (sortiert nach Commit-Zeitpunkt).
2. **Einzeln probemergen & prüfen:** Jeder Branch wird nacheinander auf den aktuellen grünen `team`-Stand gemerged und durchläuft:
   - **Secret- & Reonic-Daten-Guard:** Blockiert versehentlich getrackte `.env`-, `.key`-, `.pem`-Dateien, `data/reonic-challenge/` sowie `VITE_*`-API-Keys.
   - **Lockfile-Heilung:** Falls ausschließlich `package-lock.json` kollidiert (während `package.json` sauber gemerged wurde), wird die Lockdatei automatisch neu aufgelöst.
   - **Qualitätscheck:** Bei geänderten Paketdateien läuft `npm ci`, danach immer `npm run check` (`npm test`, `tsc --noEmit`, `vite build`, Offline-Service-Worker).
3. **Isolierter Rollback bei Problemen:** Hat ein Branch einen echten Dateikonflikt oder bricht `npm run check`, wird **nur dieser Branch** sauber zurückgerollt — andere grüne Branches im selben Lauf werden trotzdem nach `team` übernommen.
4. **Push & Benachrichtigung:**
   - Ist mindestens ein Branch grün gemerged, pusht der Workflow den neuen Stand nach `team`.
   - Falls auf GitHub ein direkter Push-Schutz auf `team` aktiv ist, pusht das Tool automatisch auf `orga/auto-merge-sync` und öffnet/aktualisiert einen Pull Request gegen `team`.
   - Bei Konflikten oder Testfehlern legt der Workflow genau ein gemeinsames Status-Issue (`[Auto-Merge Status] ...`) auf GitHub an (und schließt es automatisch wieder, sobald der nächste Lauf grün ist).

## Was ihr im Alltag beachten müsst

- **Wichtig für die Aktivierung:** GitHub Actions startet zeitgesteuerte Workflows (`schedule`) erst, sobald `.github/workflows/auto-merge.yml` auf dem Standardbranch **`team`** gemerged ist.
- **Regelmäßig pushen:** GitHub sieht nur Commits, die auf `origin` liegen (`git push -u origin HEAD`). Eure Feature-Branches selbst werden vom Bot **nicht** überschrieben, damit ihr lokal jederzeit ohne `non-fast-forward`-Fehler weiterpushen könnt.
- **Gemeinsamen Stand lokal holen:**
  ```sh
  git fetch origin team
  git merge origin/team
  ```
- **Sofort auslösen (ohne 30 Min zu warten):** Auf GitHub unter **Actions → Auto-Merge (30 Min) → Run workflow** jederzeit manuell startbar (auch als `dry_run` ohne Push).
- **Lokal testen (Trockenlauf in sauberem Worktree):**
  ```sh
  node scripts/auto-merge.mjs --dry-run
  ```
