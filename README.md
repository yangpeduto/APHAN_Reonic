# APHAN – Site Visit Copilot for Reonic

**APHAN turns unsorted site-visit photos and customer conversations into a completed, evidence-grounded Reonic checklist—flagging contradictions between what the homeowner said and what the camera saw, quantifying installation risks in euros, and requesting missing photos before a second site visit is needed.**
Built for the **Reonic track** at **Big Berlin Hack 2026**, it runs schema-agnostically across any Reonic checklist template while enforcing deterministic guardrails so the AI never guesses behind sealed covers or fabricates citations.

<!-- TODO: video -->

> **Demo Video:** `<!-- TODO: add final demo video link before submission -->`

<!-- TODO: screenshot -->

> **App Screenshot:** `<!-- TODO: add final UI screenshot / GIF before submission -->`

---

## 1. The Problem

Installer capacity—not customer demand—is (65,301 open positions in the German electrical trades in early 2026, ZVEH) the primary bottleneck of the residential energy transition, and every hour a consultant or planner spends manually transferring site-visit photos and notes into checklists is an hour lost on installations. Worse, overlooked details during the first visit—such as an outdated wooden meter panel with screw fuses, or a corrugated fibre-cement roof with potential asbestos (no mounting or covering allowed under § 11 GefStoffV / TRGS 519)—routinely trigger installation-day stops or a second site visit. In a 2026 analysis of 160 heat-pump offers by Verbraucherzentrale Rheinland-Pfalz, the meter-cabinet upgrade had a median cost of **2,966 €** and was missing from **46 %** of the offers. Existing survey tools either capture photos without cross-checking the conversation or transcribe voice notes without grounding answers in typed checklist schemas and visual evidence.

---

## 2. What It Does

Following the 4-act workflow from the Reonic challenge brief:

