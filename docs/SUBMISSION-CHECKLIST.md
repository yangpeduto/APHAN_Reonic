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
  - [ ] **Aikido Security:** Repo-Scan auf `team` `a875862` (29.11. ~04:00 CET): **0 Critical / 0 High / 0 Medium / 0 Low** (Start: 0/0/10/1 mit 27 KI-Unter-Findings). Alle Findings im Code gefixt (PRs #30–#42, inkl. UI-Zone und `domain.ts`) und per Aikido-Retest geschlossen — nichts auf Ignore/Resolved gesetzt. Im Feed bleibt nur das Org-Finding „GitHub organization should enforce an IP allow list“ (nicht per Code lösbar, braucht GitHub Enterprise) → für den Screenshot die **Repo-Ansicht** verwenden. Offen: nach Public-Switch erneut scannen, Screenshot ins `README.md` + Einreichungsformular (_Side Challenge: Most Secure Build_)
- [x] **Reonic-Kernanforderungen (`CONTEXT.md` §7 + §9 + §11):**
  - [x] Checkliste aus Fotos + Transkript + Video/Sprachnotiz + geführter Kamera ausgefüllt (Auswahl, Freitext, Fotos in richtige Bild-Slots)
  - [x] Nachvollziehbarer Originalbeleg (Foto mit engem Bauteil-`box_2d` oder wörtlich geprüftes Transkript-Zitat) pro Antwort
  - [x] Fehlende Angaben (`missing`, 0 % Halluzination), **4 Inkonsistenz-Klassen** (`photo-vs-photo`, `transcript-vs-transcript`, `photo-vs-transcript` inkl. Freitext, `cross-field`) und 18 schema-agnostische Euro-Risiken markiert
  - [x] Menschliche Korrektur überlebt erneute Analyse (`humanEdited: true` über `mergeProposals`)
  - [x] **9 eigene End-to-End-Testfälle (`TC-01`–`TC-09`, 171 Felder, 46 Fotos)** mit Ground Truth (deterministisch 100 %, Live-Gemini 98,8 % — am 29.11. gegen die verschärfte Ground Truth aus PR #37 neu gemessen, ungecacht, Flag- & Konflikt-Recall 100 %, Halluzination 0 %) + ehrliche Grenzen dokumentiert; **141 Tests grün, 1 übersprungen** (Symlink-Test unter Windows; läuft in der Linux-CI)

---

## 2. Vor der Abgabe (Sonntag 11:00–13:00 CET)

- [x] **UI-, Kamera-, Inkonsistenz- & Audit-Integration auf `team` gemergt (PR #16–#25, Stand `417a8f6`):** Studio-UI, Live-Pipeline, geführte Kamera, 4-Klassen-Inkonsistenz-Engine, Fresh-Clone-Eval, ClickHouse-Analytics & Transkript-Verlauf live integriert.
- [ ] **UI- & Repo-Cleanup durch Sascha (UI-Zone):** 4 Mobile-Design-Fixes (Farbfotos ohne `grayscale`, kompakte Zonen-Checkliste nach `/api/analyze`, „Demo-Tests“-Dropdown auf 390 px, Simulations-Topbar auf echtem Mobile), `src/components/ui-brainstorming/` aufräumen, `docs/DEMO.md` auf Studio-UI aktualisieren.
- [x] **Alte gemergte Feature-Branches aufgeräumt** (38 gemergte Remote-Branches am 29.11. gelöscht; verbleibend: `team`, offener PR #26 `ui/hide-consent-line-when-agreed`, `orga/auto-merge-30min`).
- [x] **Secrets-Prüfung über die gesamte Git-Historie (`417a8f6`, 28.11.2026):** 0 `.env`/`reonic-challenge`/`.zip`/`.pem`/`.key`-Dateien in der Historie, 0 API-Key-Treffer, 0 `VITE_*_KEY`-Secrets im Code, `npm audit --omit=dev` = 0 Vulnerabilities. _(Vor Public-Switch am So kurz wiederholen.)_
- [ ] **Repo auf öffentlich stellen:**
  ```sh
  gh repo edit yangpeduto/APHAN_Reonic --visibility public --accept-visibility-change-consequences
  ```
- [ ] **Aikido-Scan (`https://app.aikido.dev`):** Vor dem Public-Switch erledigt (Repo `0/0/0/0` auf `a875862`). Nach dem Public-Switch erneut „Start Scan“, `0/0/0/0` bestätigen, Screenshot der Repo-Ansicht speichern und im `README.md` einbinden.
- [ ] **Finales `README.md`:** Live-Studio-Screenshots (`docs/screenshots/tc04-conflict-side-by-side.png`, `tc03-evidence-and-risk-radar.png`) eingebunden; offen: finaler Demo-Video-Link & Aikido-Report-Screenshot nach Public-Switch.
- [ ] **2-Minuten-Abgabevideo (≤ 2:00 Min.):** Gemeinsame Endfassung aus Yangs + Saschas Demo-Entwürfen schneiden, Link ohne Anmeldung im Inkognito-Fenster abspielbar.
- [x] **Kurzes Pitch-Deck (`CONTEXT.md` §11):** Entwurf [`docs/pitch/PITCH-DECK.md`](pitch/PITCH-DECK.md) erstellt (8 Folien, Englisch, nur primärquellen-geprüfte Zahlen) — vor Bühne finale Screenshots & Video-Link einsetzen.
- [ ] **Einreichung auf `hackathons.techeurope.io` (nur Team-Captain reicht 1 Formular ein):**
  - [ ] Exakt dieselbe E-Mail-Adresse wie bei Luma-Anmeldung & Vor-Ort-Check-in.
  - [ ] Track **Reonic** + alle genutzten **Side Challenges** ausgewählt.
