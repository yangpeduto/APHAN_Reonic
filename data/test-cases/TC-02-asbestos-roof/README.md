# TC-02: Asbest-Faserzement-Wellplattendach (Flag high) + Blockiertes Gerüst

- **Szenario:** Einfamilienhaus von 1978 mit großem 22°-Süddach aus originalen grauen Wellfaserzementplatten (Eternit vor 1993), einem durchgehenden Glas-Wintergarten unter der Südtraufe und modernem Zählerschrank (2022).
- **Eingebaute Fallen:** 1) Asbestverdacht auf dem Dach (`Tile type: Other` + `ASBESTOS_SUSPECT` Flag `high`, Montageverbot nach GefStoffV/TRGS 519); 2) Wintergarten blockiert die Gerüststellfläche vor der Traufe (`Can scaffolding be put up?: No` + `SCAFFOLDING_COMPLEX` Flag `high`).
- **Was die Pipeline finden muss:** `Tile type` auf `Other` setzen, `Can scaffolding be put up?` auf `No` setzen, modernen Zählerschrank (`1EMH0019283746`, `Meter cabinet replacement: No`) korrekt erkennen und beide High-Risk-Flags mit Belegfotos ausgeben.
- **Erwartete Flags:** `high` (`ASBESTOS_SUSPECT`), `high` (`SCAFFOLDING_COMPLEX`).