1. **Act 1 — A visit happens (Capture & On-Site Triage):** The consultant imports site-visit photos and the meeting transcript (or records a short solo voice note on site before leaving). Local quality checks immediately flag blurry or dark captures so they can be retaken on the spot, and an optional hands-free audio warning alerts the consultant if a mandatory photo (such as the house connection box) is still missing.
2. **Act 2 — The checklist fills itself (Schema-Agnostic Extraction & Evidence):** A 5-stage pipeline processes any Reonic checklist schema (`Radio`, `Checkbox`, `Freetext`, `Image`, `Signature`, `Title`, including nested `ImagePart` slots and `conditionalAction` visibility rules). Photos snap into their matching upload slots, and every filled field is linked to a 2D bounding box (`box_2d`) on the photo and/or a verified verbatim quote from the transcript.
3. **Act 3 — Gaps, conflicts, and euro risks (Review & 1-Click Follow-Up):** The planner filters for actionable items (`conflict`, `missing`, `needs_human`). Side-by-side conflict cards highlight where the homeowner's statement contradicts the photo (e.g., claiming an instantaneous water heater while the basement photo shows a 160 L storage cylinder) for one-click human resolution that survives re-runs (`humanEdited: true`). A **Euro Risk Radar** quantifies potential installation-day cost surprises with live regulatory citations, and missing photos can be requested from the homeowner via SMS with 2FA verification.
4. **Act 4 — How we know it works (Ground-Truth Evaluation & Schema Switch):** An integrated evaluation runner benchmarks the pipeline against 5 synthetic site-visit test cases with pre-defined ground-truth checklists and logs accuracy, conflict recall, and hallucination rates to ClickHouse. Switching schemas live (e.g., from Reonic's official `h360Offer` PV + Heat Pump template to a Wallbox/Electrical schema) proves zero hardcoded field assumptions.

### Core Features

- **F1 · 5-Stage Schema-Agnostic Pipeline (`src/pipeline/analyze.ts`, `src/pipeline/schema.ts`):** Dynamically parses Reonic checklist trees (`checklist.example.en.json` / `schema.json` and custom schemas) and expands multi-part `Image` items (`parentItemId::partId`) without hardcoding field UUIDs.
- **F2 · Evidence-Grounded Review UI & Conflict Cards (`src/App.tsx`, `src/domain.ts`):** Displays visual bounding boxes and timestamped transcript quotes side by side; preserves human edits via `mergeProposals()`.
- **F3 · Euro Risk Radar with Live Regulatory Citations (`src/pipeline/risk-radar.ts`, `server/partners/tavily.ts`):** Flags high-impact technical blockers (obsolete meter cabinet, suspected asbestos roof, missing HAK documentation, DHW sizing conflict, heat pump `< 5 m` neighbour setback) with conservative EUR ranges and live norm lookups (`VDE-AR-N 4100`, `TRGS 519`, `TAB Niederspannung`, `VDI 4645`, `TA Lärm`).
- **F4 · On-Site & Remote Gap Closing (`server/partners/gradium.ts`, `server/partners/vonage.ts`):** Local sharpness/brightness gate, consultant solo voice-note transcription, hands-free TTS departure warnings, and 2FA-protected SMS follow-up requests for missing photos.
- **F5 · Synthetic Ground-Truth Benchmark (`src/pipeline/eval.ts`, `data/test-cases/`):** Five end-to-end test cases (`TC-01` to `TC-05`) built _Ground Truth First_ with reproducible Gemini-generated site photos and automated scoring by item type.

---

## 3. Pipeline Design

```mermaid
flowchart LR
  In["Site Visit Input<br/>Photos + Transcript + Reonic Schema"] --> S1["1-photo-triage<br/>Gemini 3.8 Flash"]
  In --> S3["3-transcript-quotes<br/>Gemini 3.8 Flash"]
  S1 -->|Usable photos & slot assignments| S2["2-photo-facts-box2d<br/>Gemini 3.8 Flash"]
  S2 -->|Visual facts + box_2d + hazardTags| S4["4-crosscheck-verifier<br/>Deterministic TypeScript"]
  S3 -->|Candidate quotes + verifyQuoteIsVerbatim| S4
  S4 -->|Validated items & hazard tags| S5["5-euro-risk-radar<br/>Rule Engine + Tavily Live Search"]
  S5 --> Out["SiteVisitPipelineResult<br/>Grounded Checklist + Risks + Step Trace"]
```

### Pipeline Stages (`steps[]` in `SiteVisitPipelineResult`)

| Step ID (`steps[].step`) | Mode / Model                                                                                           | Input → Output                                                                                                                                                                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1-photo-triage`         | `live-gemini` (`gemini-3.8-flash`, `thinkingLevel: LOW`) or `deterministic` fallback                   | Inspects all visit photos in parallel with Step 3, assigns matching `Image` slot IDs via short alias codes (`P1..Pn` → `SLOT1..SLOTk`), and flags quality issues (`blurry`, `too_dark`, `closed_cover`, `obstructed`).                                                            |
| `2-photo-facts-box2d`    | `live-gemini` (`gemini-3.8-flash`, `thinkingLevel: LOW`) or `deterministic` fallback                   | Extracts visual answers for non-image checklist items from quality-passed photos, returning normalized 2D bounding boxes (`box_2d: [ymin, xmin, ymax, xmax]` in `0..1000`), `closedOrUnreadable` flags, and domain `hazardTags`.                                                  |
| `3-transcript-quotes`    | `live-gemini` (`gemini-3.8-flash`, `thinkingLevel: LOW`) or `deterministic` fallback                   | Runs in parallel with Step 1; extracts spoken facts mapped to checklist options alongside an exact character-for-character substring (`verbatimQuote`) and segment ID (`S1..Sm`).                                                                                                 |
| `4-crosscheck-verifier`  | `deterministic` (`src/pipeline/verifier.ts`)                                                           | Evaluates `conditionalAction` visibility, cross-checks photo vs. transcript facts per item, verifies quotes verbatim (`verifyQuoteIsVerbatim`), enforces option and evidence guardrails (`enforceItemGuardrails`), and assigns `filled`, `missing`, `conflict`, or `needs_human`. |
| `5-euro-risk-radar`      | `live-tavily` (`server/partners/tavily.ts`) + deterministic rule engine (`src/pipeline/risk-radar.ts`) | Evaluates extracted hazard tags, conflicts, and critical checklist fields against installation risk rules, computing EUR cost ranges (`totalRiskMinEur`–`totalRiskMaxEur`) and attaching live regulatory citations via Tavily (with curated offline fallback).                    |

### Evidence Grounding & Deterministic Verifier Guardrails

Rather than trusting a single monolithic prompt, `src/pipeline/verifier.ts` enforces strict post-LLM invariants on every item:

- **Visual grounding (`box_2d`):** Every photo-backed claim must reference an actual visit photo ID and carries a clamped `[ymin, xmin, ymax, xmax]` bounding box (`0..1000`) plus a human-readable observation.
- **Verbatim quote verification (`verifyQuoteIsVerbatim`):** Every transcript-backed claim is checked deterministically against the normalized text of the referenced transcript segment. Paraphrased, truncated, or hallucinated quotes are rejected (`verbatimVerified: false`) and stripped before item status resolution.
- **Short-alias UUID protection (`server/gemini-hooks.ts`):** Reonic's 36-character item and part UUIDs are mapped to compact aliases (`P1..Pn`, `F1..Fm`, `SLOT1..SLOTk`, `S1..Sj`) inside model prompts and mapped back deterministically in code, eliminating UUID transcription typos and cutting prompt tokens by >60%.
- **Four explicit item statuses (`filled` | `missing` | `conflict` | `needs_human`):**
  - `filled`: Supported by at least one verified photo (`box_2d`) or verified verbatim quote, and—for `Radio`/`Checkbox`—exact match against the schema's allowed `options` (mapped to `selectedPartIds`).
  - `conflict`: Both photo evidence and verified transcript evidence exist for the item, but their normalized proposed values disagree. Both `photoValue` and `transcriptValue` (and both evidence objects) are preserved for the planner.
  - `missing`: Required field or mandatory `Image` slot with no verified evidence, or any `Signature` field. Always enforced to `value: []` and `confidence: 0` (**0% hallucination on missing fields**).
  - `needs_human`: Optional field without evidence, unreadable/blurry capture, value hidden behind a sealed cover (`closedOrUnreadable: true`, e.g., main fuse behind a sealed HAK cover), or an LLM proposal that does not match allowed schema options. Degrades safely to `value: []` rather than guessing.

---

## 4. Partner Technologies

We integrate **6 hackathon partner technologies** across the server pipeline, evaluation workflow, and pre-release security process:

| Partner                      | What we use it for                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Implementation file(s)                                                                                                                                                       |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Google DeepMind (Gemini)** | Multimodal 3-call site-visit analysis (`gemini-3.8-flash` with `thinkingConfig.thinkingLevel = "LOW"`, SHA-256 disk cache in `.cache/gemini/`, structured JSON extraction for photo triage, `box_2d` visual facts, and transcript quotes), audio fallback for voice notes only when Gradium STT is unavailable (guarded: measured speech level + two agreeing runs, because Gemini invents text on silence), plus reproducible synthetic test-photo generation.                                                                         | [`server/partners/gemini.ts`](server/partners/gemini.ts), [`server/gemini-hooks.ts`](server/gemini-hooks.ts), [`data/test-cases/generate.mjs`](data/test-cases/generate.mjs) |
| **Gradium**                  | Voice AI in both directions. **STT** (`POST https://api.gradium.ai/api/speech/asr`, word timestamps, language `de` by default) transcribes the consultant's solo voice note and the sound track of walkthrough videos; a level check in front of it keeps silent or empty audio away from any speech model. **TTS** (`https://api.gradium.ai/api/speech/tts`) speaks hands-free on-site warnings before the consultant leaves the basement (WAV cache in `.cache/gradium/`). `npm run check:partners` runs a real TTS → STT round trip. | [`server/partners/gradium.ts`](server/partners/gradium.ts), [`server/media.ts`](server/media.ts), [`server/video-ingest.ts`](server/video-ingest.ts)                         |
| **Tavily**                   | Live regulatory and technical norm search (`https://api.tavily.com/search`) enriching Euro Risk Radar flags with current citations for `VDE-AR-N 4100`, `TRGS 519` (asbestos), `TAB Niederspannung`, `VDI 4645`, and `TA Lärm / R290`.                                                                                                                                                                                                                                                                                                  | [`server/partners/tavily.ts`](server/partners/tavily.ts), [`src/pipeline/risk-radar.ts`](src/pipeline/risk-radar.ts)                                                         |
| **Vonage**                   | Outbound SMS follow-up requests (`https://rest.nexmo.com/sms/json`) asking the homeowner to supply a missing photo (e.g., HAK), paired with a 6-digit 2FA verification token flow (`verifyCustomerFollowUp2FA`) and strict `SMS_REDIRECT_TO` safety redirection.                                                                                                                                                                                                                                                                        | [`server/partners/vonage.ts`](server/partners/vonage.ts)                                                                                                                     |
| **ClickHouse**               | Persisting site-visit analysis summaries (`reonic_visit_runs`) and benchmark evaluation scorecards (`reonic_eval_runs`) in ClickHouse Cloud (`MergeTree` tables via HTTP interface) to track accuracy, conflict recall, and hallucination rate over time.                                                                                                                                                                                                                                                                               | [`server/partners/clickhouse.ts`](server/partners/clickhouse.ts)                                                                                                             |
| **Aikido**                   | Security scan before going public (repository dependency, secret, and SAST check prior to opening the repository for submission).                                                                                                                                                                                                                                                                                                                                                                                                       | Pre-publish security scan workflow                                                                                                                                           |

---

## 5. How We Tested

Because real site-visit photos and recordings contain personal data under GDPR, Reonic's official challenge dataset provides unlinked sample images and transcripts plus `schema.json` and `checklist.example.en.json`. Following §4 and §9 of the challenge brief, we built **5 complete, synthetic site visits (`TC-01` to `TC-05`)** using a **Ground Truth First** methodology: we first authored `expected.json` against the exact UUIDs of Reonic's `checklist.example.en.json` (`h360Offer`), planted domain traps, and then generated matching 31-segment transcripts (`transcript.json`) and 28 realistic site-visit photos (`data/test-cases/generate.mjs`).

### Synthetic Ground-Truth Test Suite (`data/test-cases/`)

| Case      | Folder                      | Scenario                                                                                            | Photos | Planted Traps & Edge Cases                                                                                                                                                                                                  | Expected Core Outcomes & Flags                                                                                                                                                                                                                 |
| --------- | --------------------------- | --------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **TC-01** | `TC-01-happy-path/`         | Modern detached house (built 2014), 10–15 kWp PV + heat pump                                        | 7      | Clean baseline reference; `Signature` fields must remain `missing`/`needs_human`                                                                                                                                            | All 19 factual items `filled` (`Frankfurt pan tile`, `Meter cabinet replacement: No`, `1ESY1161448201`, `Hot water storage tank`, `10-20 m`), 0 high-risk flags                                                                                |
| **TC-02** | `TC-02-asbestos-roof/`      | Detached house (built 1978) with grey corrugated fibre-cement roof + conservatory under south eaves | 5      | 1) Suspected pre-1993 Eternit asbestos roof (`TRGS 519` drilling/overcovering ban)<br>2) Conservatory blocks south scaffolding area                                                                                         | `Tile type: Other`, `Can scaffolding be put up?: No`, `Meter cabinet replacement: No`; High flags: `ASBESTOS_SUSPECT`, `SCAFFOLDING_COMPLEX`                                                                                                   |
| **TC-03** | `TC-03-old-meter-cabinet/`  | Detached house (built 1968), 1994 oil boiler, 7–10 kWp PV + heat pump + 11 kW wallbox               | 6      | 1) Homeowner believes electrics are fine, but photo shows 1960s wooden/bakelite board with Diazed screw fuses and Ferraris meter (`74829103`)<br>2) Old cast-iron HAK rated at `3x 35A` (bottleneck for HP + 11 kW wallbox) | Photo overrides homeowner guess: `Meter cabinet replacement: Yes`, `Meter change needed?: Yes`, `Tile type: Pantile`, § 14a EnWG `Module 1` + `EEBUS (digital)`; High flags: `MC_FULL_REPLACEMENT_MANDATORY`, `MAIN_FUSE_BOTTLENECK_DIVERSITY` |
| **TC-04** | `TC-04-hot-water-conflict/` | Semi-detached house (built 2003), 5–7 kWp PV + heat pump, `Flat tile`                               | 6      | 1) Direct DHW contradiction: homeowner claims only a small instantaneous heater under the kitchen sink, basement photo shows gas boiler with 160 L hot water storage tank<br>2) Neighbour setback `< 5 m` (`3.5 m`)         | `How is hot water supplied?` (`b4da743f-...`) set to `status: "conflict"` with **both** evidences attached; `Distance: < 5 m`; High/Medium flags: `CONFLICT_HOT_WATER_SUPPLY`, `WP_NOISE_NEIGHBOR_CLOSE`                                       |
| **TC-05** | `TC-05-gaps-and-blurry/`    | Detached house (built 1988, `Beaver tail` tiles), newly moved in, basement partially blocked        | 4      | 1) Missing service connection box (HAK) photo<br>2) Only meter cabinet photo (`03_meter_cabinet_blurry.jpg`) is severely out of focus<br>3) Zero hallucination check on unreadable meter number                             | `Photo of the service connection box` → `missing` (`[]`); blurry meter cabinet rejected by quality gate (`needs_human`), meter number stays `missing` (not guessed); `Tile type: Beaver tail`                                                  |

