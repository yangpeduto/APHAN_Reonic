# Deploy (Render, ein Container)

Ein Docker-Image, ein Node-Prozess: Die API (`server/index.ts`) liefert in Produktion auch das gebaute Frontend aus `dist/` aus. Kein Deploy ohne expliziten Auftrag (siehe `AGENTS.md`).

## Auf Render deployen

1. Render-Dashboard → **New → Blueprint** → GitHub-Repo wählen, Branch auswählen. Render liest `render.yaml` (Webservice `aphan-reonic`, Docker, Plan `free`, Region Frankfurt, Health-Check `/healthz`).
2. Beim Anlegen fragt Render alle Variablen mit `sync: false` ab. Mindestens setzen:
   - `APHAN_PUBLIC_ORIGIN` = die öffentliche URL, z. B. `https://aphan-reonic.onrender.com` (schaltet den öffentlichen Modus ein; Server bindet dann `0.0.0.0:$PORT`).
   - `APHAN_ACCESS_CODE` = frei gewählter Zugangscode, **mind. 12 Zeichen** (sonst bleibt der öffentliche Modus aus), nur an Jury/Team weitergeben. Jury-Link: `https://<host>/#access=<code>` – der Code steht im URL-Fragment, geht also an keinen Server-Log und keinen Referer; die App entfernt ihn sofort aus der Adresszeile.
   - Partner-Schlüssel nach Bedarf: `HACKATHON_GEMINI_API_KEY`, `GEMINI_MODEL`, `GRADIUM_API_KEY`, `GRADIUM_VOICE_ID`, `TAVILY_API_KEY`, `VONAGE_API_KEY`, `VONAGE_API_SECRET`, `SMS_REDIRECT_TO` (Pflicht, sobald Vonage gesetzt ist: eigene Testnummer), `CLICKHOUSE_URL`, `CLICKHOUSE_USER`, `CLICKHOUSE_PASSWORD`, `CLICKHOUSE_DATABASE`.
   - Leere Felder sind erlaubt; der jeweilige Partner läuft dann im gekennzeichneten Demo-/Mock-Pfad. `DEMO_FORCE_MOCK=1` erzwingt den reinen Demo-Modus.
3. `PORT`/`API_PORT` stehen fest auf `8787` in `render.yaml` – nicht ändern.
4. Auto-Deploy (`autoDeployTrigger: checksPass`): Jeder Merge auf den Blueprint-Branch `team` geht automatisch live, sobald die GitHub-Checks grün sind. Für einen sofortigen Neustart ohne Commit: **Manual Deploy**. Während einer Bewertung nichts mergen – der Instanzwechsel ist kurz spürbar.

Schlüssel gehören nur in die Render-Umgebung, niemals ins Repo, ins Image oder als `VITE_*`-Variable.

## Lokal als Container testen

```bash
docker build -t aphan-reonic:test .
docker run --rm -p 8790:8787 \
  -e APHAN_PUBLIC_ORIGIN=http://localhost:8790 \
  -e APHAN_ACCESS_CODE=lokaler-test-2026 \
  --env-file .env.local \
  aphan-reonic:test
```

`--env-file` reicht die lokalen Schlüssel zur Laufzeit hinein; die Datei selbst landet nicht im Image. Ohne `APHAN_PUBLIC_ORIGIN` bindet der Server nur `127.0.0.1` im Container und ist vom Host nicht erreichbar – Prüfung dann per `docker exec <name> node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>r.text()).then(console.log)"`.

## Was im Image ist – und was nicht

| Im Image                                               | Nicht im Image                             |
| ------------------------------------------------------ | ------------------------------------------ |
| `server/`, `src/` (Server importiert `src/pipeline/*`) | `.env`, `.env.local`, alle `.env.*`        |
| `dist/` (im Build-Stage gebaut)                        | `data/reonic-challenge/` (private Daten)   |
| `data/test-cases/` (TC-01 … TC-09, ca. 8,6 MB)         | `docs/`, `.git`, `.cache`, `*.mp4`/`*.mov` |
| Produktions-`node_modules`, `ffmpeg` + `ffprobe`       | Dev-Abhängigkeiten (TypeScript, Vite)      |

`.dockerignore` arbeitet als Allowlist. Der Container läuft als User `node`; beschreibbar ist nur `/app/.cache` (Partner-Cache, Launch-Secret). Auf Render Free ist dieser Cache flüchtig und geht bei jedem Neustart verloren.

## Ehrlicher Hinweis

- Die öffentliche URL ist nur mit dem Zugangscode voll nutzbar. Ohne Code fällt die App auf die gekennzeichneten Offline-Snapshots zurück – das ist Demo, keine Live-Auswertung.
- Render Free schläft nach Inaktivität ein; der erste Aufruf danach dauert ca. 30–60 s.
- Live-Partner kosten Kontingent: Zugangscode nicht öffentlich posten.
