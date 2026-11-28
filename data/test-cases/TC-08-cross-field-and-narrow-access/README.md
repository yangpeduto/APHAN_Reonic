# TC-08: Fachliche Cross-Field-Inkonsistenzen, Solarthermie-Widerspruch & enge Einbringung

Prüft drei realitätsnahe Edge Cases aus PV-/Wärmepumpen-Begehungen:

1. **Solarthermie-Widerspruch (Foto ↔ Transkript):** Kunde verneint Solarthermie (Seg 9), Dachfoto `01_roof_south_pantile_with_solar_thermal.jpg` zeigt klar zwei große Flachkollektoren → `conflict` + `CONFLICT_SOLAR_THERMAL_EVIDENCE`.
2. **Balkonkraftwerk / 2.8.0-Einspeisung (Transkript + Cross-Field):** Kunde verneint zunächst „Bestands-PV“ (Seg 7), erwähnt später ein 800-W-Balkonkraftwerk und einen 2.8.0-Zählerstand (Seg 11) → `conflict` + `INCONSISTENCY_CROSS_FIELD` (MaStR/VDE-AR-N 4105).
3. **Enger Einbringweg (`NARROW_PASSAGE_INDOOR_UNIT`):** Kellertür `62 cm` breit, `178 cm` hoch, Treppe `65 cm` breit → automatische Erkennung `< 70 cm` / `< 185 cm` (VDI 4645).
