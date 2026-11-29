# APHAN — Site Visit Copilot for Reonic (Pitch Deck)

**Event:** Big Berlin Hack 2026 · **Track:** Reonic — _Site Visit Copilot_  
**Team:** Yang Peduto & Sascha Wirth (`yangpeduto/APHAN_Reonic`)  
**Format:** 8 slides (English) — supports both the **2-minute preliminary demo** and the **5-minute finals pitch** (`CONTEXT.md` §11).

> **Fact-Check Policy:** Every industry figure below comes from a verified primary source (checked 28.11.2026). Internal ROI projections are explicitly tagged `[Assumption]`. No Reonic original challenge data (`data/reonic-challenge/`) appears in slides or video.

---

## Slide 1 · Title — APHAN: Site Visit Copilot for Reonic

**Headline:** From messy basement visits to evidence-grounded Reonic checklists — zero guessing, zero surprise stops.

- **One-line pitch:** APHAN turns unsorted site-visit photos, handheld walkthrough videos, and customer conversations into any completed Reonic checklist — flagging contradictions across photos and speech, quantifying technical blockers in euros, and closing missing-photo gaps before a second visit is needed.
- **Visual:** Clean hero screenshots of the integrated Studio UI showing live conflict resolution (`docs/screenshots/tc04-conflict-side-by-side.png`) and tight `box_2d` evidence + Euro Risk Radar (`docs/screenshots/tc03-evidence-and-risk-radar.png`).
- **Footer:** Big Berlin Hack 2026 · Reonic Track · Built with Gemini, Gradium, Tavily, Vonage, ClickHouse & Aikido.

---

## Slide 2 · The Problem — Skilled Time Is the Bottleneck

**Headline:** Demand isn't slowing the energy transition. Missed site-visit details and technician rework are.

| Verified Fact (Primary Source, 2026)                                                                                                                      | Why It Hurts Every Installer                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **65,301 unfilled positions** across **49,113** German electrical firms _(ZVEH, Jan. 2026)_                                                               | Every hour spent sorting photos or driving back to a basement is an hour lost on installs. |
| **110 technician hours** per heat-pump retrofit vs. 36 h gas — **> 24 h** on coordination, driving & cleanup _(ZVSHK / Fraunhofer WESPE, 2026)_           | Over a fifth of project labor disappears into admin, alignment, and repeat trips.          |
| **€2,966 median** meter-cabinet upgrade cost _(n = 34 itemized)_ — **missing in 46% (73 of 160)** real heat-pump quotes _(Verbraucherzentrale RLP, 2026)_ | Overlooked 1960s screw-fuse panels turn quoted jobs into margin-killing change orders.     |
| **Strict mounting/overcovering ban** on pre-1993 asbestos-cement roofs _(§ 11 Abs. 3 GefStoffV / TRGS 519)_                                               | Discovering corrugated Eternit on installation day triggers an immediate legal stop.       |

**Market gap:** Existing tools either store photos without checking the conversation (CompanyCam, SiteCapture) or transcribe voice notes without grounding answers in typed checklist schemas (HERO, ToolTime) — none catch cross-source contradictions across arbitrary Reonic templates.

---

## Slide 3 · The Solution — All 4 Reonic Acts in One Workflow

**Headline:** Built for dark basements, strict German privacy law, and real office planners.

1. **Act 1 · Guided On-Site Capture (Offline-First):**
   - Guided mobile camera with **live camera feedback** (`POST /api/live-frame`: 6 component SVG stencils, video QR-flash check-off, strict green ✓ / red ✕ photo verify) + 100% offline blur/darkness gating in basements.
   - Accepts pre-consented transcripts (as Reonic installers already record them), solo on-site consultant voice notes (§ 201 StGB-compliant), or handheld walkthrough videos (`POST /api/video-ingest`).
   - Hands-free Gradium German TTS (`Anton`) warns the advisor before leaving if a mandatory photo (e.g., HAK) is missing.
2. **Act 2 · Schema-Agnostic Auto-Fill with Exact Evidence:**
   - Parses any Reonic checklist JSON dynamically (`Radio`, `Checkbox`, `Freetext`, `Image`, `Signature`, `conditionalAction`) — **zero hardcoded field UUIDs**.
   - Every filled value links to a tight component `box_2d` (with `> 76%` whole-image guard) and/or a character-for-character verified transcript quote.
3. **Act 3 · Gaps, 4-Class Conflicts & Euro Risk Radar:**
   - Planner filters to _Action Needed_ (`conflict`, `missing`, `needs_human`), resolves conflicts in one click (`humanEdited: true` survives re-runs), and triggers a 1-click 2FA Vonage SMS request to close missing homeowner photos.
