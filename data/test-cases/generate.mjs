#!/usr/bin/env node
/**
 * Reproducible Ground-Truth Photo Generator for TC-01..TC-05
 * Uses only built-in Node.js modules + global fetch (zero extra npm dependencies).
 * Reads HACKATHON_GEMINI_API_KEY from process.env or .env.local (never logs the key).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function loadApiKey() {
  if (process.env.HACKATHON_GEMINI_API_KEY) {
    return process.env.HACKATHON_GEMINI_API_KEY.trim();
  }
  const envPath = path.join(REPO_ROOT, '.env.local');
  if (fs.existsSync(envPath)) {
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const line of lines) {
      const m = line.match(/^HACKATHON_GEMINI_API_KEY\s*=\s*(.+)$/);
      if (m) {
        return m[1].trim().replace(/^["']|["']$/g, '');
      }
    }
  }
  throw new Error('HACKATHON_GEMINI_API_KEY not found in environment or .env.local');
}

const STYLE_PREFIX =
  'Photorealistic smartphone photo taken by a German solar and heat pump site-visit technician during a home inspection in Germany. Handheld natural perspective, authentic textures, no people, no faces, no street names or license plates. ';

export const PHOTO_SPECS = [
  // TC-01: Happy Path (7 photos)
  {
    caseDir: 'TC-01-happy-path',
    file: '01_scaffolding_facade_south.jpg',
    prompt:
      STYLE_PREFIX +
      'Single undivided photo of the south garden facade of a modern detached German single-family house built in 2014, white rendered walls, red concrete roof tiles on the pitched roof (NO solar panels installed yet, NO heat pump unit yet), and a wide flat green lawn strip (4 meters wide) directly in front of the facade with unobstructed ground access for putting up scaffolding.',
  },
  {
    caseDir: 'TC-01-happy-path',
    file: '02_roof_south_frankfurt_pan.jpg',
    prompt:
      STYLE_PREFIX +
      'South-facing 35-degree pitched gable roof of a modern German single-family house covered uniformly in clean red-brown concrete Frankfurt pan tiles (Frankfurter Pfanne), no dormers, no solar thermal collectors, clear unshaded roof area.',
  },
  {
    caseDir: 'TC-01-happy-path',
    file: '03_roof_tile_closeup_frankfurt_pan.jpg',
    prompt:
      STYLE_PREFIX +
      'Close-up macro smartphone photo of red-brown concrete Frankfurt pan roof tiles (Braas Frankfurter Pfanne) on a German house roof, clearly showing the classic flat trough and rounded wave roll profile.',
  },
  {
    caseDir: 'TC-01-happy-path',
    file: '04_meter_cabinet_modern_hager.jpg',
    prompt:
      STYLE_PREFIX +
      'Open modern white steel German electrical meter cabinet (Hager VDE-AR-N 4100 compliant, 1100mm tall) in a clean utility room. Shows a digital electronic household meter (eHZ) with LCD display, a selective main circuit breaker (SLS switch) and red/yellow Type 1+2 surge protection module (SPD) in the lower compartment, an APZ communication compartment on the bottom right, and free DIN rail space.',
  },
  {
    caseDir: 'TC-01-happy-path',
    file: '05_service_connection_box_hak_63a.jpg',
    prompt:
      STYLE_PREFIX +
      'Closed modern grey plastic German house service connection box (Hausanschlusskasten / HAK) mounted on a white utility room wall with an intact lead utility seal (Plombe), a clear white technical label reading "NH00 3x 63A", and a small yellow PV warning sticker.',
  },
  {
    caseDir: 'TC-01-happy-path',
    file: '06_gas_boiler_with_storage_tank.jpg',
    prompt:
      STYLE_PREFIX +
      'Clean modern German utility room showing a white wall-mounted gas condensing boiler next to a floor-standing cylindrical 200-liter hot water storage tank connected with insulated copper pipes, plus clear tiled floor space next to it.',
  },
  {
    caseDir: 'TC-01-happy-path',
    file: '07_heat_pump_outdoor_location_garden.jpg',
    prompt:
      STYLE_PREFIX +
      'Side garden of a modern German single-family house showing a neat gravel pad along a plain white exterior gable wall (no basement windows or drains nearby) where a heat pump outdoor unit will stand, with the neighboring house visible across a wide lawn about 14 meters away.',
  },

  // TC-02: Suspected Asbestos Corrugated Roof + Blocked Scaffolding (5 photos)
  {
    caseDir: 'TC-02-asbestos-roof',
    file: '01_roof_overview_corrugated_asbestos.jpg',
    prompt:
      STYLE_PREFIX +
      'Overview photo of a 22-degree pitched south roof on a 1978 German residential house covered entirely in old weathered grey corrugated fibre-cement sheets (vintage 1970s Eternit Wellplatten) with patches of yellow-green moss and white lichen.',
  },
  {
    caseDir: 'TC-02-asbestos-roof',
    file: '02_roof_tile_closeup_fibre_cement_asbestos.jpg',
    prompt:
      STYLE_PREFIX +
      'Close-up photo from a ladder at the roof edge showing old 1970s grey corrugated fibre-cement roof sheets (asbestos suspect Eternit), rough matte fibrous cement texture, weathered edges with moss and lichen growth, overlapping wave profile fastened with old galvanized bolts.',
  },
  {
    caseDir: 'TC-02-asbestos-roof',
    file: '03_scaffolding_blocked_conservatory.jpg',
    prompt:
      STYLE_PREFIX +
      'Single undivided exterior view of the south facade of a 1978 German house with weathered grey corrugated fibre-cement roof sheets (Eternit) on the main roof above, where a wide glass conservatory (Wintergarten with sloped glass roof and aluminum frames) extends across the entire width of the house directly underneath the roof eaves, completely blocking the ground where scaffolding would need to stand.',
  },
  {
    caseDir: 'TC-02-asbestos-roof',
    file: '04_meter_cabinet_modern.jpg',
    prompt:
      STYLE_PREFIX +
      'Open modern white steel German meter cabinet installed in 2022 on a basement wall, containing a digital electricity meter, modern RCD and MCB circuit breakers on DIN rails, SLS main switch and Type 1+2 surge arrester in the lower section, and one empty reserve row.',
  },
  {
    caseDir: 'TC-02-asbestos-roof',
    file: '05_service_connection_box_hak.jpg',
    prompt:
      STYLE_PREFIX +
      'Closed grey plastic German house service connection box (Hausanschlusskasten / HAK) with intact utility seal mounted on a painted basement wall next to a black main power cable in a conduit.',
  },

  // TC-03: Old Meter Cabinet (Wood/Diazed) + WP & Wallbox 35A HAK (6 photos)
  {
    caseDir: 'TC-03-old-meter-cabinet',
    file: '01_roof_south_pantile.jpg',
    prompt:
      STYLE_PREFIX +
      'South-facing 38-degree pitched roof of a 1968 German single-family house covered in classic S-curved red clay pantiles (Ton-Hohlpfanne) in good condition, with a paved driveway along the wall below.',
  },
  {
    caseDir: 'TC-03-old-meter-cabinet',
    file: '02_roof_tile_closeup_pantile.jpg',
    prompt:
      STYLE_PREFIX +
      'Close-up photo of S-shaped red clay pantiles (Hohlpfanne) on a German pitched roof, showing the smooth curved interlocking clay profile.',
  },
  {
    caseDir: 'TC-03-old-meter-cabinet',
    file: '03_meter_cabinet_old_diazed_wood.jpg',
    prompt:
      STYLE_PREFIX +
      'Open vintage 1960s German electrical meter enclosure recessed in a hallway wall with a wooden frame and brown wooden backing board, a black phenolic DIN 43853 meter panel with an old black electromechanical Ferraris rotating-disc meter in the center, and bulky round white porcelain Diazed screw-in fuses (Schraubsicherungen) with colored indicator dots above it. No modern DIN-rail switches, no RCD, no surge protection.',
  },
  {
    caseDir: 'TC-03-old-meter-cabinet',
    file: '04_hak_old_cast_iron_35a.jpg',
    prompt:
      STYLE_PREFIX +
      'Old vintage 1960s black cast-iron and bakelite German house service connection box (Hausanschlusskasten / HAK) on a whitewashed basement brick wall, sealed with a lead wire utility seal, with a visible white stencil label on the front cover reading "3x 35A".',
  },
  {
    caseDir: 'TC-03-old-meter-cabinet',
    file: '05_heating_oil_boiler_basement.jpg',
    prompt:
      STYLE_PREFIX +
      '1990s German basement boiler room with a floor-standing orange-and-grey oil heating boiler with burner unit on the front, standing next to an insulated cylindrical 160-liter hot water storage tank and copper heating pipes.',
  },
  {
    caseDir: 'TC-03-old-meter-cabinet',
    file: '06_heat_pump_outdoor_spot_driveway.jpg',
    prompt:
      STYLE_PREFIX +
      'Exterior paved corner next to a garage wall and driveway of a German single-family house where an outdoor heat pump unit is planned, with the neighboring house wall visible across the side boundary about 8 meters away.',
  },

  // TC-04: Hot Water Conflict (Transcript says instantaneous heater, photo shows gas boiler + storage tank) (6 photos)
  {
    caseDir: 'TC-04-hot-water-conflict',
    file: '01_roof_semi_detached_flat_tile.jpg',
    prompt:
      STYLE_PREFIX +
      'South roof of a 2003 German semi-detached house (Doppelhaushälfte) with a 40-degree pitch covered in dark anthracite grey interlocking flat roof tiles (Flachziegel), no solar thermal panels.',
  },
  {
    caseDir: 'TC-04-hot-water-conflict',
    file: '02_roof_tile_closeup_flat_tile.jpg',
    prompt:
      STYLE_PREFIX +
      'Close-up photo of dark anthracite grey interlocking flat roof tiles (Glattziegel / Flachziegel) on a German house roof.',
  },
  {
    caseDir: 'TC-04-hot-water-conflict',
    file: '03_meter_cabinet_modern_ehz.jpg',
    prompt:
      STYLE_PREFIX +
      'Open modern white metal German meter cabinet in a hallway, showing a digital eHZ electricity meter, SLS main breaker, Type 1+2 surge arrester, RCDs and miniature circuit breakers neatly labeled on DIN rails.',
  },
  {
    caseDir: 'TC-04-hot-water-conflict',
    file: '04_gas_boiler_with_hot_water_tank.jpg',
    prompt:
      STYLE_PREFIX +
      'Single undivided full-frame photo (no split screen, no collage) of a German basement utility room showing one white wall-hung gas condensing boiler on the wall connected via insulated copper pipes to one large cylindrical 160-liter hot water storage tank (Warmwasserspeicher) standing on the floor right next to it.',
  },
  {
    caseDir: 'TC-04-hot-water-conflict',
    file: '05_boiler_nameplate_closeup.jpg',
    prompt:
      STYLE_PREFIX +
      'Close-up smartphone photo of a silver technical nameplate sticker (Typenschild) on the side of a German gas condensing boiler showing "Baujahr 2003, Nennwärmeleistung 18 kW, CE".',
  },
  {
    caseDir: 'TC-04-hot-water-conflict',
    file: '06_hp_outdoor_location_semi_detached.jpg',
    prompt:
      STYLE_PREFIX +
      'Narrow side yard of a German semi-detached house showing the planned outdoor heat pump spot on concrete pavers next to the house wall, with the neighboring semi-detached house wall and ground-floor window only 3.5 meters away.',
  },

  // TC-05: Missing HAK Photo + Blurry Meter Cabinet Photo + Empty Signatures (4 photos)
  {
    caseDir: 'TC-05-gaps-and-blurry',
    file: '01_roof_south_beaver_tail.jpg',
    prompt:
      STYLE_PREFIX +
      'South-facing pitched roof of a 1988 German single-family house covered in traditional red clay beaver-tail roof tiles (Biberschwanzziegel) in double coverage.',
  },
  {
    caseDir: 'TC-05-gaps-and-blurry',
    file: '02_roof_tile_closeup_beaver_tail.jpg',
    prompt:
      STYLE_PREFIX +
      'Close-up photo of flat rounded red clay beaver-tail roof tiles (Biberschwanz-Dachziegel) overlapping in double coverage on a German roof.',
  },
  {
    caseDir: 'TC-05-gaps-and-blurry',
    file: '03_meter_cabinet_blurry.jpg',
    blur: true,
    prompt:
      STYLE_PREFIX +
      'Heavily motion-blurred, out-of-focus handheld smartphone photo taken in a dim basement hallway of an open electrical meter cabinet, strong camera shake and defocus so all numbers, labels and switches are blurry and unreadable.',
  },
  {
    caseDir: 'TC-05-gaps-and-blurry',
    file: '04_heating_system_gas_boiler.jpg',
    prompt:
      STYLE_PREFIX +
      'German basement boiler room showing a floor-standing gas boiler connected to a cylindrical hot water storage tank next to it.',
  },

  // TC-06: Transcript-vs-Transcript Contradictions (4 clean consistent photos)
  {
    caseDir: 'TC-06-transcript-contradictions',
    file: '01_roof_south_flat_tile.jpg',
    prompt:
      STYLE_PREFIX +
      'South-facing 35-degree pitched roof of a renovated 1936 German townhouse covered cleanly in dark anthracite interlocking flat roof tiles (Flachziegel), no solar panels and no solar thermal collectors.',
  },
  {
    caseDir: 'TC-06-transcript-contradictions',
    file: '02_roof_tile_closeup_flat_tile.jpg',
    prompt:
      STYLE_PREFIX +
      'Close-up smartphone photo of dark anthracite grey flat interlocking clay roof tiles (Flachziegel) on a pitched roof.',
  },
  {
    caseDir: 'TC-06-transcript-contradictions',
    file: '03_meter_cabinet_modern.jpg',
    prompt:
      STYLE_PREFIX +
      'Open modern white steel German electrical meter cabinet (Hager VDE-AR-N 4100 compliant) in a clean cellar hallway showing a digital eHZ meter, SLS main breaker, Type 1+2 surge arrester, RCDs and empty reserve rail space.',
  },
  {
    caseDir: 'TC-06-transcript-contradictions',
    file: '04_service_connection_box_hak_63a.jpg',
    prompt:
      STYLE_PREFIX +
      'Closed modern grey plastic German house service connection box (Hausanschlusskasten / HAK) on a cellar wall with intact utility seal and a clear white label reading "NH00 3x 63A".',
  },

  // TC-07: Photo-vs-Photo Contradictions (6 photos: mixed roof, east vs south scaffolding, subpanel vs old main board)
  {
    caseDir: 'TC-07-photo-contradictions',
    file: '01_roof_main_house_frankfurt_pan.jpg',
    prompt:
      STYLE_PREFIX +
      'South pitched roof of the main 1982 German single-family house covered uniformly in clean red-brown concrete Frankfurt pan roof tiles (Braas Frankfurter Pfanne), flat trough and rounded roll profile, good condition.',
  },
  {
    caseDir: 'TC-07-photo-contradictions',
    file: '02_roof_garage_annex_corrugated_asbestos.jpg',
    prompt:
      STYLE_PREFIX +
      'Attached side garage and annex roof on the same 1982 German property covered in old weathered grey corrugated fibre-cement sheets (vintage 1970s/1980s Eternit Wellplatten, suspected asbestos) with moss and lichen patches and galvanized bolts.',
  },
  {
    caseDir: 'TC-07-photo-contradictions',
    file: '03_scaffolding_east_open_lawn.jpg',
    prompt:
      STYLE_PREFIX +
      'East exterior facade of a 1982 German house with a wide flat unobstructed green lawn strip directly along the house wall and eaves, completely free ground space for erecting facade scaffolding.',
  },
  {
    caseDir: 'TC-07-photo-contradictions',
    file: '04_scaffolding_south_conservatory_blocked.jpg',
    prompt:
      STYLE_PREFIX +
      'South exterior facade of the same 1982 German house showing a large glass conservatory (Wintergarten with sloped glass roof and aluminum frame) extending right underneath the roof eaves, completely blocking standard scaffolding placement.',
  },
  {
    caseDir: 'TC-07-photo-contradictions',
    file: '05_meter_subpanel_modern_upstairs.jpg',
    prompt:
      STYLE_PREFIX +
      'Open modern white steel electrical meter and distribution cabinet on the ground floor hallway of a German house, containing a digital eHZ meter, modern SLS breaker, Type 1+2 surge arrester, neat DIN-rail circuit breakers and reserve space.',
  },
  {
    caseDir: 'TC-07-photo-contradictions',
    file: '06_meter_main_old_diazed_basement.jpg',
    prompt:
      STYLE_PREFIX +
      'Open vintage 1960s/1970s German main electrical meter enclosure in a basement on a brown wooden backing board with a black bakelite DIN meter panel, an old black electromechanical Ferraris disc meter, and round white porcelain Diazed screw-in fuses (Schraubsicherungen) above it, no SLS and no surge protection.',
  },

  // TC-08: Cross-Field Contradictions + Solar Thermal + Undeclared Balcony Solar + Narrow Access (4 photos)
  {
    caseDir: 'TC-08-cross-field-and-narrow-access',
    file: '01_roof_south_pantile_with_solar_thermal.jpg',
    prompt:
      STYLE_PREFIX +
      'South-facing pitched roof of a 1974 German house covered in red S-curved clay pantiles (Ton-Hohlpfanne) with TWO large dark-blue glass flat-plate solar thermal collectors (Solarthermie-Kollektoren) clearly mounted in the center of the roof slope with insulated copper piping entering under the tiles.',
  },
  {
    caseDir: 'TC-08-cross-field-and-narrow-access',
    file: '02_roof_tile_closeup_pantile.jpg',
    prompt:
      STYLE_PREFIX +
      'Close-up smartphone photo of S-curved red clay pantiles (Ton-Hohlpfanne) on a German house roof.',
  },
  {
    caseDir: 'TC-08-cross-field-and-narrow-access',
    file: '03_meter_cabinet_modern_ehz.jpg',
    prompt:
      STYLE_PREFIX +
      'Open modern white metal German meter cabinet in a clean hallway with a digital two-way eHZ electricity meter, SLS main breaker, Type 1+2 surge arrester, RCDs and circuit breakers.',
  },
  {
    caseDir: 'TC-08-cross-field-and-narrow-access',
    file: '04_gas_boiler_with_storage_tank.jpg',
    prompt:
      STYLE_PREFIX +
      'German basement heating room showing a gas condensing boiler connected to a cylindrical 200-liter hot water storage tank next to it.',
  },

  // TC-09: Sealed Unlabeled HAK + Pitch-Dark Cellar Photo + Uncertain/Missing Stress Test (4 photos)
  {
    caseDir: 'TC-09-sealed-hak-dark-cellar-uncertain',
    file: '01_roof_south_frankfurt_pan.jpg',
    prompt:
      STYLE_PREFIX +
      'South-facing pitched roof of a German single-family house covered uniformly in red-brown concrete Frankfurt pan tiles (Frankfurter Pfanne), no solar panels.',
  },
  {
    caseDir: 'TC-09-sealed-hak-dark-cellar-uncertain',
    file: '02_roof_tile_closeup_frankfurt_pan.jpg',
    prompt:
      STYLE_PREFIX +
      'Close-up smartphone photo of red-brown concrete Frankfurt pan roof tiles (Frankfurter Pfanne) showing the flat trough and rounded wave roll.',
  },
  {
    caseDir: 'TC-09-sealed-hak-dark-cellar-uncertain',
    file: '03_meter_cabinet_too_dark.jpg',
    dark: true,
    prompt:
      STYLE_PREFIX +
      'Extremely dark underexposed smartphone photo taken without flash in an unlit pitch-black German basement hallway showing only barely distinguishable dark shadows of an electrical meter cabinet, completely unreadable.',
  },
  {
    caseDir: 'TC-09-sealed-hak-dark-cellar-uncertain',
    file: '04_hak_sealed_no_label.jpg',
    prompt:
      STYLE_PREFIX +
      'Sharp close-up smartphone photo of a closed plain grey plastic German house service connection box (Hausanschlusskasten / HAK) mounted on a painted basement wall with an intact metallic lead utility seal (Plombe) wired through the latch, completely blank smooth grey front cover with NO text, NO sticker, and NO amperage numbers printed anywhere.',
  },
];

const CANDIDATE_MODELS = [
  'gemini-3.1-flash-image',
  'gemini-3-pro-image',
  'nano-banana-pro-preview',
];

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveWorkingModel(apiKey) {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models';
  const res = await fetch(url, {
    headers: { 'x-goog-api-key': apiKey },
  });
  if (!res.ok) {
    return CANDIDATE_MODELS[0];
  }
  const data = await res.json();
  const available = new Set((data.models || []).map((m) => m.name.replace(/^models\//, '')));
  for (const candidate of CANDIDATE_MODELS) {
    if (available.has(candidate)) return candidate;
  }
  return CANDIDATE_MODELS[0];
}

async function generateImageBytes(apiKey, model, prompt) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ['IMAGE'],
    },
  });

  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body,
    });
    if (res.ok) {
      const json = await res.json();
      const parts = json?.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find((p) => p.inlineData && p.inlineData.data);
      if (!imgPart) {
        throw new Error(`No inlineData returned from ${model}`);
      }
      return Buffer.from(imgPart.inlineData.data, 'base64');
    }
    if ((res.status === 429 || res.status === 503) && attempt === 1) {
      console.warn(`  [${res.status}] Rate limited / busy, waiting 4s before retry...`);
      await sleep(4000);
      continue;
    }
    const errText = await res.text();
    throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }
}

/**
 * Resizes image to max 1280px long edge, applies strong defocus blur if blur=true,
 * and saves as JPEG under ~380 KB using built-in OS tools (PowerShell System.Drawing on Windows, sips on macOS).
 */