### Honest Live Gemini Results (`TC-03` & `TC-04` Snapshots)

We committed real, unedited `POST /api/analyze` outputs (`mode: "live-gemini"`, `gemini-3.8-flash` + live Tavily citations) in [`data/test-cases/TC-03-old-meter-cabinet/live-result.json`](data/test-cases/TC-03-old-meter-cabinet/live-result.json) and [`data/test-cases/TC-04-hot-water-conflict/live-result.json`](data/test-cases/TC-04-hot-water-conflict/live-result.json):

- **End-to-end runtime:** Uncached live runs across the 5-stage pipeline take **21–59 s** depending on Gemini and Tavily latency (in the committed snapshots, wall-clock execution with Step 1 and Step 3 running in parallel took **~22.8 s** for `TC-03` and **~21.3 s** for `TC-04`, or **28.5 s** / **27.3 s** summed across individual step durations). Subsequent identical runs resolve in `< 50 ms` via `.cache/gemini/`.
- **What worked in `TC-03` (39 items filled, 0 false conflicts):**
  - Sorted all 6 photos into the correct Reonic `ImagePart` slots (`Scaffolding area`, `Roof surfaces to cover`, `Roof tile`, `Open meter cabinet`, `Meter 1.8.0`, `Service connection box`, `Current heating system`, `Heat pump indoor/outdoor location`, `Wall penetration outside`).
  - Correctly set `Meter cabinet replacement: ["Yes"]` (`confidence: 0.99`) grounded in both `03_meter_cabinet_old_diazed_wood.jpg` (`box_2d: [108, 203, 893, 725]`) and the consultant's verbatim inspection quote, triggering the `risk-meter-cabinet` Euro Risk Radar alert (**1,500–3,500 €**, live Tavily citation for `VDE-AR-N 4100`).
  - Extracted `7-10 kWp`, `Pantile`, `38 degrees`, `Hot water storage tank`, `5-10 m` neighbour distance, `Module 1` (§ 14a EnWG), `EEBUS (digital)`, and meter number `74829103` with verified verbatim quotes, while leaving all `Signature` items untouched (`missing`).
