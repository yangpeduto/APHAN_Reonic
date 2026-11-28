# Abgabe- & Regel-Checkliste — Big Berlin Hack 2026 (`APHAN_Reonic`)

Harte Deadline: **Sonntag, 29.11.2026, 14:00 CET** · Internes Ziel: **13:00 CET** · Code-Freeze: **11:00 CET**

---

## 1. Veranstalter- & Reonic-Regeln

- [x] **Projekt neu am Hackathon gebaut:** `APHAN_Reonic` wurde am Sa 28.11. frisch ohne alten Projektcode erstellt; Herkunft und Grenzen stehen transparent im [`README.md`](../README.md).
- [x] **Zunächst privat + Team eingeladen:** Sichtbarkeit während der Entwicklung auf `PRIVATE`; beide Teammitglieder mit Schreibrecht im Repo.
- [x] **Reonic-Datenregel (`CONTEXT.md` §12):** `data/reonic-challenge/` ist in `.gitignore` + GitHub-Actions-CI gesperrt (_„Use the provided data only for this hackathon“_ — Originaldaten nie veröffentlichen!).
- [x] **Mindestens 4 Partner-Technologien verbaut** _(6 Partner integriert)_:
  - [x] **Google DeepMind (Gemini):** Parallele multimodale Vision- (`box_2d` + Sortierung) & Transkript-Extraktion + synthetische Testfoto-Generierung
  - [x] **Gradium:** Sprachnotizen & Video-Tonspur (paralleles Chunk-STT) + Hands-free Keller-Warnung (TTS-Stimme `Anton`, `rewrite_rules: "de"`)
  - [x] **Tavily:** Live-Normenrecherche zu Risiko-Flags (`VDE-AR-N 4100`, `TRGS 519`, `TAB Niederspannung`, `VDI 4645`, `TA Lärm`)
  - [x] **Vonage:** Fehlende Aufnahme beim Hausbesitzer per SMS anfragen + 6-stelliges 2FA + Qualitätsprüfung beim Upload (`SMS_REDIRECT_TO` Pflicht-Schutz)
  - [x] **ClickHouse:** Begehungs- & Eval-Speicherung (`reonic_visit_runs`, `reonic_eval_runs`) + Aggregations-Endpoint `GET /api/analytics/summary`
  - [ ] **Aikido Security:** Nach Public-Switch finalen Scan auf `0/0/0/0` prüfen, Screenshot ins `README.md` + Einreichungsformular (_Side Challenge: Most Secure Build_)
- [x] **Reonic-Kernanforderungen (`CONTEXT.md` §7 + §9 + §11):**
  - [x] Checkliste aus Fotos + Transkript + Video/Sprachnotiz ausgefüllt (Auswahl, Freitext, Fotos in richtige Bild-Slots)
  - [x] Nachvollziehbarer Originalbeleg (Foto mit engem Bauteil-`box_2d` oder wörtlich geprüftes Transkript-Zitat) pro Antwort
  - [x] Fehlende Angaben (`missing`, 0 % Halluzination), Widersprüche (`conflict`: Foto vs. Aussage) und kritische Details (alter Zählerschrank, 3×35A-Engpass, Asbestdach) markiert
  - [x] Menschliche Korrektur überlebt erneute Analyse (`humanEdited: true` über `mergeProposals`)
  - [x] 5 eigene End-to-End-Testfälle (`TC-01`–`TC-05`) mit Ground Truth + ehrliche Grenzen dokumentiert

---

## 2. Vor der Abgabe (Sonntag 11:00–13:00 CET)

- [x] **UI-Integration auf `team` gemergt (PR #16):** Studio-UI mit Live-Pipeline, Video/Audio und Anton-TTS verbunden.
- [ ] **UI- & Repo-Cleanup durch Sascha (eigener PR mit Saschas GitHub-Commits für Contributors-Ansicht):** `src/components/ui-brainstorming/` umbenennen, internen String `Yangs /api/eval/run` entfernen, `docs/DEMO.md` auf Studio-UI aktualisieren.
- [ ] **Alte gemergte Feature-Branches aufräumen** (auf GitHub löschen, sodass nur `team` bleibt).
- [ ] **Secrets-Prüfung über die gesamte Git-Historie:** Kein `.env`, kein `VITE_*_KEY`, kein API-Key im Repo.
- [ ] **Repo auf öffentlich stellen:**
  ```sh
  gh repo edit yangpeduto/APHAN_Reonic --visibility public --accept-visibility-change-consequences
  ```
- [ ] **Aikido-Scan (`https://app.aikido.dev`):** Finalen Scan nach Public-Switch ausführen, `0/0/0/0` bestätigen, Screenshot speichern und im `README.md` einbinden.
- [ ] **Finales `README.md`:** Demo-Video-Link, finale UI-Screenshots/GIF und Aikido-Report-Screenshot einsetzen.
- [ ] **2-Minuten-Abgabevideo (≤ 2:00 Min.):** Live-Walkthrough, Link ohne Anmeldung im Inkognito-Fenster abspielbar.
- [ ] **Kurzes Pitch-Deck (`CONTEXT.md` §11):** Problem · Lösung & Pipeline · Eigene Tests & Grenzen · Mehrwert für Installateure.
- [ ] **Einreichung auf `hackathons.techeurope.io` (nur Team-Captain reicht 1 Formular ein):**
  - [ ] Exakt dieselbe E-Mail-Adresse wie bei Luma-Anmeldung & Vor-Ort-Check-in.
  - [ ] Track **Reonic** + alle genutzten **Side Challenges** ausgewählt.
