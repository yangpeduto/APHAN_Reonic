# TC-07: Widersprüche zwischen Begehungsfotos (Foto ↔ Foto)

Prüft, ob die Pipeline **widersprüchliche scharfe Fotos** zum selben Checklistenfeld erkennt statt still das erste Foto zu übernehmen:

1. **Gemischte Dacheindeckung (`Tile type`):** Hauptdach = `Frankfurt pan tile` (`01_roof_main_house_frankfurt_pan.jpg`) vs. Garagenanbau = verwitterte Wellfaserzementplatten / Asbestverdacht `Other` (`02_roof_garage_annex_corrugated_asbestos.jpg`) → `conflict` + `ASBESTOS_SUSPECT`.
2. **Zwei Fassadenseiten (`Can scaffolding be put up?`):** Ostseite = freier Rasen `Yes` (`03_scaffolding_east_open_lawn.jpg`) vs. Südseite = Glas-Wintergarten unter der Traufe `No` (`04_scaffolding_south_conservatory_blocked.jpg`) → `conflict` + `SCAFFOLDING_COMPLEX`.
3. **Unterverteilung vs. Hauptzählertafel (`Meter cabinet replacement`):** Modernes EG-Panel `No` (`05_meter_subpanel_modern_upstairs.jpg`) vs. alte Diazed-Holztafel im Keller `Yes` (`06_meter_main_old_diazed_basement.jpg`) → `conflict` + `MC_FULL_REPLACEMENT_MANDATORY`.