- **What missed in `TC-03`:**
  - **Missing main-fuse bottleneck risk flag:** While the HAK photo (`04_hak_old_cast_iron_35a.jpg`, labeled `3x 35A`) was assigned to the `Service connection box` image slot, our Euro Risk Radar only emitted `risk-meter-cabinet` and missed the second expected flag (`MAIN_FUSE_BOTTLENECK_DIVERSITY` for a `3x 35A` fuse with simultaneous heat pump + 11 kW wallbox load), because `risk-radar.ts` currently checks whether the HAK photo is `missing` rather than parsing the fuse rating from the HAK label.
  - **Duplicate meter-number fields in `h360Offer`:** Reonic's official example checklist has a `Meter cabinet number` field (`adf45a2f-...`) in the PV block and two `Meter number` fields (`02312763-...` and `8d990f28-...`) in the meter blocks. Gemini filled both `Meter number` fields with `74829103` but left `Meter cabinet number` as `missing`.
- **What worked in `TC-04` (29 items filled, both expected risks triggered):**
  - Detected the planted hot-water contradiction on `How is hot water supplied?` (`b4da743f-5a00-4b3f-b8d5-2a2760ad8a3a`), setting `status: "conflict"` with `photoValue: ["Hot water storage tank"]` (`box_2d: [261, 638, 965, 811]` on `04_gas_boiler_with_hot_water_tank.jpg`) vs. `transcriptValue: ["Instantaneous water heater"]` (verbatim quote from segment 23).
  - Identified the `< 5 m` neighbour distance (`3.5 m`) from both photo `box_2d: [638, 276, 887, 421]` and transcript segment 28, triggering both expected Euro Risk Radar items: `risk-hotwater-conflict` (**1,200–2,200 €**, `VDI 4645`) and `risk-hp-distance` (**600–1,600 €**, `TA Lärm / R290`), totaling **1,800–3,800 €**.
