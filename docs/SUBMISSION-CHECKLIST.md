# Abgabe- & Regel-Checkliste — Big Berlin Hack 2026 (`APHAN_Reonic`)

Harte Deadline: **Sonntag, 29.11.2026, 14:00 CET** · Internes Ziel: **13:00 CET** · Code-Freeze: **11:00 CET**

---

## 1. Veranstalter- & Reonic-Regeln

- [x] **Projekt neu am Hackathon gebaut:** `APHAN_Reonic` wurde am Sa 28.11. frisch ohne alten Projektcode erstellt; Herkunft und Grenzen stehen transparent im [`README.md`](../README.md).
- [x] **Zunächst privat + Team eingeladen:** Sichtbarkeit während der Entwicklung auf `PRIVATE`; beide Teammitglieder mit Schreibrecht im Repo.
- [x] **Reonic-Datenregel (`CONTEXT.md` §12):** `data/reonic-challenge/` ist in `.gitignore` + GitHub-Actions-CI gesperrt (_„Use the provided data only for this hackathon“_ — Originaldaten nie veröffentlichen!).
- [x] **Mindestens 4 Partner-Technologien verbaut** _(6 Partner integriert)_:
  - [x] **Google DeepMind (Gemini):** Parallele multimodale Vision- (`box_2d` + Sortierung) & Transkript-Extraktion, Live-Kamerafeedback (`POST /api/live-frame`) + 46 synthetische Testfotos
  - [x] **Gradium:** Sprachnotizen & Video-Tonspur (paralleles Chunk-STT) + Hands-free Keller-Warnung (TTS-Stimme `Anton`, `rewrite_rules: "de"`)
  - [x] **Tavily:** Live-Normenrecherche zu 18 Risiko-Flags (`VDE-AR-N 4100`, `§ 14a EnWG`, `TRGS 519`, `TAB Niederspannung`, `VDI 4645`, `TA Lärm`)
  - [x] **Vonage:** Fehlende Aufnahme beim Hausbesitzer per SMS anfragen + 6-stelliges 2FA + Qualitätsprüfung beim Upload (`SMS_REDIRECT_TO` Pflicht-Schutz)
  - [x] **ClickHouse:** Begehungs- & Eval-Speicherung (`reonic_visit_runs`, `reonic_eval_runs`) + Aggregations-Endpoint `GET /api/analytics/summary`
  - [ ] **Aikido Security:** Rescan auf `team` `b05afe4` (29.11. ~00:30 CET): **0 Critical / 0 High / 10 Medium / 1 Low**, `readFile`-High nicht mehr offen. 27 Unter-Findings der KI-Codeanalyse; echte Findings in `server/`, `src/pipeline/` und CI gefixt in **PR #30** (`pipeline/aikido-hardening`). Offen: 3 UI-Findings bei Sascha (`CameraViewfinderModal`: abgebrochene Aufnahme wird hochgeladen; `AphanFieldStudio`: Upload vor Analyse-Klick; `photoQuality.ts`: kein Größenlimit vor dem Sampling) sowie Pipeline-Geschäftslogik → mit Begründung in Aikido bewerten. Nach Public-Switch finalen Scan auf `0/0/0/0` prüfen, Screenshot ins `README.md` + Einreichungsformular (_Side Challenge: Most Secure Build_)
- [x] **Reonic-Kernanforderungen (`CONTEXT.md` §7 + §9 + §11):**
  - [x] Checkliste aus Fotos + Transkript + Video/Sprachnotiz + geführter Kamera ausgefüllt (Auswahl, Freitext, Fotos in richtige Bild-Slots)
  - [x] Nachvollziehbarer Originalbeleg (Foto mit engem Bauteil-`box_2d` oder wörtlich geprüftes Transkript-Zitat) pro Antwort
  - [x] Fehlende Angaben (`missing`, 0 % Halluzination), **4 Inkonsistenz-Klassen** (`photo-vs-photo`, `transcript-vs-transcript`, `photo-vs-transcript` inkl. Freitext, `cross-field`) und 18 schema-agnostische Euro-Risiken markiert
  - [x] Menschliche Korrektur überlebt erneute Analyse (`humanEdited: true` über `mergeProposals`)
  - [x] **9 eigene End-to-End-Testfälle (`TC-01`–`TC-09`, 171 Felder, 46 Fotos)** mit Ground Truth (deterministisch 100 %, Live-Gemini 98,8 %, Flag- & Konflikt-Recall 100 %, Halluzination 0 %) + ehrliche Grenzen dokumentiert; **104/104 Tests grün** in `npm test`, 186/186 mit allen UI-Tests (29.11.)

