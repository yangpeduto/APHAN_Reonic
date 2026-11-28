# Abgabe- & Regel-Checkliste — Big Berlin Hack 2026 (`APHAN_Reonic`)

Harte Deadline: **Sonntag, 29.11.2026, 14:00 CET** · Internes Ziel: **13:00 CET** · Code-Freeze: **11:00 CET**

---

## 1. Veranstalter- & Reonic-Regeln

- [x] **Projekt neu am Hackathon gebaut:** `APHAN_Reonic` wurde am Sa 28.11. frisch ohne alten Projektcode erstellt; Herkunft und Grenzen stehen transparent im [`README.md`](../README.md).
- [x] **Zunächst privat + Team eingeladen:** Sichtbarkeit auf `PRIVATE` gestellt; `@saschaalexanderwirth` mit Schreibrecht eingeladen (`https://github.com/yangpeduto/APHAN_Reonic/invitations`).
- [x] **Reonic-Datenregel (`CONTEXT.md` §12):** `data/reonic-challenge/` ist in `.gitignore` + GitHub-Actions-CI gesperrt (_„Use the provided data only for this hackathon“_ — Originaldaten nie veröffentlichen!).
- [ ] **Mindestens 4 Partner-Technologien verbaut** _(Pflicht laut BBH-Plattform; Ziel: bis zu 6 für Side Challenges)_:
  - [ ] **Google DeepMind (Gemini):** Mehrstufige Foto- & Transkript-Auswertung + Cross-Check (_Side Challenge: Best use of Gemini_)
  - [ ] **Gradium:** Sprachnotizen vor Ort (STT) / Audio-Hinweise im Keller (TTS) (_Side Challenge: Best use of voice_)
  - [ ] **Tavily:** Normen-/Regel-Check zu erkannten Risiken wie Asbest TRGS 519 / Zählerschrank VDE-AR-N 4100 (_Side Challenge: Best use of Tavily_)
  - [ ] **Vonage:** Fehlende Aufnahme beim Hausbesitzer per SMS anfragen + 2FA (_Side Challenge: Lock It Down with 2FA_)
  - [ ] **ClickHouse:** Begehungs- & Testlauf-Auswertung speichern (_Side Challenge: Best Build on ClickHouse_)
  - [ ] **Aikido Security:** Repo nach Public-Switch scannen, 0 Findings erreichen, Screenshot ins README + Formular (_Side Challenge: Most Secure Build — 1.000 €_)
- [ ] **Reonic-Kernanforderungen (`CONTEXT.md` §7 + §9 + §11):**
  - [ ] Checkliste aus Fotos + Transkript ausgefüllt (Auswahl, Freitext, Fotos in richtige Bild-Slots)
  - [ ] Nachvollziehbarer Originalbeleg (Foto oder Gesprächsstelle) pro Antwort
  - [ ] Fehlende Angaben (`missing`, ohne Raten!), Widersprüche (`conflict`: Foto vs. Aussage) und kritische Details (alter Zählerschrank, Asbestdach) markiert
  - [ ] Menschliche Korrektur / nachgereichtes Foto aktualisiert die Checkliste und bleibt geschützt (`humanEdited`)
  - [ ] Eigene vollständige Testfälle mit vorher festgelegten Soll-Antworten + ehrliche Grenzen dokumentiert

---

## 2. Vor der Abgabe (Sonntag 11:00–13:00 CET)

- [ ] **Secrets-Prüfung über die gesamte Git-Historie:** Kein `.env`, kein `VITE_*_KEY`, kein temporärer Google-Hackathon-Key (`berlinhack26ber-4325`) im Repo!
- [ ] **Repo auf öffentlich stellen:**
  ```sh
  gh repo edit yangpeduto/APHAN_Reonic --visibility public --accept-visibility-change-consequences
  ```
- [ ] **Aikido-Scan (`https://app.aikido.dev`):** Verbinden, 0 Findings prüfen, Screenshot speichern und im `README.md` verlinken.
- [ ] **README aktualisieren:** „Was heute funktioniert“ & Partner-APIs auf den tatsächlichen Endstand vom Sonntag bringen (nichts versprechen, was nicht gebaut ist; nichts verschweigen, was gebaut wurde).
- [ ] **2-Minuten-Abgabevideo (≤ 2:00 Min.):** Live-Walkthrough, Link ohne Anmeldung im Inkognito-Fenster abspielbar.
- [ ] **Kurzes Pitch-Deck (`CONTEXT.md` §11):** Problem · Lösung & Pipeline · Eigene Tests & Grenzen · Mehrwert für Installateure.
- [ ] **Einreichung auf `hackathons.techeurope.io` (nur Team-Captain reicht 1 Formular ein):**
  - [ ] **Exakt dieselbe E-Mail-Adresse** wie bei Luma-Anmeldung & Vor-Ort-Check-in!
  - [ ] Track **Reonic** + alle tatsächlich integrierten **Side Challenges** ausgewählt.

---

## 3. Nach dem Hackathon (Sonntag Abend / Montag)

- [ ] Ergebnisse aus dem temporären Google-Konto `devstar4325@gcplab.me` sichern (wird am Tag nach dem Hack gelöscht).
- [ ] T3-Antigravity wieder auf persönliches Google-Konto (`oauth-personal`) zurückstellen (`~/.t3/userdata/settings.json.bak-2026-11-28-bbh`) und Profil `jarvis-chrome\bbh-temp` löschen.
- [ ] Alte Schlüssel aus `bbh-footprint` (Saschas `.env`) rotieren.