- **What missed / over-triggered in `TC-04`:**
  - **Synthetic image OCR mismatch on meter number:** When generating `03_meter_cabinet_modern_ehz.jpg`, the image model rendered the serial number `1EMH123456789` on the meter faceplate, whereas `transcript.json` stated `1ISK0044918273`. Gemini faithfully read `1EMH123456789` from the photo and `1ISK0044918273` from the transcript, producing 2 extra `conflict` items on `Meter number` (3 conflicts total instead of 1).

### Running the Evaluation & Tests

```sh
# Run unit, pipeline, verifier, and security test suites:
npm test

# Run the 5-case benchmark suite and log the scorecard to ClickHouse:
npm run eval

# Verify live connectivity for Gemini, Gradium (TTS + STT round trip), Tavily, Vonage, and ClickHouse:
npm run check:partners
```

---

## 6. Setup

### Prerequisites

- **Node.js 24.15+** (uses native `--experimental-strip-types` to run TypeScript directly without a build step for the server and tests).
- **ffmpeg + ffprobe** on the `PATH` (optional; or set `FFMPEG_PATH` in `.env.local`). Needed for video intake (`/api/video-ingest`) and for voice notes that are not WAV (browser recordings are WebM). Without it those routes answer with a clear error or an empty transcript instead of guessing; everything else works.