4. **Act 4 · Ground-Truth Evaluation & Schema Switch:**
   - 9 synthetic ground-truth visits (`TC-01`–`TC-09`) + ClickHouse SQL analytics (`GET /api/analytics/summary`) + live schema switching (PV/Heat Pump → Wallbox).

---

## Slide 4 · Architecture — 5-Stage Pipeline & 4-Class Inconsistency Engine

**Headline:** LLMs propose. Deterministic TypeScript verifies — never guesses.

```text
Photos / Video Stills + Transcript + Any Reonic Schema
   ├── [Parallel] Steps 1+2 · Gemini 3.8 Flash Vision (Slot Triage + Tight box_2d + Hazard Tags)
   └── [Parallel] Step 3    · Gemini 3.8 Flash Transcript (Verbatim Quote Extraction)
            │
            ▼
   Step 4 · Deterministic Verifier (src/pipeline/verifier.ts)
     • Verbatim substring check (verifyQuoteIsVerbatim) — paraphrased quotes stripped
     • Tight box_2d guard (> 76% frame area → wholeImage, never fake boxes)
     • 4 Inconsistency Classes: photo↔photo · transcript↔transcript · photo↔transcript (incl. Freetext) · cross-field
     • Strict status resolution: filled | conflict | missing (0% hallucination) | needs_human (sealed covers, signatures)
            │
            ▼
   Step 5 · 18-Rule Euro Risk Radar + Parallel Live Tavily Norm Lookup
     • VDE-AR-N 4100 · § 14a EnWG · TRGS 519 · TAB Niederspannung · VDI 4645 · TA Lärm
```

- **Why short aliases matter:** Mapping 36-char Reonic UUIDs to `P1..Pn` / `F1..Fm` / `S1..Sj` inside prompts eliminates UUID hallucination and cuts prompt tokens by **> 60%**.
- **Guided camera separation:** `POST /api/live-frame` (`thinkingLevel: MINIMAL`) checks usability & subject match only — it never fills checklist fields directly.

---

## Slide 5 · Partner Stack — 6 Integrated Hackathon Partners

**Headline:** Every partner solves a concrete installer job — zero bolt-ons.

| Partner                      | Production Role in APHAN                                                                                                                |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Google DeepMind (Gemini)** | Parallel multimodal extraction (`gemini-3.8-flash`), fast live camera feedback (`/api/live-frame`), 46 synthetic test photos            |
| **Gradium**                  | Parallel-chunk German STT (with silence gate) for voice notes & walkthrough videos + German TTS (`Anton`) basement warnings             |
| **Tavily**                   | Parallel live norm & regulation citations (`VDE-AR-N 4100`, `TRGS 519`, `§ 14a EnWG`, `TA Lärm`) on Euro Risk Radar flags               |
| **Vonage**                   | 1-click homeowner SMS follow-up with 6-digit single-use 2FA (`timingSafeEqual`, `SMS_REDIRECT_TO`) + JPEG sharpness check on upload     |
| **ClickHouse**               | Visit telemetry (`reonic_visit_runs`), benchmark history (`reonic_eval_runs`) & live SQL analytics (`/api/analytics/summary`)           |
| **Aikido Security**          | **Repo scan 0 / 0 / 0 / 0** (from 0/0/10/1 + 27 AI findings) — all fixed in code, none ignored _(insert post-public report screenshot)_ |

---

## Slide 6 · How We Know It Works — 9 Ground-Truth Cases & Honest Limits

**Headline:** Ground Truth First: 9 synthetic visits, 46 photos, 171 scored fields — measured end-to-end.

### Benchmark Results (`TC-01`–`TC-09`, Reonic `h360Offer` Schema, Re-measured 29.11.2026)

| Metric                                   | Deterministic (`eval:deterministic`) | Live Gemini (`--no-cache`, `gemini-3.8-flash`) |
| ---------------------------------------- | ------------------------------------ | ---------------------------------------------- |
| **Field accuracy (171 fields)**          | **100.0%** (`171 / 171`)             | **98.8%** (`169 / 171`)                        |
| **Risk flag recall (21 expected flags)** | **100.0%** (`21 / 21`)               | **100.0%** (`21 / 21`)                         |
| **Conflict recall (10 planted traps)**   | **100.0%** (`10 / 10`)               | **100.0%** (`10 / 10`)                         |
| **Hallucination on missing fields**      | **0.0%**                             | **0.0%**                                       |