function processAndSaveJpeg(rawBuffer, outPath, { blur = false, dark = false } = {}) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const tmpIn = `${outPath}.raw.tmp`;
  fs.writeFileSync(tmpIn, rawBuffer);

  try {
    if (process.platform === 'win32') {
      const psScript = `
        $ErrorActionPreference = 'Stop'
        Add-Type -AssemblyName System.Drawing
        $inPath = $env:IMG_IN
        $outPath = $env:IMG_OUT
        $doBlur = ($env:IMG_BLUR -eq 'true')
        $doDark = ($env:IMG_DARK -eq 'true')
        $maxEdge = 1280

        $src = [System.Drawing.Image]::FromFile($inPath)
        try {
          $w = $src.Width
          $h = $src.Height
          if ($w -gt $h) {
            if ($w -gt $maxEdge) { $h = [int][Math]::Round($h * ($maxEdge / $w)); $w = $maxEdge }
          } else {
            if ($h -gt $maxEdge) { $w = [int][Math]::Round($w * ($maxEdge / $h)); $h = $maxEdge }
          }

          if ($doBlur) {
            $smallW = [Math]::Max(64, [int][Math]::Round($w / 14.0))
            $smallH = [Math]::Max(64, [int][Math]::Round($h / 14.0))
            $tiny = New-Object System.Drawing.Bitmap($smallW, $smallH)
            $g1 = [System.Drawing.Graphics]::FromImage($tiny)
            $g1.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
            $g1.DrawImage($src, 0, 0, $smallW, $smallH)
            $g1.Dispose()

            $bmp = New-Object System.Drawing.Bitmap($w, $h)
            $g2 = [System.Drawing.Graphics]::FromImage($bmp)
            $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $g2.DrawImage($tiny, 0, 0, $w, $h)
            $g2.Dispose()
            $tiny.Dispose()
          } elseif ($doDark) {
            $bmp = New-Object System.Drawing.Bitmap($w, $h)
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            $cm = New-Object System.Drawing.Imaging.ColorMatrix
            $cm.Matrix00 = 0.08
            $cm.Matrix11 = 0.08
            $cm.Matrix22 = 0.08
            $ia = New-Object System.Drawing.Imaging.ImageAttributes
            $ia.SetColorMatrix($cm)
            $rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
            $g.DrawImage($src, $rect, 0, 0, $src.Width, $src.Height, [System.Drawing.GraphicsUnit]::Pixel, $ia)
            $ia.Dispose()
            $g.Dispose()
          } else {
            $bmp = New-Object System.Drawing.Bitmap($w, $h)
            $g = [System.Drawing.Graphics]::FromImage($bmp)
            $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
            $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
            $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
            $g.DrawImage($src, 0, 0, $w, $h)
            $g.Dispose()
          }

          $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
          $encParams = New-Object System.Drawing.Imaging.EncoderParameters(1)

          foreach ($q in @(82, 74, 65, 55)) {
            $encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]$q)
            $bmp.Save($outPath, $codec, $encParams)
            if ((Get-Item $outPath).Length -le 390000) { break }
          }
          $bmp.Dispose()
        } finally {
          $src.Dispose()
        }
      `;
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        stdio: 'pipe',
        env: {
          ...process.env,
          IMG_IN: tmpIn,
          IMG_OUT: outPath,
          IMG_BLUR: blur ? 'true' : 'false',
          IMG_DARK: dark ? 'true' : 'false',
        },
      });
    } else if (process.platform === 'darwin') {
      fs.copyFileSync(tmpIn, outPath);
      if (blur) {
        execFileSync('sips', ['-Z', '100', outPath], { stdio: 'pipe' });
      }
      execFileSync(
        'sips',
        ['-Z', '1280', '-s', 'format', 'jpeg', '-s', 'formatOptions', '78', outPath],
        {
          stdio: 'pipe',
        },
      );
    } else {
      fs.copyFileSync(tmpIn, outPath);
    }
  } finally {
    if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const onlyArg = args.find((a) => a.startsWith('--only='));
  const onlyFilter = onlyArg ? onlyArg.slice('--only='.length) : null;

  const apiKey = loadApiKey();
  const model = await resolveWorkingModel(apiKey);
  console.log(`Using Gemini image model: ${model}`);

  const specs = PHOTO_SPECS.filter((s) => {
    if (!onlyFilter) return true;
    const key = `${s.caseDir}/${s.file}`;
    return key.includes(onlyFilter);
  });

  // Process with concurrency 4 for fast generation while respecting rate limits
  const concurrency = 4;
  let index = 0;

  async function worker() {
    while (index < specs.length) {
      const current = specs[index++];
      const outPath = path.join(__dirname, current.caseDir, 'photos', current.file);
      if (!force && fs.existsSync(outPath) && fs.statSync(outPath).size > 0) {
        console.log(`[SKIP] ${current.caseDir}/photos/${current.file} (already exists)`);
        continue;
      }
      console.log(`[GEN]  ${current.caseDir}/photos/${current.file} ...`);
      const rawBytes = await generateImageBytes(apiKey, model, current.prompt);
      processAndSaveJpeg(rawBytes, outPath, {
        blur: Boolean(current.blur),
        dark: Boolean(current.dark),
      });
      const sizeKb = (fs.statSync(outPath).size / 1024).toFixed(1);
      console.log(`[DONE] ${current.caseDir}/photos/${current.file} (${sizeKb} KB)`);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, specs.length) }, () => worker()));
  console.log('All requested test case photos generated successfully.');
}

main().catch((err) => {
  console.error('Error in generate.mjs:', err.message);
  process.exit(1);
});