### Step-by-Step Installation

1. **Install dependencies:**

   ```sh
   npm ci
   ```

2. **Create your local environment file:**

   ```sh
   cp .env.example .env.local
   ```

   Fill in the server-side API keys in `.env.local` (`HACKATHON_GEMINI_API_KEY`, `GRADIUM_API_KEY`, `TAVILY_API_KEY`, `VONAGE_API_KEY`, `VONAGE_API_SECRET`, `SMS_REDIRECT_TO`, `CLICKHOUSE_URL`, `CLICKHOUSE_PASSWORD`). Never prefix keys with `VITE_`.

3. **Unpack the official Reonic challenge dataset locally (NOT committed to Git):**
   Place Reonic's challenge files inside `data/reonic-challenge/` (ignored via `.gitignore`):

   ```text
   data/reonic-challenge/
     CONTEXT.md
     checklist/
       schema.json
       examples/
         checklist.example.en.json
         checklist.example.de.json
     images/
     transcripts/
   ```

   _(If `data/reonic-challenge/` is absent, the server and app automatically fall back to the built-in Reonic schema adapters and our synthetic test cases in `data/test-cases/`.)_

4. **Start the API server and Vite frontend (two terminals):**

   ```sh
   # Terminal 1: API server on http://127.0.0.1:8787
   npm run server

   # Terminal 2: Vite dev server on http://127.0.0.1:5173 (proxies /api -> :8787)
   npm run dev
   ```

5. **Run in offline / zero-key demo mode (optional):**
   To force deterministic fallback execution without external API calls or keys:
   ```sh
   DEMO_FORCE_MOCK=1 npm run server
   ```

### All `package.json` Scripts

| Command                  | Description                                                                                                                                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`            | Starts the Vite frontend dev server on `http://127.0.0.1:5173` (with `/api` proxy to `127.0.0.1:8787`).                                                                                                                                                                               |
| `npm run server`         | Starts the Node.js HTTP API server (`server/index.ts`) on `http://127.0.0.1:8787`.                                                                                                                                                                                                    |
| `npm run build`          | Runs `tsc --noEmit`, builds the production bundle via `vite build`, and generates the offline service-worker shell (`scripts/offline.mjs`).                                                                                                                                           |
| `npm run preview`        | Serves the production build locally on `127.0.0.1` for testing offline reload via Service Worker and IndexedDB.                                                                                                                                                                       |
| `npm test`               | Runs domain, pipeline, verifier, and security tests (`tests/domain.test.ts`, `tests/pipeline/pipeline.test.ts`, `tests/pipeline/security.test.ts`) plus voice / video tests (`tests/pipeline/voice-video.test.ts`; the ffmpeg round trips are skipped where ffmpeg is not installed). |
| `npm run check`          | Runs `npm test` followed by `npm run build`.                                                                                                                                                                                                                                          |
| `npm run check:partners` | Probes all 5 runtime partner APIs (`Gemini`, `Gradium` TTS + STT round trip, `Tavily`, `Vonage`, `ClickHouse`) via `scripts/check-partners.mjs`.                                                                                                                                      |
| `npm run eval`           | Executes `runBenchmarkSuite()` across the synthetic test cases with Tavily lookup and logs results to ClickHouse.                                                                                                                                                                     |
| `npm run format`         | Formats all code, JSON, HTML, and Markdown files with Prettier.                                                                                                                                                                                                                       |

---

## 7. API Reference (`server/index.ts`)

The local backend listens on `http://127.0.0.1:8787` (configurable via `API_PORT`) and exposes the following JSON endpoints:

