# Aufgaben- & Branch-Übersicht — APHAN Reonic

Stand: **So. 29.11.2026, 01:45 CET** (Aufgabenblöcke und Zeitplan vom Sa. 19:30) · Team: **Yang (`@yangpeduto`)** & **Sascha (`@saschaalexanderwirth`)**  
Repo: `https://github.com/yangpeduto/APHAN_Reonic` (**aktuell privat, Public-Switch vor Abgabe So 13:00** · Standardbranch: **`team`**)

> **Einstieg:** Was wir bauen, Regeln und wo was liegt: [`README.md`](README.md). Diese Datei regelt nur Aufgaben, Branches und Zeitplan.
>
> **Design:** Verbindlich ist [`UI-RULES.md`](../src/components/ui-brainstorming/UI-RULES.md). Die Recherchen zu Bibliotheken und der erste Design-Entwurf liegen im [`archiv/`](archiv/README.md).
>
> **Produktumfang und USP (Recherche, Sa 16:00):** siehe [`docs/RECHERCHE-USP.md`](RECHERCHE-USP.md). Zuordnung der Kern-Features zu den Paketen:
> F1 Pipeline mit Beleg-Prüfung → **P1 + P2** (Yang) · F2 Prüfansicht + Konflikt-Karte → **U2** (Sascha) · F3 Risiko-Radar in Euro → **P2 + P3 Tavily** (Yang) · F4 Lücken schließen → **P3 Gradium/Vonage** (Yang) + **U1 + Knöpfe Sprachnotiz/„Beim Kunden anfragen“** (Sascha) · F5 Testfälle + Eval → **P4 + ClickHouse** (Yang) + **Eval-Tab** (Sascha). Nicht bauen: 3D, Angebots-PDF, Formular-Editor. Das Gespräch wird seit Sa. abends mit Einwilligung aufgenommen (früher stand hier „kein Live-Mithören“).

---

## 1. Grobe Aufgabenstruktur (Wer übernimmt was?)

| Block                                           | Zuständig             | Branch-Präfix         | Konkrete Arbeitspakete                                                                                                                                                                                                                                                                                                                                                                                | Dateien / Ordner                                                                 |
| ----------------------------------------------- | --------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Block 1 · Daten, KI-Pipeline & Partner**      | **Yang**              | `pipeline/*`          | **P1** Reonic-Datenpaket lokal sichten & Adapter für `schema.json` bauen<br>**P2** Mehrstufige Server-Pipeline (Foto-Sortierung → Foto-Fakten + Transkript-Fakten getrennt → Cross-Check & Flags)<br>**P3** Mind. 4+ Partner anbinden (**Gemini**, **Gradium**, **Tavily**, **Vonage**, **ClickHouse**)<br>**P4** 3–4 eigene End-to-End-Testfälle mit Soll-Antworten & Messwerten (`tests/pipeline/`) | `src/pipeline/`, `server/`, `tests/pipeline/`, `data/test-cases/`                |
| **Block 2 · Offline-Erfassung & Copilot-UI**    | **Sascha**            | `ui/*`                | **U1** Lokaler Foto-Qualitätscheck im Browser (Dunkelheit/Unschärfe im Keller sofort melden, 0 KB Netz)<br>**U2** Prüfansicht an echte Analyse-Antworten anbinden (Originalfoto + Transkript-Zitat je Feld, 1-Klick-Korrektur, fehlendes Foto nachreichen)<br>**U3** _(Optional Prio 2 nach stabilem Kern)_ Visueller Haus-Zonen-Überblick (Dach, Keller, Wohnraum, Außen)                            | `src/App.tsx`, `src/components/`, `src/styles.css`, `src/storage.ts`             |
| **Block 3 · Story, Pocket-Clip, Video & Pitch** | **Sascha** _(+ Yang)_ | `pitch/*`             | **S1** 45s Vor-Ort-Aufnahme (Osmo Pocket / Handy) + Reonic-Mentor-Feedback einholen<br>**S2** **2-Minuten-Abgabevideo** (Walkthrough aller 4 Reonic-Akte) + **kurzes Pitch-Deck** (Problem, Pipeline, eigene Testfälle, Nutzen)                                                                                                                                                                       | `docs/pitch/`                                                                    |
| **Block 4 · Datenvertrag, Security & Abgabe**   | **Gemeinsam**         | `shared/*` / `orga/*` | **O1** Gemeinsamen Datenvertrag (`src/domain.ts`, `docs/CONTRACT.md`) stabil halten<br>**O2** So 11:00 Code-Freeze → Repo auf **`public`** schalten → **Aikido-Scan** (0 Findings + Screenshot ins `README.md`) → **So 13:00 Einreichung** durch Team-Captain                                                                                                                                         | `src/domain.ts`, `docs/CONTRACT.md`, `README.md`, `docs/SUBMISSION-CHECKLIST.md` |

