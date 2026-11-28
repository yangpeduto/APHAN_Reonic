import type { ChecklistItemSchema, ChecklistSchema } from './types.ts';

/**
 * Schema 1: Reonic PV & Heat Pump Site Visit (derived from official CONTEXT.md §5–§6).
 */
export const PV_HEATPUMP_SCHEMA: ChecklistSchema = {
  id: 'reonic-pv-heatpump-v1',
  name: 'PV, Speicher & Wärmepumpe — Hausbegehung',
  version: '1.0.0',
  source: 'context-spec',
  blocks: [
    {
      id: 'block-pv',
      title: 'PV & Elektrik',
      segments: [
        {
          id: 'seg-customer',
          title: 'PV: Kundenwunsch & Gebäude',
          items: [
            { id: 'hdr-customer', label: 'Projekt & Gebäude', type: 'Title' },
            {
              id: 'implementation_timeline',
              label: 'Wann soll das Projekt umgesetzt werden?',
              type: 'Radio',
              options: ['Sofort (ASAP)', 'In 2–3 Monaten', 'In 6–12 Monaten', 'Noch unklar'],
              required: true,
            },
            {
              id: 'listed_building',
              label: 'Steht das Gebäude unter Denkmalschutz?',
              type: 'Radio',
              options: ['Nein', 'Ja', 'Unklar'],
              required: true,
            },
          ],
        },
        {
          id: 'seg-roof',
          title: 'PV: Dachplanung',
          items: [
            {
              id: 'roof_tile_type',
              label: 'Dacheindeckung / Ziegeltyp',
              type: 'Radio',
              options: [
                'Frankfurter Pfanne',
                'Biberschwanz',
                'Flachziegel',
                'Hohlpfanne',
                'Wellfaserzement (Asbest prüfen)',
                'Sonstige',
              ],
              required: true,
              hint: 'Alte Wellfaserzementplatten immer als potenzielles Asbestrisiko markieren.',
            },
            {
              id: 'photos_roof_surfaces',
              label: 'Fotos der Dachflächen',
              type: 'Image',
              required: true,
            },
            {
              id: 'scaffolding_possible',
              label: 'Kann ein Gerüst gestellt werden?',
              type: 'Radio',
              options: ['Ja', 'Nein'],
              required: true,
            },
          ],
        },
        {
          id: 'seg-meter',
          title: 'PV: Zählerschrank & Netzanschluss',
          items: [
            {
              id: 'meter_cabinet_replacement',
              label: 'Muss der Zählerschrank ersetzt werden?',
              type: 'Radio',
              options: ['Ja', 'Nein', 'Nicht sicher'],
              required: true,
              hint: 'Holztafel, Schraubsicherungen oder fehlendes Reservefeld erfordern Umbau.',
            },
            {
              id: 'photos_meter_cabinet',
              label: 'Fotos vom Zählerschrank',
              type: 'Image',
              required: true,
            },
            {
              id: 'photo_house_connection_box',
              label: 'Foto vom Hausanschlusskasten (HAK)',
              type: 'Image',
              required: true,
            },
            {
              id: 'main_fuse_rating',
              label: 'Hauptsicherung / SLS-Nennstrom (A)',
              type: 'Freetext',
              required: false,
              hint: 'Hinter verplombter/geschlossener Abdeckung niemals raten -> needs_human.',
            },
          ],
        },
      ],
    },
    {
      id: 'block-hp',
      title: 'Wärmepumpe',
      segments: [
        {
          id: 'seg-hp-hotwater',
          title: 'Wärmepumpe: Bestand & Warmwasser',
          items: [
            {
              id: 'hot_water_supply',
              label: 'Wie wird Warmwasser aktuell erzeugt?',
              type: 'Checkbox',
              options: ['Warmwasserspeicher', 'Durchlauferhitzer', 'Kombitherme'],
              required: true,
            },
            {
              id: 'photos_heating_system',
              label: 'Fotos der bestehenden Heizungsanlage',
              type: 'Image',
              required: true,
            },
          ],
        },
        {
          id: 'seg-hp-outdoor',
          title: 'Wärmepumpe: Aufstellort außen',
          items: [
            {
              id: 'hp_distance_neighbours',
              label: 'Abstand des Wärmepumpen-Aufstellorts zum Nachbargebäude',
              type: 'Radio',
              options: ['>50 m', '20–50 m', '10–20 m', '5–10 m', '<5 m'],
              required: true,
            },
            {
              id: 'photos_hp_location',
              label: 'Fotos des geplanten Außen-Aufstellorts',
              type: 'Image',
              required: true,
            },
            {
              id: 'visit_signature',
              label: 'Unterschrift Begehungsprotokoll',
              type: 'Signature',
              required: false,
            },
          ],
        },
      ],
    },
  ],
};

/**
 * Schema 2: Proves schema-agnostic execution in Act 4 of the 5-min demo ("Any checklist" stretch goal).
 */
export const WALLBOX_ELECTRICAL_SCHEMA: ChecklistSchema = {
  id: 'reonic-wallbox-check-v1',
  name: 'Elektro- & Wallbox-Vorabprüfung (2. Schema)',
  version: '1.0.0',
  source: 'custom-template',
  blocks: [
    {
      id: 'block-ev',
      title: 'Wallbox & Zählerplatz',
      segments: [
        {
          id: 'seg-ev-main',
          title: 'Ladeleistung & Zählerschrank',
          items: [
            {
              id: 'desired_charging_power',
              label: 'Gewünschte Ladeleistung',
              type: 'Radio',
              options: ['11 kW', '22 kW (genehmigungspflichtig)'],
              required: true,
            },
            {
              id: 'meter_cabinet_replacement',
              label: 'Muss der Zählerschrank ersetzt werden?',
              type: 'Radio',
              options: ['Ja', 'Nein', 'Nicht sicher'],
              required: true,
            },
            {
              id: 'photos_meter_cabinet',
              label: 'Fotos vom Zählerschrank',
              type: 'Image',
              required: true,
            },
            {
              id: 'cable_route_notes',
              label: 'Leitungsweg Keller zu Stellplatz / Garage',
              type: 'Freetext',
              required: true,
            },
          ],
        },
      ],
    },
  ],
};

export function flattenChecklistItems(schema: ChecklistSchema): ChecklistItemSchema[] {
  const out: ChecklistItemSchema[] = [];
  for (const block of schema.blocks) {
    for (const seg of block.segments) {
      for (const item of seg.items) {
        out.push(item);
      }
    }
  }
  return out;
}

export function getBuiltInSchemas(): ChecklistSchema[] {
  return [PV_HEATPUMP_SCHEMA, WALLBOX_ELECTRICAL_SCHEMA];
}

export function getSchemaById(
  schemaId?: string,
  extraSchemas: ChecklistSchema[] = [],
): ChecklistSchema {
  const all = [...extraSchemas, ...getBuiltInSchemas()];
  if (!schemaId) return all[0];
  return all.find((s) => s.id === schemaId) ?? all[0];
}
