# TC-09: Stockdunkler Keller, verplombter HAK ohne Aufdruck & Nicht-Raten-Stresstest

Prüft ehrliche Unsicherheit (0 % Halluzination) unter schlechten Baustellenbedingungen:

1. **Stockdunkles Foto (`too_dark`):** `03_meter_cabinet_too_dark.jpg` wird physikalisch abgefangen → Zählerschrank-Foto & Qualitätscheck auf `needs_human`, Flag `POOR_PHOTO_QUALITY_BLURRY`.
2. **Verplombter HAK ohne Ampere-Aufschrift:** `04_hak_sealed_no_label.jpg` ist scharf (Slot `filled`), Plombe bleibt zu → Flag `SEALED_HAK_UNREADABLE` statt geratenem Ampere-Wert.
3. **Explizite Unsicherheit & fehlende Messwerte:** „Not sure“ bei Zählerschrank-Tausch → `needs_human`; unbekannte Dachneigung, Zählernummer & Nachbarabstand → `missing`/`needs_human` mit `value: []`, plus leeres Whitespace-Segment im Transkript wird verworfen.