---

## 2. Aktive Branches im Blick behalten

> Trag hier kurz deinen Branch ein, sobald du startest (oder prüfe `git branch -r` / offene PRs auf GitHub), damit wir jederzeit sehen, woran der andere gerade baut:

| Branch                       | Wer / Tool | Paket                                                                 | Berührte Pfade                                           | Status            |
| ---------------------------- | ---------- | --------------------------------------------------------------------- | -------------------------------------------------------- | ----------------- |
| `team`                       | Beide      | Geschützter Hauptstand (bis PR #33 gemergt, CI grün)                  | Gesamtes Repo                                            | 🟢 Stabil         |
| `pipeline/aikido-hardening`  | Yang       | Aikido-Findings in Server, Pipeline und CI                            | `src/pipeline/`, `server/`, `.github/`                   | ✅ PR #30 gemergt |
| `ui/recording-in-background` | Sascha     | Integrations-Branch der Oberfläche (Live-Stand im Browser)            | `src/components/`, `tests/`, `server/live-voice-sync.ts` | 🔄 Laufend        |
| `t3/*`                       | Agenten    | Einzelaufgaben, je eigenes Worktree, gehen in den Integrations-Branch | `src/components/`, `docs/`                               | 🔄 Laufend        |
| `pitch/*`                    | Sascha     | S1 + S2 (2-Min.-Abgabevideo & Pitch-Deck)                             | `docs/pitch/`                                            | ⏳ Bis So 13:00   |

---

## 3. Zeitplan bis Sonntag 14:00 CET

| Zeitfenster                  | Yang (`pipeline/*`)                                                                                                           | Sascha (`ui/*` & `pitch/*`)                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **Sa 15:00–15:30**           | Reonic-ZIP lokal nach `data/reonic-challenge/` legen, Partner-Vouchers im Dashboard prüfen                                    | GitHub-Invite annehmen, Repo klonen (`npm ci && npm run dev`), 3 Fragen am Reonic-Stand klären      |
| **Sa 15:30–18:30**           | Server-Route + mehrstufige Gemini-Auswertung (Sortierung, Fakten, Konflikte, Asbest/Zählerschrank)                            | Lokaler Dunkelheits-/Schärfe-Check bei Datei-Import + saubere Konflikt-/Beleg-Darstellung in der UI |
| **Sa 18:30–19:30**           | Drinks & Pizza — ersten echten Durchlauf gemeinsam zusammenstecken (`shared/*` falls nötig) + kurzen Osmo-Pocket-Clip drehen  | ← gemeinsam                                                                                         |
| **Sa 19:30–23:00**           | Zusatzpartner einbinden (**Gradium**, **Tavily**, **Vonage**, **ClickHouse**) + 3–4 eigene Ground-Truth-Testfälle durchmessen | Frontend mit Live-Analyse verheiraten, Fehler-/Offline-Zustände polieren, Demo-Klickpfad festlegen  |
| **So 08:30–11:00**           | Edge-Cases härten (`needs_human` bei geschlossener Klappe), Plan-B-Fallback sichern                                           | Pitch-Deck bauen, mobile/Desktop-Ansicht final prüfen                                               |
| **So 11:00**                 | **CODE-FREEZE**                                                                                                               | **CODE-FREEZE**                                                                                     |
| **So 11:00–13:00**           | Secrets-Check, Repo auf **`public`** schalten, **Aikido-Scan** (0 Findings + Screenshot ins `README.md`)                      | **2-Min-Abgabevideo** aufnehmen, schneiden, hochladen & im Inkognito-Tab prüfen                     |
| **So 13:00** _(Frist 14:00)_ | **Abgabe durch Team-Captain** (gleiche Luma-Mail, Track **Reonic** + alle genutzten Side Challenges ankreuzen!)               | **15:30 Final-Pitches · 16:30 Preisverleihung**                                                     |