---

## 2. Vor der Abgabe (Sonntag 11:00–13:00 CET)

- [x] **UI-, Kamera-, Inkonsistenz- & Audit-Integration auf `team` gemergt (PR #16–#25, Stand `417a8f6`):** Studio-UI, Live-Pipeline, geführte Kamera, 4-Klassen-Inkonsistenz-Engine, Fresh-Clone-Eval, ClickHouse-Analytics & Transkript-Verlauf live integriert.
- [ ] **UI- & Repo-Cleanup durch Sascha (UI-Zone):** 4 Mobile-Design-Fixes (Farbfotos ohne `grayscale`, kompakte Zonen-Checkliste nach `/api/analyze`, „Demo-Tests“-Dropdown auf 390 px, Simulations-Topbar auf echtem Mobile), `src/components/ui-brainstorming/` aufräumen (Plan in [`README.md`](README.md), Abschnitt 9, erst nach der Abgabe), Demo-Skript [`pitch/DEMO-2MIN.md`](pitch/DEMO-2MIN.md) auf die heutige Oberfläche bringen. Das alte `DEMO.md` liegt im Archiv.
- [ ] **Alte gemergte Feature-Branches aufräumen** (auf GitHub löschen, sodass nur `team` bleibt).
- [x] **Secrets-Prüfung über die gesamte Git-Historie (`417a8f6`, 28.11.2026):** 0 `.env`/`reonic-challenge`/`.zip`/`.pem`/`.key`-Dateien in der Historie, 0 API-Key-Treffer, 0 `VITE_*_KEY`-Secrets im Code, `npm audit --omit=dev` = 0 Vulnerabilities. _(Vor Public-Switch am So kurz wiederholen.)_
- [ ] **Repo auf öffentlich stellen:**
  ```sh
  gh repo edit yangpeduto/APHAN_Reonic --visibility public --accept-visibility-change-consequences
  ```
- [ ] **Aikido-Scan (`https://app.aikido.dev`):** Rescan vor & nach Public-Switch ausführen, `readFile`-High-Fehlalarm (`server/media.ts`, `server/test-case-loader.ts`) klären, `0/0/0/0` bestätigen, Screenshot speichern und im `README.md` einbinden.
- [ ] **Finales `README.md`:** Demo-Video-Link, finale UI-Screenshots/GIF und Aikido-Report-Screenshot einsetzen.
- [ ] **2-Minuten-Abgabevideo (≤ 2:00 Min.):** Gemeinsame Endfassung aus Yangs + Saschas Demo-Entwürfen schneiden, Link ohne Anmeldung im Inkognito-Fenster abspielbar.
- [x] **Kurzes Pitch-Deck (`CONTEXT.md` §11):** Entwurf [`docs/pitch/PITCH-DECK.md`](pitch/PITCH-DECK.md) erstellt (8 Folien, Englisch, nur primärquellen-geprüfte Zahlen) — vor Bühne finale Screenshots & Video-Link einsetzen.
- [ ] **Einreichung auf `hackathons.techeurope.io` (nur Team-Captain reicht 1 Formular ein):**
  - [ ] Exakt dieselbe E-Mail-Adresse wie bei Luma-Anmeldung & Vor-Ort-Check-in.
  - [ ] Track **Reonic** + alle genutzten **Side Challenges** ausgewählt.
