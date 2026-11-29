# Zusammenarbeit & Branch-Regeln (`APHAN_Reonic`)

Damit **Yang (`@yangpeduto`)**, **Sascha (`@saschaalexanderwirth`)** und mehrere KI-Agenten (T3 Code, Antigravity, Claude Code, Codex) parallel arbeiten können, **ohne sich bei Dateien oder Branches in die Quere zu kommen**, gilt diese feste Struktur.

---

## 1. Standardbranch & Branch-Namensschema

Der gemeinsame Hauptbranch heißt **`team`** (immer grün, immer vorführbar).  
Niemand entwickelt direkt auf `team` — jede Aufgabe bekommt einen kurzen, sprechenden Branch mit festem Präfix:

| Präfix                                    | Wer                            | Wofür                                                                                             | Exklusive Dateien / Ordner                                                                                         |
| ----------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| **`pipeline/<thema>`**                    | **Yang**                       | Reonic-Schema, Server-KI (Gemini), Partner-APIs (Gradium, Tavily, Vonage, ClickHouse), Eval-Tests | `src/pipeline/`, `server/`, `tests/pipeline/`, `data/test-cases/`                                                  |
| **`ui/<thema>`**                          | **Sascha**                     | Aufnahme-/Prüfansicht, lokaler Blur-/Dunkelheits-Check, Offline-Speicher, Komponenten             | `src/App.tsx`, `src/components/`, `src/styles.css`, `src/storage.ts`                                               |
| **`pitch/<thema>`**                       | **Sascha**                     | Demo-Leitfaden, 2-Min-Abgabevideo, 5-Min-Pitch-Deck                                               | `docs/pitch/`                                                                                                      |
| **`shared/<thema>`** / **`orga/<thema>`** | **Gemeinsam (nur nach Ping!)** | Gemeinsamer Datenvertrag, Build-Setup, README, Aikido & Abgabe                                    | `src/domain.ts`, `docs/CONTRACT.md`, `package.json`, `README.md`, `docs/README.md`, `docs/SUBMISSION-CHECKLIST.md` |

**Ausnahme Kamera:** Einige Dateien im UI-Ordner gehören zu Yangs Kamera-Arbeit und werden von UI-Sitzungen nicht geändert. Die Liste steht in [`docs/README.md`](docs/README.md), Abschnitt 2.

**Einstieg:** Was wir bauen, alle Regeln und wo was liegt: [`docs/README.md`](docs/README.md).

---

## 2. Git-Ablauf in 4 Befehlen

```sh
# 1. Immer von aktuellem team starten
git switch team
git pull --ff-only origin team

# 2. Eigenen Branch nach Präfix anlegen
git switch -c ui/offline-blur-check     # Sascha
# bzw.
git switch -c pipeline/gemini-analyze   # Yang

# 3. Vor dem Push prüfen & formatieren
npm run format
npm run check

# 4. Pushen & kurzen PR gegen team stellen
git push -u origin HEAD
```

### Goldene Regeln gegen Überschneidungen

1. **`src/domain.ts` & `docs/CONTRACT.md` sind unsere gemeinsame Brücke:** Änderungen daran immer kurz absprechen und sofort in einem winzigen `shared/*`-PR nach `team` mergen, bevor beide Seiten weiterbauen.
2. **Mehrere KI-Threads in T3 Code:** Niemals zwei Agenten gleichzeitig im selben Ordner an verschiedenen Branches arbeiten lassen! Bei Parallel-Threads in T3 immer Modus **Worktree** wählen (oder `git worktree add ../reonic-<thema> -b pipeline/<thema>`).
3. **Ein Integrator für die Oberfläche:** Agenten arbeiten auf `t3/<thema>` in eigenen Worktrees, starten vom Integrations-Branch (zurzeit `ui/recording-in-background`) und holen ihn vor dem Commit noch einmal herein. Im Integrations-Worktree arbeitet immer nur einer. Ablauf in [`docs/README.md`](docs/README.md), Abschnitt 7.
4. **Kurze PRs statt Monster-Branches:** Lieber alle 60–90 Minuten einen kleinen, grünen PR nach `team` mergen und den Feature-Branch löschen.

---

## 3. Sicherheits- & Hackathon-Regeln (Technisch per CI geprüft)

- **Repo-Sichtbarkeit:** Aktuell **privat** zum ungestörten Aufbauen; am **Sonntag, 29.11. vor 13:00 CET** wird es für den Aikido-Scan und die Abgabe auf **`public`** geschaltet.
- **Keine Secrets committen:** `.env` und `.env.local` bleiben lokal. **Niemals** `VITE_*` für API-Keys nutzen (alles mit `VITE_` landet öffentlich im Frontend-Bundle!).
- **Reonic-Originaldaten bleiben lokal (`CONTEXT.md` §12):** Das heruntergeladene Reonic-Paket gehört nach `data/reonic-challenge/` (ist in `.gitignore` und bricht die CI ab, falls versehentlich getrackt).
- **Ehrlichkeit in Code & Demo:** Fehlende Fotos bleiben `missing` (0 % Raten), verdeckte Sicherungen `needs_human`, menschliche Korrekturen (`humanEdited: true`) werden nie still überschrieben.