- **Coverage across edge cases:** Happy path (`TC-01`), pre-1993 asbestos + conservatory (`TC-02`), 1960s Diazed board + `3x 35A` HAK (`TC-03`), hot-water photo vs. speech conflict (`TC-04`), missing HAK + blurry photo (`TC-05`), 4-field `transcript-vs-transcript` contradictions (`TC-06`), 3-field `photo-vs-photo` contradictions (`TC-07`), solar-thermal + balcony PV `2.8.0` cross-field + narrow cellar `62×178 cm` (`TC-08`), dark cellar + sealed HAK + `"Not sure"` (`TC-09`).
- **End-to-end tests:** **141 passing, 1 skipped** (Windows symlink test; passes in Linux CI) with & without local Reonic data; 30 s handheld moving walkthrough video processed in **19.1 s** end-to-end.

### Honest Limitations (By Design & Current Scope)

1. **Never guesses behind sealed covers or dark/blurry shots:** Sealed HAK (`TC-09`), blurry meter cabinets (`TC-05`), and all `Signature` items intentionally stay `needs_human` / `missing`.
2. **Cold uncached latency (~7–16 s per visit; ~19 s for 30 s video):** SHA-256 disk caching drops repeat runs to `< 50 ms`; production would stream progressive field updates.
3. **EUR risk bands are configurable DACH orientation ranges:** Anchored to VZ RLP 2026 (€2,966 median) for meter cabinets; installers customize ranges to their own ERP/pricing tables.
4. **JSON export, no Reonic production write-back yet:** Ready to bind directly to Reonic's internal checklist write API via `docs/CONTRACT.md`.

---

## Slide 7 · Impact for Reonic — Scaling Skilled Capacity Across 4,500+ Installers

**Headline:** One hour saved per visit compounds across Germany's fastest-growing installer platform.

- **Verified Market Context (2025–2026):** Germany added **299,000 heating heat pumps (+55% YoY, BWP)** and **16.4–17.6 GWp solar (BNetzA / BSW-Solar)** in 2025. Backed by a **€13M Series A**, Reonic already powers **> 4,500 installer customers across 13 markets**.

### Conservative Per-Advisor Annual Model _(explicitly marked `[Assumption]`)_

Assuming **200 site visits/year** (50 built systems at 25% close rate) and an internal specialist rate of **€80/h**:

| Value Lever                                       | Transparent Calculation (`[Assumption]`)               | Time Reclaimed / Yr | Value / Yr   |
| ------------------------------------------------- | ------------------------------------------------------ | ------------------- | ------------ |
| **1. Faster post-visit checklist review**         | 200 visits × 35 min saved (45 min → 10 min) × €80/h    | **~117 h**          | **€9,330**   |
| **2. Prevented repeat site visits (Vonage loop)** | 15 avoided repeat trips × 2.5 h × €80/h                | **~38 h**           | **€3,000**   |
| **3. Prevented margin shocks (meter / asbestos)** | 1.5 caught surprises × €1,500 (½ VZ RLP €2,966 median) | _(protects crews)_  | **€2,250**   |
| **Total per full-time advisor / year**            | **Sum of levers 1–3**                                  | **~155 h** (~4 wks) | **~€14,500** |

> **Reonic-level leverage:** Even **1 advisor per Reonic customer** across **4,500+ installers** represents nearly **700,000 reclaimed skilled hours every year** — directly expanding installation throughput without hiring a single extra technician.

---

## Slide 8 · Security, Provenance & Next Steps

**Headline:** Built from scratch at Big Berlin Hack 2026 — hardened for real customer data.

- **Security by design (`server/security.ts`):** **Aikido repo scan 0/0/0/0 — every finding fixed in code, none ignored.** Launch-secret + `HttpOnly; SameSite=Strict` session auth on every `/api/*` route, per-session rate limits and SMS quotas, zero `VITE_*` secrets, strict server-side key isolation, prototype-pollution-safe JSON parsing, magic-byte media validation, `execFile`-only `ffmpeg` (zero shell), `crypto.timingSafeEqual` 2FA, and `0` secrets across the entire Git history (`npm audit --omit=dev`: 0 vulnerabilities).
- **Privacy & Compliance:** `data/reonic-challenge/` is gitignored and CI-enforced; on-site audio defaults to pre-consented transcripts and solo advisor notes (§ 201 StGB).
- **Production path inside Reonic:**
  1. Connect `POST /api/analyze` output directly to Reonic's checklist persistence API & mobile app.
  2. Sync installer-specific Euro Risk Radar ranges from Reonic's ERP/offer catalog.
  3. Feed ClickHouse planner-override telemetry (`humanEdited: true`) into continuous prompt & rule calibration.

**Thank you — Questions?**  
Repo: [`github.com/yangpeduto/APHAN_Reonic`](https://github.com/yangpeduto/APHAN_Reonic) · Demo Video: [youtu.be/_U6mYYKr9IU](https://youtu.be/_U6mYYKr9IU)
