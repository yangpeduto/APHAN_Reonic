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
    id: 'conv_empty_conduit',
    label: 'Gibt es ein Leerrohr vom Dach in den Keller?',
    zoneId: 'dach',
    scopes: ['solar'],
    itemType: 'Radio',
    alreadyAsked: /leerrohr|kabelweg.*dach|empty conduit/i,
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
    id: 'conv_backup_power',
    label: 'Ist Notstrom bei Stromausfall gewünscht?',
    zoneId: 'keller',
    scopes: ['solar'],
    itemType: 'Radio',
    alreadyAsked: /notstrom|ersatzstrom|backup power|emergency power/i,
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
    // Heat load comes from fuel use and the building, not from photos.
    id: 'conv_heating_fuel',
    label: 'Womit wird aktuell geheizt?',
    zoneId: 'keller',
    scopes: ['heatpump'],
    itemType: 'Freetext',
    alreadyAsked: /womit.*geheizt|brennstoff|energieträger|heating fuel|type of heating/i,
  },
  {
    id: 'conv_heating_consumption',
    label: 'Wie hoch war der Heizverbrauch pro Jahr (Gas in kWh, Öl in Litern)?',
    zoneId: 'keller',
    scopes: ['heatpump'],
    itemType: 'Freetext',
    alreadyAsked: /heizverbrauch|gasverbrauch|ölverbrauch|heating consumption|fuel consumption/i,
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
  if (items.length === 0) return items;

  // Optional Reonic conversation fields that were not mentioned in photos or transcript arrive
  // with `needs_human` + empty value/evidence; treat matched unanswered topics (e.g. birth date)
  // as genuinely open (`missing`) so they can be asked and ticked off cleanly in conversation.
  let normalizedChanged = false;
  const normalizedItems = items.map((it): BrainstormChecklistItem => {
    if (
      it.status === 'needs_human' &&
      it.value.length === 0 &&
      it.evidenceIds.length === 0 &&
      !it.humanEdited &&
      !it.pendingAudioEvidenceState &&
      it.itemType !== 'Image' &&
      it.itemType !== 'Signature' &&
      CONVERSATION_QUESTIONS.some((q) => q.alreadyAsked.test(it.label))
    ) {
      normalizedChanged = true;
      return {
        ...it,
        status: 'missing',
        shortValue: '',
        note: '',
      };
    }
    return it;
  });

  const existingIds = new Set(normalizedItems.map((it) => it.id));
  const extra = CONVERSATION_QUESTIONS.filter(
    (q) => !existingIds.has(q.id) && !normalizedItems.some((it) => q.alreadyAsked.test(it.label)),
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
  if (!normalizedChanged && extra.length === 0) return items;
  return extra.length > 0 ? [...normalizedItems, ...extra] : normalizedItems;
}
