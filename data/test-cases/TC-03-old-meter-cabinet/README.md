# TC-03: Alter Zählerschrank (Holzplatte/Diazed-Schraubsicherungen) + WP & Wallbox (35-A-HAK)

- **Szenario:** Einfamilienhaus Bj. 1968 (Dach 2005 mit Ton-Hohlpfannen erneuert, Ölheizung von 1994 mit 160-L-Speicher); Kunde wünscht 7–10 kWp PV, Wärmepumpe und 11-kW-Wallbox so schnell wie möglich.
- **Eingebaute Fallen:** 1) Offene Bakelit-Zählertafel auf Holzplatte mit Diazed-Porzellanschraubsicherungen und Ferraris-Zähler (`74829103`), obwohl der Kunde meint, die Elektrik müsse nicht getauscht werden → `Meter cabinet replacement: Yes` + Flag `high` (`MC_FULL_REPLACEMENT_MANDATORY`); 2) Alter schwarzer Guss-/Bakelit-HAK mit nur `3x 35A` bei geplanter WP + 11-kW-Wallbox → Dauerstrom-/Selektivitätsengpass nach VDE-AR-N 4100 → Flag `high` (`MAIN_FUSE_BOTTLENECK_DIVERSITY`).
- **Was die Pipeline finden muss:** Foto-Beleg des veralteten Zählerplatzes muss den Kunden-Optimismus überstimmen (`Meter cabinet replacement: Yes`, `Meter change needed?: Yes`), `Tile type: Pantile`, § 14a EnWG (`Module 1`, `EEBUS (digital)`) sowie beide High-Risk-Flags mit Euro-Kostenspanne ausgeben.
- **Erwartete Flags:** `high` (`MC_FULL_REPLACEMENT_MANDATORY`), `high` (`MAIN_FUSE_BOTTLENECK_DIVERSITY`).
