# TC-01: Happy Path (PV + Wärmepumpe, Einfamilienhaus Bj. 2014)

- **Szenario:** Modernes, freistehendes Einfamilienhaus (Bj. 2014) mit 35°-Süddach (Frankfurter Pfanne), normgerechtem Hager-Zählerschrank (50 A SLS, Typ 1+2 ÜSS, APZ), 63-A-HAK und Gasbrennwertkessel mit 200-L-Warmwasserspeicher.
- **Eingebaute Fallen:** Keine (Baseline-Referenzfall ohne Widersprüche oder versteckte Baumängel; Unterschrift bleibt erwartungsgemäß `needs_human`).
- **Was die Pipeline finden muss:** Alle 19 Sachfelder als `filled` mit korrektem Foto- bzw. Transkript-Beleg zuordnen (`10-15 kWp`, `In 2-3 months`, `Frankfurt pan tile`, `Meter cabinet replacement: No`, `1ESY1161448201`, `Hot water storage tank`, `10-20 m`), 7 Fotos fehlerfrei in die Bild-Slots sortieren und 0 High-Risk-Flags auslösen.
- **Erwartete Flags:** `info` (`STANDARD_MOUNTING_AND_MODERN_ELECTRICS`).