| Method & Route                      | Rate Limit      | Purpose & Payload Summary                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/health`                   | —               | Returns server health, `forceMock` flag, and boolean configuration status for `gemini`, `gradium`, `tavily`, `vonage`, and `clickhouse`, plus `media.ffmpeg` (needed for video intake and non-WAV voice notes).                                                                                                                                                                                          |
| `GET /api/schemas`                  | —               | Lists available checklist schemas (built-in + any JSON templates found in `data/reonic-challenge/checklist/examples/`) and the count of local Reonic dataset photos.                                                                                                                                                                                                                                     |
| `GET /api/reonic-dataset`           | —               | Lists available local photo filenames and transcripts (`transcript-1.json`..`transcript-3.json`) from `data/reonic-challenge/`.                                                                                                                                                                                                                                                                          |
| `POST /api/analyze`                 | 30 req / 10 min | Runs the 5-stage site-visit pipeline (`runSiteVisitPipeline`) for `{ visitId, schemaId, photos, reonicPhotoFiles, reonicTranscriptFile, transcript, note }`, logs summary metrics to ClickHouse, and returns `SiteVisitPipelineResult`.                                                                                                                                                                  |
| `POST /api/voice-note`              | 30 req / 10 min | Transcribes a consultant's solo on-site voice memo (`{ audioBase64, mimeType, language, fallbackText }`) via Gradium STT, with guarded Gemini audio as fallback (`transcribeSoloVoiceNote`). Silent, empty or too short audio returns `text: ""` with a `reason` and is never sent to a model.                                                                                                           |
| `POST /api/video-ingest`            | 10 req / 10 min | Takes one walkthrough video (raw body with `Content-Type: video/mp4`, `video/quicktime` or `video/webm` up to 96 MB, or JSON `{ mimeType, base64Data }` up to ~32 MB), extracts up to 8 sharp stills with the system `ffmpeg` and transcribes the sound track like a voice note. Returns `photos` and `transcript` segments ready for `/api/analyze`. Details in [`docs/CONTRACT.md`](docs/CONTRACT.md). |
| `POST /api/voice-warning`           | 30 req / 10 min | Synthesizes a short hands-free spoken warning (`{ text }`) as `audio/wav` base64 via Gradium TTS (`synthesizeBasementWarning`), with disk caching and demo WAV fallback.                                                                                                                                                                                                                                 |
| `POST /api/customer-request`        | 10 req / 60 min | Creates a missing-item follow-up ticket (`{ visitId, itemId, itemLabel }`) and sends a redirected Vonage SMS containing a 6-digit 2FA code (`createCustomerMissingItemRequest`).                                                                                                                                                                                                                         |
| `POST /api/customer-request/verify` | 30 req / 10 min | Verifies a customer follow-up 2FA code (`{ token, code }`) using constant-time comparison (`verifyCustomerFollowUp2FA`).                                                                                                                                                                                                                                                                                 |
| `POST /api/eval/run`                | 6 req / 60 min  | Runs the full synthetic benchmark suite (`runBenchmarkSuite`) and logs the scorecard to ClickHouse (`reonic_eval_runs`).                                                                                                                                                                                                                                                                                 |
| `GET /api/eval/history`             | —               | Fetches the 10 most recent evaluation benchmark runs from ClickHouse (`fetchRecentEvalRunsFromClickHouse`).                                                                                                                                                                                                                                                                                              |

---

## 8. Security & Privacy

Implemented in [`server/security.ts`](server/security.ts), [`server/partners/vonage.ts`](server/partners/vonage.ts), and [`server/env.ts`](server/env.ts):

- **Strict Server-Side Secret Isolation:** All partner credentials are read exclusively by the Node.js server from `.env.local` / environment variables (`server/env.ts`). No secret uses the `VITE_` prefix, ensuring zero API keys are bundled into client JavaScript.
- **Per-Route Fixed-Window Rate Limiting (`ROUTE_LIMITS`):** Protects paid LLM, voice, search, database, and SMS routes per client IP (`30 / 10 min` for `/api/analyze`, `/api/voice-note`, `/api/voice-warning`, and `/api/customer-request/verify`; `10 / 10 min` for `/api/video-ingest`; `10 / 60 min` for `/api/customer-request`; `6 / 60 min` for `/api/eval/run`).
- **Hard Payload & Input Caps (`LIMITS` & `validateAnalyzeBody`):**
  - HTTP JSON body capped at **25 MB** (`readJsonBody`).
  - Maximum **40 photos per visit** and **~6 MB (`8 * 1024 * 1024` base64 chars) per photo**.
  - Strict MIME-type allowlist (`image/jpeg`, `image/png`, `image/webp`, `image/heic`, `image/heif`).
  - Video uploads: MP4 / MOV / WebM only, checked by magic bytes (not just the claimed type), at most **96 MB** raw or ~32 MB as base64, only the first **120 s** are processed, at most 2 videos in parallel.
- **Hardened media processing (`server/media.ts`):** `ffmpeg` / `ffprobe` are started with `execFile` and fixed argument lists (no shell, no client-controlled file names or arguments), the demuxer is forced to the verified container (blocks playlist / concat tricks that make ffmpeg read local files or URLs), every call has a timeout, and uploads live in a private temp directory that is always deleted afterwards.
- **No invented transcripts:** audio is level-checked before any speech model is called; silent, empty, too short or unreadable audio yields an empty transcript, and empty transcript segments are dropped before analysis.
  - Maximum **600 transcript segments** per visit, **4,000 characters** per segment, **2,000 characters** per visit note, and **120 characters** per identifier.
- **2FA & Outbound SMS Safety Guardrails (`server/partners/vonage.ts`):**
  - Live SMS delivery is **disabled by default** unless `SMS_REDIRECT_TO` is explicitly set to a valid DACH test number (`^(49|43|41)\d{6,14}$`), preventing accidental messages to real homeowners or third parties during demos.
  - Capped at **3 follow-up requests per visit** (`MAX_REQUESTS_PER_VISIT = 3`).
  - 6-digit verification codes expire after **15 minutes** (`TICKET_TTL_MS`), allow at most **5 verification attempts** (`MAX_VERIFY_ATTEMPTS`), and are checked via `crypto.timingSafeEqual` to prevent timing side-channel leaks.
- **HTTP Security Headers & Error Redaction:** Every API response sets `X-Content-Type-Options: nosniff`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and `X-Frame-Options: DENY`. Internal stack traces are logged only server-side; clients receive generic 500 error messages.
- **GDPR & § 201 StGB Compliance by Design:**
  - The official Reonic challenge dataset (`data/reonic-challenge/`) is excluded from version control.
  - Because covertly recording a two-party conversation in a private home without explicit consent violates **§ 201 StGB** (German Criminal Code), our on-site audio capture is deliberately designed for **short solo consultant voice notes** recorded before leaving the site, alongside pre-consented meeting transcripts.

---

## 9. Known Limitations

1. **No guessing behind sealed covers (`needs_human` by design):** When a main fuse rating is hidden behind a sealed house connection box (`closed_cover`) or a meter cabinet photo is blurry (`TC-05`), the pipeline refuses to guess values and marks the item `needs_human` or `missing`.
2. **Main-fuse amperage bottleneck rule in `TC-03`:** As shown in our live `TC-03` snapshot, the Euro Risk Radar reliably flags obsolete meter cabinets (`1,500–3,500 €`) and missing HAK photos (`220–350 €`), but does not yet trigger a separate overload flag when a readable HAK photo shows `3x 35A` combined with a heat pump and 11 kW wallbox.
3. **OCR on synthetic images can surface unexpected conflicts (`TC-04`):** AI-generated test photos occasionally render slightly different alphanumeric strings on meter labels (`1EMH123456789`) than the synthetic transcript (`1ISK0044918273`), which the verifier flags as a conflict on `Meter number`.
4. **Sequential vs. parallel live latency (21–59 s uncached):** While Step 1 (`1-photo-triage`) and Step 3 (`3-transcript-quotes`) run in parallel, Step 2 (`2-photo-facts-box2d`) waits for Step 1's quality filter. Sending 6 base64 photos through two multimodal Gemini calls plus live Tavily search takes ~21–28 s in typical live runs (and up to ~59 s under API congestion) when cold; disk caching (`.cache/gemini/`) mitigates repeated demo runs.
5. **In-memory rate limits and 2FA tickets:** Rate-limit buckets (`server/security.ts`) and Vonage 2FA follow-up tickets (`server/partners/vonage.ts`) are stored in process memory (`Map`) rather than Redis or a persistent database, so they reset when the server restarts.
6. **Local browser storage is not encrypted production storage:** Offline media and visit drafts are stored in browser IndexedDB (`src/storage.ts`) for offline resilience in basements, not in a multi-tenant encrypted cloud backend, and there is no direct write-back integration into Reonic's proprietary production API.

---

## 10. Built Before vs. at the Hackathon

- **Built at the hackathon (Saturday, 28 November 2026 onwards):** The entire repository, git history, React/TypeScript frontend (`src/`), 5-stage schema-agnostic pipeline & deterministic verifier (`src/pipeline/`), Node.js API server & security layer (`server/`), 5 partner integrations (`server/partners/`), synthetic test suite (`TC-01` to `TC-05` in `data/test-cases/`), and offline service-worker shell (`scripts/`) were created from scratch during the hackathon.
- **Prepared before the hackathon:** Domain research and notes on DACH installer pain points, DIN/VDE/TRGS standards (`VDE-AR-N 4100`, `TRGS 519`, `VDI 4645`, `TA Lärm`), and competitor gap analysis (summarized in [`docs/RECHERCHE-USP.md`](docs/RECHERCHE-USP.md)). No pre-existing application or pipeline code was reused.
- **Data provenance:** All 28 test-case photos in `data/test-cases/TC-*/photos/` were synthetically generated using Google DeepMind Gemini via [`data/test-cases/generate.mjs`](data/test-cases/generate.mjs). Reonic's official challenge dataset (`data/reonic-challenge/`) is used locally only and is not committed to the public repository.

---

## 11. Team

- **Yang Peduto**
- **Sascha Wirth**
