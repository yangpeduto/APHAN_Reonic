import type { BrainstormChecklistItem, VisitScopeTag, ZoneId } from './brainstormingData.ts';

/**
 * Questions a consultant asks in every PV / heat pump visit that the compact built-in schema
 * does not cover. They start open (no value, no evidence) and are only filled by the
 * conversation or by hand, like every other point. A point is skipped when the checklist
 * already asks the same thing (e.g. Reonic's own "Customer's date of birth").
 */
const CONVERSATION_QUESTIONS: {
  id: string;
  label: string;
  zoneId: ZoneId;
  scopes: VisitScopeTag[];
  itemType: 'Radio' | 'Freetext';
  alreadyAsked: RegExp;
}[] = [
  {
    id: 'conv_birth_date',
    label: 'Wie lautet das Geburtsdatum für den Netzantrag?',
    zoneId: 'wohnraum',
    scopes: ['solar', 'heatpump'],
    itemType: 'Freetext',
    alreadyAsked: /geburt|date of birth/i,
  },
  {
    id: 'conv_ownership',
    label: 'Sind Sie Eigentümer des Hauses?',
    zoneId: 'wohnraum',
    scopes: ['solar', 'heatpump'],
    itemType: 'Radio',
    alreadyAsked: /eigent|ownership/i,
  },
  {
    id: 'conv_building_year',
    label: 'In welchem Jahr wurde das Haus gebaut?',
    zoneId: 'aussen',
    scopes: ['solar', 'heatpump'],
    itemType: 'Freetext',
    alreadyAsked: /baujahr|gebaut|year of construction/i,
  },
  {
    id: 'conv_annual_consumption',
    label: 'Wie hoch ist der jährliche Stromverbrauch in kWh?',
    zoneId: 'keller',
    scopes: ['solar'],
    itemType: 'Freetext',
    alreadyAsked: /stromverbrauch|electricity consumption/i,
  },
  {
    id: 'conv_system_size',
    label: 'Welche Anlagengröße in kWp ist gewünscht?',
    zoneId: 'dach',
    scopes: ['solar'],
    itemType: 'Freetext',
    alreadyAsked: /anlagengr|system size|kwp/i,
  },
  {
    id: 'conv_roof_pitch',
    label: 'Wie steil ist die Dachneigung?',
    zoneId: 'dach',
    scopes: ['solar'],
    itemType: 'Freetext',
    alreadyAsked: /dachneigung|roof pitch/i,
  },
  {
    id: 'conv_battery',
    label: 'Ist ein Batteriespeicher gewünscht?',
    zoneId: 'keller',
    scopes: ['solar'],
    itemType: 'Radio',
    alreadyAsked: /speicher gewünscht|battery/i,
  },
  {
    id: 'conv_energy_management',
    label: 'Ist ein Energiemanagement gewünscht?',
    zoneId: 'wohnraum',
    scopes: ['solar', 'heatpump'],
    itemType: 'Radio',
    alreadyAsked: /energiemanagement|energy management/i,
  },
  {
    id: 'conv_living_area',
    label: 'Wie groß ist die beheizte Wohnfläche in m²?',
    zoneId: 'wohnraum',
    scopes: ['heatpump'],
    itemType: 'Freetext',
    alreadyAsked: /wohnfläche|living area/i,
  },
  {
    id: 'conv_heat_distribution',
    label: 'Heizkörper oder Fußbodenheizung?',
    zoneId: 'wohnraum',
    scopes: ['heatpump'],
    itemType: 'Radio',
    alreadyAsked: /wärmeverteilung|fußbodenheizung|heat distribution|underfloor/i,
  },
  {
    id: 'conv_competing_offer',
    label: 'Liegt schon ein Vergleichsangebot vor?',
    zoneId: 'wohnraum',
    scopes: ['solar', 'heatpump'],
    itemType: 'Radio',
    alreadyAsked: /vergleichsangebot|competing offer/i,
  },
];

export function withConversationQuestions(
  items: BrainstormChecklistItem[],
): BrainstormChecklistItem[] {
  // Only the compact built-in schema (about 14 points) runs out of questions. Reonic's full
  // checklist (60+ points) already asks all of this, so it stays exactly as delivered.
  if (items.length === 0 || items.length >= 30) return items;
  const existingIds = new Set(items.map((it) => it.id));
  const extra = CONVERSATION_QUESTIONS.filter(
    (q) => !existingIds.has(q.id) && !items.some((it) => q.alreadyAsked.test(it.label)),
  ).map((q): BrainstormChecklistItem => ({
    id: q.id,
    zoneId: q.zoneId,
    scopes: q.scopes,
    itemType: q.itemType,
    label: q.label,
    shortValue: '',
    value: [],
    status: 'missing',
    evidenceIds: [],
    note: '',
    humanEdited: false,
    required: true,
  }));
  return extra.length > 0 ? [...items, ...extra] : items;
}
