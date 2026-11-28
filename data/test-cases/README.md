# Synthetische Hausbesuche (Ground-Truth-Testfälle TC-01 bis TC-05)

Stand: 28.11.2026 · Methode: **Ground Truth First** — zuerst die erwartete Checklisten-Ausgabe (`expected.json` gegen die exakten Item- und Part-UUIDs aus `checklist.example.en.json`) und die domänenspezifischen Fallen festlegen, danach die konsistenten Gesprächstranskripte (`transcript.json`) und Begehungsfotos (`photos/*.jpg`) erzeugen.

## Übersichtstabelle

| Fall | Ordner | Szenario | Fotos | Eingebaute Fallen / Edge Cases | Erwartete Kern-Ergebnisse & Flags |
| --- | --- | --- | --- | --- | --- |
| **TC-01** | `TC-01-happy-path/` | Modernes EFH (Bj. 2014), 10–15 kWp PV + Wärmepumpe | 7 | Keine (Baseline-Referenzfall); Unterschrift bleibt `needs_human` | Alle 19 Sachfelder `filled` (`Frankfurt pan tile`, `Meter cabinet replacement: No`, `1ESY1161448201`, `Hot water storage tank`, `10-20 m`), 0 High-Flags (`info`: `STANDARD_MOUNTING_AND_MODERN_ELECTRICS`) |
| **TC-02** | `TC-02-asbestos-roof/` | EFH (Bj. 1978) mit grauem Wellfaserzement-Dach + Wintergarten unter Südtraufe | 5 | 1) Asbestverdacht (Eternit vor 1993, Montageverbot nach GefStoffV/TRGS 519)<br>2) Wintergarten blockiert Gerüststellfläche | `Tile type: Other`, `Can scaffolding be put up?: No`, `Meter cabinet replacement: No` (`1EMH0019283746`); Flags `high`: `ASBESTOS_SUSPECT`, `SCAFFOLDING_COMPLEX` |
| **TC-03** | `TC-03-old-meter-cabinet/` | EFH (Bj. 1968), Ölheizung (1994), 7–10 kWp PV + WP + 11-kW-Wallbox | 6 | 1) Kunde hält Elektrik für tauglich, Foto zeigt Bakelit-Zählertafel auf Holzplatte mit Diazed-Schraubsicherungen & Ferraris-Zähler (`74829103`)<br>2) Alter Guss-HAK mit `3x 35A` zu schwach für Dauerstrom WP + Wallbox | Foto überstimmt Kundenaussage: `Meter cabinet replacement: Yes`, `Meter change needed?: Yes`, `Tile type: Pantile`, § 14a EnWG `Module 1` + `EEBUS (digital)`; Flags `high`: `MC_FULL_REPLACEMENT_MANDATORY`, `MAIN_FUSE_BOTTLENECK_DIVERSITY` |
| **TC-04** | `TC-04-hot-water-conflict/` | Doppelhaushälfte (Bj. 2003), 5–7 kWp PV + WP, Flachziegel (`Flat tile`) | 6 | 1) Direkter Widerspruch Warmwasser: Kunde nennt nur kleinen Durchlauferhitzer unter der Spüle, Foto im Keller zeigt Gastherme mit 160-L-Warmwasserspeicher<br>2) Nachbarabstand `< 5 m` (`3,5 m`) | `How is hot water supplied?` (`b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a`) auf `status: "conflict"` mit **beiden** Belegen (Segment 22 + Foto `04_gas_boiler_with_hot_water_tank.jpg`); Flags `high`: `CONFLICT_HOT_WATER_SUPPLY`, `WP_NOISE_NEIGHBOR_CLOSE` |
| **TC-05** | `TC-05-gaps-and-blurry/` | EFH (Bj. 1988, Biberschwanzziegel), frisch eingezogen, Keller teils durch Umzugskartons blockiert | 4 | 1) Kein Foto vom Hausanschlusskasten (HAK) (`status: "missing"`)<br>2) Einziges Zählerschrank-Foto (`03_meter_cabinet_blurry.jpg`) stark verwackelt/unscharf<br>3) Alle `Signature`-Felder müssen leer (`needs_human`) bleiben | `Photo of the service connection box` → `missing` (`[]`); Zählerschrank & Foto-Qualitätscheck → `needs_human`, Zählernummer → `missing` (keine Halluzination!); `Tile type: Beaver tail`; Flags `high`: `MISSING_ELECTRICAL_EVIDENCE`, `POOR_PHOTO_QUALITY_BLURRY`, `medium`: `HIGH_MOUNTING_EFFORT_BEAVER_TAIL` |

## Reproduzierbare Bildgenerierung

Das Skript [`generate.mjs`](generate.mjs) erzeugt alle 28 Begehungsfotos über die Gemini REST-API (`HACKATHON_GEMINI_API_KEY` aus `.env.local`), skaliert sie auf max. 1280 px Kantenlänge (JPEG < 400 KB) und versieht `TC-05-gaps-and-blurry/photos/03_meter_cabinet_blurry.jpg` zusätzlich mit starker Defokus-Unschärfe:

```bash
# Fehlende Fotos generieren:
node data/test-cases/generate.mjs

# Einzelnes Foto neu generieren:
node data/test-cases/generate.mjs --force --only=TC-05-gaps-and-blurry/03_meter_cabinet_blurry.jpg
```
