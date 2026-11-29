# Aikido-UI-Findings — Status & Übergabe

Stand: **So 29.11.2026** · Basis: Aikido-Rescan auf `team` `b05afe4` / `beca91b`.  
Alle vier UI-Findings in dieser Datei wurden auf dem Branch **`ui/aikido-ui-fixes`** chirurgisch behoben und mit Regressionstests in `tests/ui-security.test.ts` (über `tests/domain.test.ts` in `npm run check` eingebunden) abgesichert.

| #   | Datei                                                       | Finding                                                            | Status                                                                                                                                     |
| --- | ----------------------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `src/components/ui-brainstorming/CameraViewfinderModal.tsx` | Abgebrochene Videoaufnahmen werden hochgeladen/transkribiert       | **Behoben in diesem PR** (`videoAbortedRef`, Session-Prüfung, zentrales `handleCloseModal`)                                                |
| 2   | `src/components/ui-brainstorming/AphanFieldStudio.tsx`      | Fotos/Videos werden vor explizitem „Analysieren“-Klick hochgeladen | **Behoben in diesem PR** (lokale Vormerkung inkl. Entfernen-Button + expliziter „Analysieren“-Button)                                      |
| 3   | `src/components/photoQuality.ts`                            | Fehlendes Größen-/Pixel-Limit vor Bilddekodierung                  | **Behoben in diesem PR** (15 MB / 12.000 px / 40 MP inkl. Header-Prüfung PNG/JPEG/GIF/WebP/BMP vor `createImageBitmap`/Canvas)             |
| 4   | `src/components/ui-brainstorming/studioPipelineBridge.ts`   | Bedingte Re-Analyse verwirft `humanEdited: true` im Studio-Pfad    | **Behoben in diesem PR** (`existingItems` + `localPhotoUrlsByPhotoId` an `mapPipelineResultToStudioView` + Erhalt bei `hiddenByCondition`) |

---

## 1. Abgebrochene Videoaufnahmen werden hochgeladen und transkribiert

- **Status:** **Behoben in diesem PR (`ui/aikido-ui-fixes`)** — `videoAbortedRef`, Session-Prüfung (`isRecordingSessionActive` / `shouldDeliverRecordedVideo`) in `startVideoRecording`, `rec.ondataavailable` und `rec.onstop`, zentrales `handleCloseModal` für Escape, X-Button und Thumbnail-Schließen sowie vollständiges Cleanup bei Unmount.

- **Datei & Zeilen:** `src/components/ui-brainstorming/CameraViewfinderModal.tsx` — Zeilen `747–759`, `1038–1057`, `1078–1125`, `1307`, `1463–1465`, `1741`
- **Problem:**
  1. Beim Schließen des Kamera-Modals über `Escape` (Zeile `1307`) oder den Schließen-Button unten rechts (Zeile `1741`: `onClick={onClose}`) wird `stopVideoRecording(false)` nicht explizit vor `onClose()` aufgerufen.
  2. Selbst wenn `stopVideoRecording(false)` (Zeilen `1047–1052`) oder der Effect-Cleanup (Zeilen `752–755`) läuft, gibt es kein explizites Abbruch-Flag (`videoAbortedRef`): Zwischen `await getUserMedia({ audio: true })` (Zeile `1080`), einem bereits laufenden `MediaRecorder.stop()`-Event und `rec.onstop` (Zeilen `1102–1121`) kann `latest.current.onCaptureFiles([file], ...)` dennoch feuern und die abgebrochene Aufnahme an `/api/video-ingest` (Upload + Gradium STT) schicken.
- **Konkreter Fix-Vorschlag:**

```tsx
// 1. Neues Ref neben recChunksRef anlegen:
const videoAbortedRef = useRef(false);

// 2. Hilfsfunktion zum sicheren Schließen (für Escape, X-Button und Abbrechen):
function handleCloseModal() {
  if (recorderRef.current || recordingVideo) {
    stopVideoRecording(false);
  }
  latest.current.onClose();
}

// 3. In stopVideoRecording(deliver = true):
function stopVideoRecording(deliver = true) {
  const rec = recorderRef.current;
  recorderRef.current = null;
  setRecordingVideo(false);
  if (!deliver) {
    videoAbortedRef.current = true;
    recChunksRef.current = [];
  }
  if (!rec) {
    recAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
    recAudioStreamRef.current = null;
    return;
  }
  if (!deliver) {
    rec.ondataavailable = null;
    rec.onstop = null;
    if (rec.state !== 'inactive') rec.stop();
    recAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
    recAudioStreamRef.current = null;
    return;
  }
  if (rec.state !== 'inactive') {
    rec.stop();
  }
}

// 4. In startVideoRecording() vor rec.start():
videoAbortedRef.current = false;

// 5. Am Anfang von rec.onstop (Zeile 1102):
rec.onstop = () => {
  recAudioStreamRef.current?.getTracks().forEach((t) => t.stop());
  recAudioStreamRef.current = null;
  if (isDemoSource) {
    videoTracks.forEach((t) => t.stop());
  }
  if (videoAbortedRef.current || session !== sessionRef.current) {
    recChunksRef.current = [];
    return;
  }
  // ... erst jetzt Blob bauen und onCaptureFiles([file], ...) aufrufen
};

// 6. Zeile 1307 (Escape) & Zeile 1741 (Schließen-Button) auf handleCloseModal umstellen.
```

