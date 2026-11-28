# Pipeline & Server-API (Zone 1 — Yang, `pipeline/*`)

Vollständige Umsetzung der Pakete **F1 + F3 + F4 (API) + F5 (Runner)** aus [`docs/RECHERCHE-USP.md`](../../docs/RECHERCHE-USP.md):

1. **`schema.ts` (Schema-agnostisch):** Liest beliebige Reonic-Checklisten (`Title`, `Radio`, `Checkbox`, `Freetext`, `Image`, `Signature`). Lädt automatisch JSON-Vorlagen aus `data/reonic-challenge/checklist/examples/`, sobald das ZIP entpackt ist, und liefert standardmäßig zwei Schemata (`PV + Wärmepumpe` & `Wallbox/Elektro`) für den Live-Schema-Wechsel in Akt 4.
2. **`analyze.ts` + `verifier.ts` (5-Stufen-Pipeline & deterministischer Verifier):**
   - Stufe 1: Foto-Triage & Qualitäts-Gate (Unschärfe, Dunkelheit, verplombte Klappe)
   - Stufe 2: Bild-Fakten mit 2D-Rahmen (`box_2d: [ymin, xmin, ymax, xmax]`, 0..1000)
   - Stufe 3: Transkript-Aussagen mit wörtlicher Zitat-Prüfung (`verifyQuoteIsVerbatim`)
   - Stufe 4: Cross-Check (`filled` / `missing` / `conflict` / `needs_human`) + Options-/Beleg-Guardrail (0 % Halluzination bei fehlenden Fotos, kein Raten hinter geschlossener Klappe, `Signature` nie per KI)
   - Stufe 5: Euro-Risiko-Radar (`risk-radar.ts`) mit konservativen Kostenspannen + Live-Normenbeleg über **Tavily**
3. **`client.ts` (Frontend-SDK für Saschas UI in `src/App.tsx`):**
   - `analyzeVisitViaServer({ visit, schemaId, transcript })` — ruft `/api/analyze` auf und schützt `humanEdited: true` über `mergeProposals()`.
   - `speakBasementWarningViaServer(text)` — **Gradium** TTS Audio-Warnung vor Abfahrt.
   - `transcribeVoiceNoteViaServer({ audioBlob })` + `voiceNoteToTranscriptSegments(antwort)` — Solo-Sprachnotiz über **Gradium STT** (Gemini nur als abgesicherter Ersatz). Stille oder leere Aufnahmen liefern leeren Text und kein Segment.
   - `ingestVideoViaServer(file)` — Video (MP4/MOV/WebM) → Standbilder als `photos` + Tonspur als `transcript`-Segmente für `/api/analyze`. Braucht `ffmpeg` auf dem Server. Formate und Fehler: [`docs/CONTRACT.md`](../../docs/CONTRACT.md).
   - `runEvalViaServer()` — **ClickHouse**-gestützter Benchmark über 5 synthetische Begehungen.
4. **Befehle:**
   - `npm run server` — startet den API-Server auf `http://127.0.0.1:8787` (von Vite unter `/api` geproxyt)
   - `npm run check:partners` — prüft live **Gemini**, **Gradium**, **Tavily**, **ClickHouse** & **Vonage**
   - `npm run eval` — führt alle 5 Ground-Truth-Testfälle aus und loggt die Scorecard nach ClickHouse
