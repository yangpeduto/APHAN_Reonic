# TC-06: Widersprüche im Gespräch (Transkript ↔ Transkript)

Prüft, ob die Pipeline reine **Gesprächs-Widersprüche** erkennt, ohne durch konsistente Fotos überdeckt zu werden:

1. **Denkmalschutz (`Is the building listed?`):** Erst „no heritage protection“ (Seg 7), später Ensembleschutz „yes, it is a listed building“ (Seg 15) → `conflict` + Flag `HERITAGE_PROTECTION_PERMIT`.
2. **Wunschgröße (`Desired system size in kWp`):** Erst `10-15 kWp` (Seg 3), später Budget-Revision auf `5-7 kWp` (Seg 16) → `conflict`.
3. **Eigentum (`Ownership`):** Erst `Owner and primary residence` (Seg 9), später Grundbuch noch auf den Vater (`Not the owner`, Seg 17) → `conflict`.
4. **Zählernummer (`Meter cabinet number`, Freetext):** Alte Rechnung `1EMH0055112233` (Seg 13) vs. vor Ort abgelesen `1EMH0055119988` (Seg 14) → `conflict`.