---

## 2. Fotos (und Videos) werden schon bei der Auswahl hochgeladen — vor dem Analyse-Klick

- **Status:** **Behoben in diesem PR (`ui/aikido-ui-fixes`)** — `handleFiles()` merkt Fotos und Videos nur noch lokal vor (`pendingUploadCaptureIds`, `pendingVideos`, 0 KB Upload), zeigt sie sichtbar mit Entfernen-Button (`×`) in der Checklisten-Kopfzeile und sendet sie erst beim ausdrücklichen Klick auf „Analysieren“ an `/api/video-ingest` bzw. `/api/analyze`. Automatische Uploads beim Schließen der Kamera oder bei Reconnect wurden entfernt.

- **Datei & Zeilen:** `src/components/ui-brainstorming/AphanFieldStudio.tsx` — Zeilen `1141–1201`, `1276`, `1281`
- **Problem:**
  - Sobald der Nutzer im Dateidialog oder in der Kamera eine Datei auswählt, ruft `handleFiles()` bei scharfen Fotos direkt `void runAutoPipelineSync(mergedCaptures, voiceNotes, ...)` (Zeilen `1276` und `1281`) auf und schickt die Bilder sofort per `POST /api/analyze` an den Server (und ggf. an Gemini).
  - Bei Videos ruft Zeile `1157` sofort `ingestVideoViaServer(videos[0])` und Zeile `1178` sofort `analyzeUploadedPayloadsForUi(...)` auf, ohne dass der Nutzer vorher auf „Analysieren“ geklickt hat. Versehentlich ausgewählte oder sensible Privatfotos können so nicht mehr vor dem Upload entfernt werden.
- **Konkreter Fix-Vorschlag:**

```tsx
// 1. State für lokal gesammelte, noch nicht analysierte Aufnahmen ergänzen:
const [pendingVideos, setPendingVideos] = useState<File[]>([]);
const [hasUnsyncedCaptures, setHasUnsyncedCaptures] = useState(false);

// 2. In handleFiles() für Videos (Zeilen 1147–1201):
if (videos.length > 0) {
  setPendingVideos((prev) => [...prev, ...videos]);
  setHasUnsyncedCaptures(true);
  notify(
    `Video „${videos[0].name}“ lokal vorgemerkt — Upload & Auswertung starten erst beim Klick auf „Analysieren“.`,
  );
  return;
}

// 3. In handleFiles() für Fotos (Zeilen 1276 und 1281):
// `void runAutoPipelineSync(...)` entfernen und stattdessen nur lokal vormerken:
setHasUnsyncedCaptures(true);
notify(
  `${isDemoImage ? 'Demo-Testbild' : 'Foto'} lokal gespeichert (0 KB Upload) — auf „Analysieren“ tippen zum Auswerten.`,
);

// 4. Erst im expliziten „Analysieren“-Button-Handler:
//    - ggf. `pendingVideos` an `ingestVideoViaServer(...)` senden und danach leeren
//    - lokale `goodCaptures` + `voiceNotes` über `analyzeUploadedPayloadsForUi(...)` an `/api/analyze` senden
//    - `setHasUnsyncedCaptures(false)` setzen
```

---

## 3. Fehlendes Größen- und Pixel-Limit vor der lokalen Bildauswertung

- **Status:** **Behoben in diesem PR (`ui/aikido-ui-fixes`)** — `analyzeImageBlob()` prüft jetzt vorab die Dateigröße (max. 15 MB) sowie die Bildabmessungen direkt aus dem Binär-Header (PNG `IHDR`, JPEG `SOF`, GIF, WebP, BMP; max. 12.000 px Kantenlänge / 40 MP), bevor `createImageBitmap` oder `new Image()`/`Canvas` aufgerufen werden; zusätzlich prüft `decodeImageDimensionsAndDraw()` die dekodierten Maße vor jeder Canvas-Allokation.

- **Datei & Zeilen:** `src/components/photoQuality.ts` — Zeilen `19–24`, `159–220`
- **Problem:** `analyzeImageBlob()` / `decodeImageDimensionsAndDraw()` übergeben jeden beliebigen `Blob` ungeprüft an `createImageBitmap(blob)` (Zeile `170`) bzw. `new Image()` (Zeile `196`) und zeichnen ihn auf einen Canvas. Sehr große Dateien (z. B. 50-MB-PNG/RAW) oder komprimierte Pixel-Bomben (z. B. `20000 × 20000 px`) können den Browser-Tab einfrieren oder wegen Speicherüberlauf abstürzen, bevor `assessRgbaPixels` überhaupt läuft.
- **Konkreter Fix-Vorschlag:**

