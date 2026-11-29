# Daten- & API-Vertrag — APHAN Reonic (Stand 28.11.2026)

> **Status:** Produktiv umgesetzt in [`src/domain.ts`](../src/domain.ts), [`src/pipeline/types.ts`](../src/pipeline/types.ts), [`src/pipeline/client.ts`](../src/pipeline/client.ts) und [`server/index.ts`](../server/index.ts). Reonics Originalschema (`checklist.example.en.json`) wird über [`server/reonic-loader.ts`](../server/reonic-loader.ts) dynamisch eingelesen (lokal unter `data/reonic-challenge/`, nie im Git-Repo); ohne lokales Paket greifen die eingebauten Schemas (`reonic-pv-heatpump-v1`, `reonic-wallbox-check-v1`).

Frontend und lokale Offline-Speicherung verwenden `src/domain.ts`. IDs bleiben über Analyse und menschliche Korrektur stabil.

Kern-Endpunkte (vollständige Tabelle im [`README.md`](../README.md)):

- `GET /api/health` (öffentlich, rein global gedrosselt ohne `remoteAddress`), `GET /api/session` (Same-Origin-Bootstrap für das `HttpOnly; SameSite=Strict`-Session-Cookie; verlangt den serverseitigen Proxy-Nachweis `X-Aphan-Launch` per `crypto.timingSafeEqual`, sonst `401` — das 32-Byte-Launch-Secret wird per `APHAN_LAUNCH_SECRET` bzw. 0600-Datei unter `.cache/launch-secret/port-<PORT>.key` über den `safe-cache`-Layer geteilt, vom Vite-Dev-/Preview-Proxy ausschließlich an `/api/session` angehängt und nie an den Browser ausgeliefert; alle übrigen `/api/*`-Routen verlangen diese authentifizierte Sitzung)
- `POST /api/analyze` — 5-Stufen-Pipeline (parallele Vision- + Transkript-Extraktion → deterministischer Verifier → Euro-Risiko-Radar + Tavily); registriert die aufgelöste `visitId` serverseitig für diese Sitzung (max. 5 neue `visitId`s pro Sitzung und Stunde)
- `GET /api/schemas`, `GET /api/test-cases`, `GET /api/test-case-photo/:caseId/:file`
- `POST /api/voice-note`, `POST /api/video-ingest`, `POST /api/voice-warning` (Gradium STT/TTS)
- `POST /api/customer-request` (erfordert Sitzung **und** eine in dieser Sitzung per `/api/analyze` registrierte `visitId`, sonst `400`; Pro-Visit-Kontingent intern auf `(sessionId, visitId)` geschlüsselt plus Kontingente pro gehashter Empfängernummer, pro Sitzung und global; SMS-Text nutzt ausschließlich serverseitige Schema-Labels statt Client-Freitext; bei aktivem Live-SMS kein stilles Downgrade auf den Demo-Code), `POST /api/customer-request/verify` (4-KB-Body-Limit, Rate-Limit pro Token-Hash + strikter rein globaler Bucket für ungültige Tokens ohne `remoteAddress`), `POST /api/customer-request/upload` (Homeowner-Link-Routen mit eigenem 128-Bit-Ticket-Token + 2FA-Prüfung ohne Berater-Session-Cookie; prüft Token/2FA-Status vor Bilddekodierung, Rate-Limit pro Token-Hash + rein globaler Bucket für ungültige Tokens, setzt Dateinamen serverseitig neutral auf `kunden-nachreichung-<itemId>.<ext>` und liefert immer `status: "needs_human"` mit Hinweis „vom Kunden nachgereicht – bitte prüfen“)
- `POST /api/eval/run`, `GET /api/eval/history`, `GET /api/analytics/summary` (Eval-Suite + ClickHouse-Aggregation)

Invariante Regeln:

- Jede referenzierte Quelle muss zum Besuch gehören. Kein frei erfundenes Zitat, keine fremde Datei.
- `filled` erfordert sachliche Belege oder eine nachvollziehbare menschliche Korrektur. Eine Konfidenzzahl ersetzt keinen Beleg.
- `missing` enthält keinen geratenen Wert.
- `conflict` bewahrt beide Quellen und erklärt, was zu klären ist.
- Änderungen durch Menschen (`humanEdited: true`) werden bei erneuter Analyse nicht still überschrieben; `mergeProposals` schützt den menschlichen Wert dauerhaft. Weicht ein Vorschlag bei erneuter Analyse inhaltlich vom menschlichen Wert ab (normalisierter Wertvergleich) oder liefert `status: 'conflict'`, wird der Konflikt **unabhängig davon, ob neue `evidenceIds` vorliegen**, sichtbar gemacht (`status: 'conflict'`, strukturiertes `conflictingProposal`, Konflikt-Hinweis im `note`, alle Belege erhalten), konsistent über `mergeProposals`, `mergePipelineAnswersPreservingEdits`, `mapPipelineResultToStudioView` sowie den Studio-Pfad (`adaptPipelineResultForUi` / `mergeStudioItemsPreservingHumanEdits`).
- Originalfoto und Video-Zeitstempel erhalten. Klassifikation nicht aus sprechenden Dateinamen ableiten.
- Echte Signaturen werden ausschließlich durch Menschen vorgenommen.
- API-Keys serverseitig. Keine `VITE_GEMINI_API_KEY`-Variable; Frontend-Builds sind öffentlich lesbar.

---

## Sprachnotiz und Video (Server-API, Stand 28.11.2026)

Typen: `VoiceNoteResponse` und `VideoIngestResponse` in `src/pipeline/types.ts`. Fertige Aufrufe für die UI in `src/pipeline/client.ts`: `transcribeVoiceNoteViaServer`, `voiceNoteToTranscriptSegments`, `ingestVideoViaServer`.

### `POST /api/voice-note` — Sprachnotiz in Text (30 Anfragen / 10 min)

Anfrage (JSON, max. 8 MB):

```ts
{
  audioBase64?: string;   // max. ca. 4,5 MB Audio
  mimeType?: string;      // audio/webm | wav | ogg | mp4 | mpeg; "audio/webm;codecs=opus" ist erlaubt
  language?: 'de' | 'en' | 'fr' | 'es' | 'pt' | 'any'; // Standard: de
  fallbackText?: string;  // getippter Text, falls kein Sprachdienst erreichbar ist
}
```

Antwort (`VoiceNoteResponse`):

```ts
{
  text: string;           // LEER, wenn keine Sprache belegt ist
  mode: 'live-gradium-stt' | 'live-gemini-audio' | 'no-speech' | 'demo-note';
  reason?: 'silent' | 'too_short' | 'unreadable_audio' | 'unverified_audio'
         | 'no_speech_detected' | 'implausible_transcript' | 'no_stt_available';
  segments: { text: string; startSeconds: number; endSeconds: number }[]; // Sätze mit Zeitstempel
  durationSeconds?: number;
  level?: { durationSeconds; rmsDb; peakDb; activeSeconds; dynamicRangeDb };
  gradiumFailed?: boolean; // Gradium versucht, fehlgeschlagen, Gemini hat geantwortet
}
```

Ablauf auf dem Server:

1. Audio wird zu 24 kHz Mono-WAV dekodiert (WAV direkt, alles andere über `ffmpeg`) und der Pegel gemessen. Stille, leere, zu kurze (< 0,4 s) oder nicht lesbare Aufnahmen liefern `text: ""` — **ohne** dass ein Sprachmodell gefragt wird.
2. **Gradium STT** transkribiert (Wort-Zeitstempel). Hört Gradium keine Wörter, bleibt der Text leer.
3. **Gemini** ist nur Ersatz, wenn Gradium nicht eingerichtet ist oder technisch ausfällt. Gemini erfindet bei Stille und Rauschen Sätze (live gemessen). Deshalb hört Gemini nur Audio, dessen Pegel gemessen wurde und sich wie Sprache bewegt, und ein Text zählt nur, wenn zwei unabhängige Läufe übereinstimmen.

Regeln für die UI:

- `text === ""` heißt: **kein Transkript-Segment anlegen.** `voiceNoteToTranscriptSegments(antwort)` liefert dann `[]`. `reason` kann als Hinweis angezeigt werden („Keine Sprache erkannt“).
- Der Server verwirft leere Segmente zusätzlich selbst (`/api/analyze` und `runSiteVisitPipeline`).
- Ohne `ffmpeg` auf dem Server funktionieren nur WAV-Aufnahmen; WebM/MP4/MP3 kommen dann mit `reason: "unverified_audio"` und leerem Text zurück. `GET /api/health` meldet `media.ffmpeg`.
- Ohne `audioBase64` kommt wie bisher der getippte `fallbackText` oder der Demo-Satz mit `mode: "demo-note"` zurück (als Demo kennzeichnen).

### `POST /api/video-ingest` — Video in Standbilder + Transkript (10 Anfragen / 10 min)

Zwei Varianten, gleiche Antwort:

- **Roh-Upload (empfohlen):** `Content-Type: video/mp4 | video/quicktime | video/webm`, Body = Videodatei, max. **96 MB**. Optional in der URL: `?id=…&fileName=…&language=de`. Im Browser: `ingestVideoViaServer(file)`.
- **JSON (nur Kurzclips):** `{ mimeType, base64Data, id?, fileName?, language? }`, max. ca. 3 MB Video (4 MB Base64). Größere Videos über den Roh-Upload senden.

Antwort (`VideoIngestResponse`):

```ts
{
  video: { id; fileName; durationSeconds; truncated; hasAudio; width; height };
  photos: InputPhoto[];              // JPEG-Standbilder, max. 1280 px breit, direkt für /api/analyze
  frames: { photoId; atSeconds; sharpness; brightness }[]; // Video-Zeitstempel je Standbild
  transcript: InputTranscriptSegment[]; // [] bei stiller Tonspur; speaker: 'voice_note'
  audio: { text; mode; reason?; durationSeconds?; level?; gradiumFailed? };
  timingsMs: { total; frames; audio };
}
```

- Standbilder: etwa eines je 2,5 s, höchstens 8; je Zeitfenster das schärfste Bild; gleiche Bilder (Kamera steht) nur einmal; fast schwarze Bilder nur, wenn es nichts Besseres gibt.
- Es werden nur die ersten **120 s** ausgewertet (`video.truncated: true`, wenn der Clip länger ist).
- Die Tonspur läuft durch denselben Weg wie eine Sprachnotiz (Pegelprüfung → Gradium STT → Gemini-Ersatz).
- Weiterverarbeitung: `photos` und `transcript` unverändert an `/api/analyze` anhängen (`photos: [...eigeneFotos, ...video.photos]`, `transcript: [...eigeneSegmente, ...video.transcript]`). Die Standbilder in der UI wie normale Fotos halten, damit Belege (`photoId`, `box_2d`) angezeigt werden können.
- Hinweis § 201 StGB: Nur Videos mit eigener Erzählung des Beraters oder mit Einwilligung aller hörbaren Personen hochladen.

Fehler (immer JSON `{ error, code? }`):

| Status | Wann                                                                                          |
| ------ | --------------------------------------------------------------------------------------------- |
| 400    | Falsches Format, Datei ist kein echtes MP4/MOV/WebM, keine Bildspur, zu groß, ungültiges JSON |
| 422    | `ffmpeg` konnte die Datei nicht verarbeiten (`code: MEDIA_UNREADABLE` / `MEDIA_TIMEOUT`)      |
| 429    | Rate-Limit oder schon 2 Videos gleichzeitig in Arbeit                                         |
| 501    | `ffmpeg` fehlt auf dem Server (`code: FFMPEG_MISSING`)                                        |

Gemessen am 28.11.2026 (Demo-Laptop, WLAN): 9-s-Clip ohne Ton 0,3 s; 11-s-Clip mit Sprache 5,0 s; 60-s-Clip 1080p (45 MB) 9,3 s; 120 s Ton 16 s. Die Dauer kommt fast ganz aus der Spracherkennung. Ton ab 24 s wird an Sprechpausen in bis zu 3 Stücke geteilt und parallel transkribiert (Gradium erlaubt uns 3 gleichzeitige Sitzungen; weitere Anfragen warten, statt zu scheitern).
