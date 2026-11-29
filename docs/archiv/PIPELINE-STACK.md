# 31 · Open-Source-Bausteine für Pipeline, Grounding & Eval (TypeScript / Node / Gemini)

_Stand: 28.11.2026 · Ziel: Minimale, produktionsreife OSS-Kombination für den **Site Visit Copilot** (TypeScript, Node-Server, Gemini Tier-3-Key, 20 h Bauzeit)._

---

## 1. Extraktion mit Quellenbeleg & Struktur-Zwang

| Name                                            | Link                                                                                                                                    | Stars / Stand                                     | Lizenz     | Passt wegen                                                                             | Risiko                                                                                                                                       |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **Zod** (`zod`)                                 | [colinhacks/zod](https://github.com/colinhacks/zod)                                                                                     | ~40k+ · aktiv (v4)                                | MIT        | De-facto-TS-Standard; `z.toJSONSchema()` direkt für Gemini `responseJsonSchema` nutzbar | Sehr geringe Bundle-/Runtime-Risiken                                                                                                         |
| **Vercel AI SDK** (`ai` + `@ai-sdk/google`)     | [vercel/ai](https://github.com/vercel/ai)                                                                                               | ~28,3k · aktiv                                    | Apache-2.0 | `generateObject()` + Zod-Validierung out-of-the-box                                     | Zusätzliche Abstraktionsschicht über `@google/genai` (Gemini-4-spezifische Felder wie `media_resolution` / `thinking_level` teils verzögert) |
| **BAML**                                        | [BoundaryML/baml](https://github.com/BoundaryML/baml)                                                                                   | ~9,4k · aktiv                                     | Apache-2.0 | Generiert typsichere TS-Clients, starkes Schema-Aligned Parsing                         | Eigene `.baml`-DSL + Compiler-Schritt nötig (Overhead im 20h-Hackathon)                                                                      |
| **Instructor-js** (`@instructor-ai/instructor`) | [instructor-ai/instructor](https://github.com/instructor-ai/instructor)                                                                 | ~20k+ (Hauptrepo) · aktiv                         | MIT        | Auto-Retries bei Zod-Fehlern                                                            | Primär OpenAI-first; Gemini-Integration dünner als natives `@google/genai`                                                                   |
| **Google LangExtract** (Python + TS-Ports)      | [google/langextract](https://github.com/google/langextract) · [divinci-ai/langextract-ts](https://github.com/divinci-ai/langextract-ts) | Python-Original offiziell; TS nur Community-Ports | Apache-2.0 | Exaktes Character-Offset-Grounding im Text als Architektur-Vorbild                      | **Kein offizieller TS-Port**; Community-Ports unreif → Logik (`exact_quote` + `segment.text.includes()`) lieber selbst in 20 Zeilen TS bauen |
| **Outlines**                                    | [dottxt-ai/outlines](https://github.com/dottxt-ai/outlines)                                                                             | ~10k+ · Python                                    | Apache-2.0 | Logit-Masking für lokale Modelle                                                        | Nur Python / lokale Weights, nicht für Gemini API                                                                                            |

**Fazit Kategorie 1:** Natives **`@google/genai` + `zod` (`z.toJSONSchema()`)** schlägt Abstraktions-Wrapper, weil wir direkten Zugriff auf `responseJsonSchema`, `box_2d`, `media_resolution` und `thinking_level` brauchen.

---

## 2. Gemini-SDK, Parallelität & Retry

| Name                | Link                                                            | Stars / Stand                  | Lizenz     | Passt wegen                                                                                                                  | Risiko                                                             |
| ------------------- | --------------------------------------------------------------- | ------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| **`@google/genai`** | [googleapis/js-genai](https://github.com/googleapis/js-genai)   | Offizielles Google-SDK · aktiv | Apache-2.0 | Einziges aktuelles TS-SDK für Gemini 3.5 / 4 (`responseJsonSchema`, `thinking_config`, `media_resolution`, Implicit Caching) | Altes `@google/generative-ai` ist deprecated — **nicht** verwenden |
| **`p-limit`**       | [sindresorhus/p-limit](https://github.com/sindresorhus/p-limit) | ~2,9k · stabil                 | MIT        | Begrenzt `Promise.all` auf Concurrency 8–10 für Tier-3-Key (25 Fotos parallel)                                               | ESM-only (in modernem Node/TS kein Problem)                        |
| **`p-retry`**       | [sindresorhus/p-retry](https://github.com/sindresorhus/p-retry) | ~1,0k · stabil                 | MIT        | Exponentieller Backoff bei 429/503-Spikes                                                                                    | ESM-only                                                           |

---

## 3. Bildqualität lokal im Browser (Stufe 0)

| Name                                                         | Link                                                    | Stars / Stand   | Lizenz     | Passt wegen                                                                                       | Risiko                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------- | --------------- | ---------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **Eigenes Canvas-2D-Laplacian + Helligkeit** (~30 Zeilen TS) | —                                                       | Zero-Dependency | —          | Rechnet Schärfe (Laplace-Varianz) & Unter-/Überbelichtung in `<20 ms` pro Bild ohne WASM-Download | Kein fertiges Paket, aber trivial & deterministisch        |
| **OpenCV.js** (`@techstark/opencv-js`)                       | [opencv/opencv](https://github.com/opencv/opencv)       | ~80k+ (Core)    | Apache-2.0 | Volle CV-Pipeline inkl. `Laplacian`                                                               | ~8–10 MB WASM-Payload im Browser — Overkill für Blur-Check |
| **BlurHash** (`blurhash`)                                    | [woltapp/blurhash](https://github.com/woltapp/blurhash) | ~17,1k · stabil | MIT        | Kompakter Platzhalter-String für UI-Thumbnails während Upload                                     | Misst **keine** Bildschärfe, nur für UI-Preview            |

---

## 4. Schema-gesteuertes Formular-Rendering

| Name                               | Link                                                                                  | Stars / Stand  | Lizenz     | Passt wegen                        | Risiko                                                                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------- | -------------- | ---------- | ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| **react-jsonschema-form (RJSF)**   | [rjsf-team/react-jsonschema-form](https://github.com/rjsf-team/react-jsonschema-form) | ~15,9k · aktiv | Apache-2.0 | Standard für JSON-Schema-Formulare | Passt **nicht** direkt zu Reonics `Block → Segment → Item` mit `conditionalAction` (`partFilled`) & Split-View-Evidence-Badges |
| **JSON Forms** (`@jsonforms/core`) | [eclipsesource/jsonforms](https://github.com/eclipsesource/jsonforms)                 | ~2,8k · aktiv  | MIT        | Trennt Daten- und UI-Schema        | Ebenfalls auf generisches JSON-Schema ausgelegt, nicht auf `Checklist` aus `checklist.types.ts`                                |
| **uniforms**                       | [vazco/uniforms](https://github.com/vazco/uniforms)                                   | ~2,1k · aktiv  | MIT        | Unterstützt Zod direkt             | Gleiches Mismatch zu Reonics `ImageItem`/`SignatureItem`/`conditionalAction`                                                   |

**Fazit Kategorie 4:** Für Reonics `Checklist`-Typen (`Checkbox`, `Radio`, `Image`, `Freetext`, `Signature`, `conditionalAction`) ist ein **eigener schlanker React-Renderer** (~150 Zeilen, direkt auf `checklist.types.ts` typisiert) schneller und sauberer als RJSF/JSON Forms.

---

## 5. Eval-Frameworks (in 2 h für Feldtyp-Metriken einsetzbar)

| Name                       | Link                                                                    | Stars / Stand                   | Lizenz     | Passt wegen                                                                                                                  | Risiko                                                                                     |
| -------------------------- | ----------------------------------------------------------------------- | ------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Promptfoo**              | [promptfoo/promptfoo](https://github.com/promptfoo/promptfoo)           | Sehr verbreitet · TS/Node-nativ | MIT        | `promptfooconfig.ts`, `is-json`, Custom-TS-Assertions für `Radio` Exact-Match, `Checkbox` F1, `Hazard Recall`, lokale Web-UI | Multimodale Foto+Transkript-Fixtures müssen als Custom Provider/Testcase angebunden werden |
| **Braintrust `autoevals`** | [braintrustdata/autoevals](https://github.com/braintrustdata/autoevals) | ~1,1k · aktiv                   | MIT        | Schlanke JS/TS-Scoring-Funktionen (`Factuality`, `JsonDiff`)                                                                 | Fokus auf Text/RAG, keine Checklisten-Feldtypen                                            |
| **Langfuse**               | [langfuse/langfuse](https://github.com/langfuse/langfuse)               | ~37,7k · aktiv                  | MIT (Core) | Starkes Tracing für 5-Stufen-Pipeline (self-host via Docker)                                                                 | Für 20h-Hackathon meist mehr Setup-Aufwand als Promptfoo + ClickHouse                      |
| **DeepEval**               | [confident-ai/deepeval](https://github.com/confident-ai/deepeval)       | ~19,5k · aktiv                  | Apache-2.0 | Gute LLM-as-a-Judge-Metriken                                                                                                 | **Python-only** (passt nicht zum TS/Node-Stack)                                            |

---

## 6. Speech-to-Text-Fallbacks & Queue/Workflow

| Name                                              | Link                                                                          | Stars / Stand            | Lizenz     | Passt wegen                                                                                               | Risiko                                                     |
| ------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------ | ---------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **Transformers.js** (`@huggingface/transformers`) | [huggingface/transformers.js](https://github.com/huggingface/transformers.js) | ~2,1k (Examples) · aktiv | Apache-2.0 | Whisper-Modelle lokal im Browser mit **WebGPU** — bester Offline-/Fallback-Ersatz, falls Gradium STT hakt | Initialer Modell-Download (~40–150 MB)                     |
| **Web Speech API** (`SpeechRecognition`)          | Browser-Standard                                                              | Nativ in Chrome/Edge     | —          | Zero-Dependency Live-Diktat-Fallback                                                                      | Nur Online (Google-Server), kein Diarization/Speaker-Split |
| **whisper.cpp**                                   | [ggerganov/whisper.cpp](https://github.com/ggerganov/whisper.cpp)             | ~60k+ · aktiv            | MIT        | Extrem schnell nativ/WASM                                                                                 | Komplexeres WASM/Emscripten-Setup als Transformers.js      |
| **`p-limit` / `p-queue`**                         | [sindresorhus/p-queue](https://github.com/sindresorhus/p-queue)               | ~2,9k · stabil           | MIT        | In-Memory-Queue für Node-Server (ohne Redis)                                                              | Kein Persistenz-Backend (für Hackathon ausreichend)        |

---

## 7. Fertige OSS-Projekte als Architektur-Vorbild

| Name              | Link                                                                  | Stars / Stand      | Lizenz                   | Passt wegen                                                                  | Risiko                                                     |
| ----------------- | --------------------------------------------------------------------- | ------------------ | ------------------------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------- |
| **Docling** (IBM) | [docling-project/docling](https://github.com/docling-project/docling) | ~61,3k · aktiv     | MIT                      | Vorbild für sauberes Layout- & Block-Chunking                                | Python-Toolkit, Fokus auf PDF/Office statt Baustellenfotos |
| **Zerox**         | [getomni-ai/zerox](https://github.com/getomni-ai/zerox)               | ~12,3k · aktiv     | MIT                      | Schlankes VLM-Pattern (Seiten → Bilder → parallele LLM-Extraktion → JSON/MD) | Kein Cross-Modal-Abgleich Foto ↔ Transkript                |
| **Unstract**      | [Zipstack/unstract](https://github.com/Zipstack/unstract)             | Verbreitet · aktiv | Open Source              | Prompt-Studio-Idee & ETL-Strukturierung                                      | Schwere Plattform (Docker/Python), nichts für 20h-Einbau   |
| **Sparrow**       | [katanaml/sparrow](https://github.com/katanaml/sparrow)               | Kleinere Repos     | Apache-2.0 / MIT / GPLv3 | VLM-Extraktions-Beispiele                                                    | Fragmentierte Repos/Lizenzen                               |

---

## Empfohlene Kombination (für 20 h Bauzeit)

**Kern-Stack:** `@google/genai` + `zod` + `p-limit` + `p-retry` (Pipeline), **eigener Canvas-Blur-Check** (Stufe 0), **eigener React-Renderer** auf `checklist.types.ts` (UI), **`promptfoo`** (oder schlanker TS-Runner) für die 8 Testfälle, **`@huggingface/transformers`** als optionaler Whisper-WebGPU-Fallback zu Gradium.

```bash
npm i @google/genai zod p-limit p-retry
npm i -D promptfoo
# Optional (nur falls Gradium-Fallback im Browser nötig):
npm i @huggingface/transformers
```

### Code-Skizze 1: Zod-Schema → Gemini `responseJsonSchema` (Stufe 2 mit `box_2d`)

```ts
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

const VisionFactsSchema = z.object({
  facts: z.array(
    z.object({
      attribute: z.string(),
      value: z.string(),
      visibility: z.enum(['clear', 'partial', 'occluded']),
      box_2d: z.array(z.number().int().min(0).max(1000)).length(4),
      hazard: z.enum(['none', 'asbestos_suspect', 'old_meter_cabinet', 'narrow_access']),
    }),
  ),
});

const res = await ai.models.generateContent({
  model: 'gemini-4-hydrogen',
  contents: [imagePart, { text: 'Extrahiere nur visuell belegbare Fakten...' }],
  config: {
    responseMimeType: 'application/json',
    responseJsonSchema: z.toJSONSchema(VisionFactsSchema),
    thinkingConfig: { thinkingLevel: 'low' },
  },
});
const parsed = VisionFactsSchema.parse(JSON.parse(res.text!));
```

### Code-Skizze 2: Deterministischer Zitat-Substring-Guard (Stufe 5)

```ts
type Segment = { id: string; text: string };
type Claim = { segment_id: string; exact_quote: string; claimed_value: string };

export function verifyQuote(claim: Claim, segments: Segment[]) {
  const seg = segments.find((s) => s.id === claim.segment_id);
  const ok = Boolean(seg && seg.text.toLowerCase().includes(claim.exact_quote.toLowerCase()));
  return {
    ...claim,
    verified: ok,
    confidence: ok ? 0.84 : 0.0,
    status: ok ? 'filled' : 'needs_human',
  };
}
```

### Code-Skizze 3: Kompakter Feldtyp-Eval-Runner (TC-01..TC-08)

```ts
export function scoreChecklist(pred: Record<string, string[]>, truth: Record<string, string[]>) {
  let exact = 0,
    total = 0,
    hazardHits = 0,
    hazardTotal = 0;
  for (const [id, expected] of Object.entries(truth)) {
    const got = pred[id] ?? [];
    total++;
    if (JSON.stringify([...got].sort()) === JSON.stringify([...expected].sort())) exact++;
    if (id.startsWith('hazard_')) {
      hazardTotal++;
      if (expected.every((v) => got.includes(v))) hazardHits++;
    }
  }
  return { exactMatch: exact / total, hazardRecall: hazardTotal ? hazardHits / hazardTotal : 1 };
}
```