```ts
// Am Kopf von src/components/photoQuality.ts ergänzen:
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_IMAGE_DIMENSION_PX = 12_000;
const MAX_IMAGE_PIXELS = 40_000_000; // 40 MP

function oversizeReport(width = 0, height = 0, reason: string): PhotoQualityReport {
  return {
    status: 'warn',
    issues: ['low_resolution'],
    summary: reason,
    guidance: 'Bitte ein normales Kamerafoto (max. 15 MB / 40 MP) aufnehmen oder verkleinern.',
    metrics: { width, height, brightness: 0, sharpness: 0, glareRatio: 0 },
  };
}

// In analyzeImageBlob(blob: Blob):
export async function analyzeImageBlob(blob: Blob): Promise<PhotoQualityReport> {
  if (blob.size <= 0 || blob.size > MAX_IMAGE_BYTES) {
    return oversizeReport(0, 0, 'Bilddatei überschreitet das lokale Größenlimit (max. 15 MB)');
  }
  const { rgba, sampleWidth, sampleHeight, width, height } =
    await decodeImageDimensionsAndDraw(blob);
  if (
    width > MAX_IMAGE_DIMENSION_PX ||
    height > MAX_IMAGE_DIMENSION_PX ||
    width * height > MAX_IMAGE_PIXELS
  ) {
    return oversizeReport(
      width,
      height,
      'Bildauflösung überschreitet das lokale Limit (max. 40 MP)',
    );
  }
  return assessRgbaPixels(rgba, sampleWidth, sampleHeight, width, height);
}

// Und in decodeImageDimensionsAndDraw (Zeilen 172–177 & 198–203) VOR `ctx.drawImage`:
// Wenn `width > MAX_IMAGE_DIMENSION_PX || height > MAX_IMAGE_DIMENSION_PX || width * height > MAX_IMAGE_PIXELS`,
// `bitmap.close()` aufrufen und `rgba: new Uint8ClampedArray(0)` mit `{ width, height, sampleWidth: 0, sampleHeight: 0 }`
// zurückgeben, sodass gar kein Canvas / `getImageData` allokiert wird.
```

---

## Hinweis zur Integration mit Fix #8 (`src/pipeline/client.ts`)

In `src/pipeline/client.ts` unterstützt `mapPipelineResultToStudioView` jetzt optional `localPhotoUrlsByPhotoId?: Record<string, string>` (primäre Zuordnung über eindeutige `photoId` statt Dateiname, damit doppelte Dateinamen wie `IMG_0001.jpg` nie das falsche Foto anzeigen). Wenn Sascha `studioPipelineBridge.ts` beim nächsten UI-Update anfasst, lohnt sich das Durchreichen von `localPhotoUrlsByPhotoId` parallel zu `localPhotoUrlsByFileName`.

---

## 4. Bedingte Re-Analyse verwirft geschützte menschliche Korrekturen (`humanEdited: true`) im Studio-Pfad

- **Status:** **Behoben in diesem PR (`ui/aikido-ui-fixes`)** — `adaptPipelineResultForUi()` übergibt geschützte `humanEdited: true`-Items als `existingItems` (inkl. Alias-Auflösung) sowie `localPhotoUrlsByPhotoId` an `mapPipelineResultToStudioView()` und sichert am Ende der Mapping-Schleife sowie über `mergeStudioItemsPreservingHumanEdits()`, dass menschliche Korrekturen auch bei `hiddenByCondition: true` erhalten bleiben.

- **Datei & Zeilen:** `src/components/ui-brainstorming/studioPipelineBridge.ts` — Zeilen `315–365` (`adaptPipelineResultForUi`)
- **Problem:** `mapPipelineResultToStudioView(result)` filtert Items mit `hiddenByCondition: true` heraus. `adaptPipelineResultForUi()` iteriert anschließend nur über `studio.items.map(...)` und ruft `findPreservedHumanEdit(it.id, currentList)` nur für noch sichtbare Items auf. Wenn eine Re-Analyse ein bereits manuell korrigiertes Feld (`humanEdited: true`) per `conditionalAction` ausblendet, geht diese menschliche Korrektur im Studio-State verloren.
- **Hinweis:** In `src/pipeline/client.ts` unterstützt `mapPipelineResultToStudioView()` ab sofort `existingItems?: StudioChecklistItem[]`, um `humanEdited: true`-Einträge auch bei `hiddenByCondition: true` zu bewahren. Zusätzlich sollte `adaptPipelineResultForUi()` in `studioPipelineBridge.ts` am Ende der `studio.items.map(...)`-Schleife alle nicht gemappten `humanEdited: true`-Items aus `currentList` anhängen:

```ts
// Am Ende von adaptPipelineResultForUi() (nach Zeile 365):
const mappedIds = new Set(items.map((it) => it.id));
for (const existing of currentList) {
  if (!existing.humanEdited) continue;
  const aliases = UI_TO_SCHEMA_ID_ALIASES[existing.id] ?? [];
  const alreadyPresent =
    mappedIds.has(existing.id) || aliases.some((alias) => mappedIds.has(alias));
  if (!alreadyPresent) {
    items.push({ ...existing });
  }
}
```
