export type Status = 'filled' | 'missing' | 'conflict' | 'needs_human';
export type Evidence = {
  id: string;
  type: 'photo' | 'transcript';
  label: string;
  excerpt?: string;
  timestamp?: string;
};
export type Answer = {
  id: string;
  label: string;
  value: string[];
  status: Status;
  evidenceIds: string[];
  note: string;
  humanEdited: boolean;
};
export type Media = {
  id: string;
  name: string;
  type: string;
  bytes: number;
  blob: Blob;
  createdAt: string;
};
export type Visit = {
  version: 1;
  id: string;
  mode: 'illustrative-demo';
  answers: Answer[];
  media: Media[];
  note: string;
};

export const evidence: Evidence[] = [
  { id: 'cabinet', type: 'photo', label: 'Zählerschrank · schematisches Beispiel' },
  { id: 'tank', type: 'photo', label: 'Warmwasserspeicher · schematisches Beispiel' },
  {
    id: 'conversation',
    type: 'transcript',
    label: 'Gespräch · erfundenes Beispiel',
    timestamp: '00:42',
    excerpt:
      '„Unter der Spüle haben wir einen kleinen Durchlauferhitzer. Ob der Speicher im Keller noch angeschlossen ist, weiß ich nicht.“',
  },
  { id: 'connection', type: 'photo', label: 'Hausanschlusskasten · schematisches Beispiel' },
];

export function createVisit(): Visit {
  return {
    version: 1,
    id: 'example-visit',
    mode: 'illustrative-demo',
    media: [],
    note: '',
    answers: [
      {
        id: 'hot-water',
        label: 'Wie wird Warmwasser erzeugt?',
        value: ['Durchlauferhitzer', 'Speicher: Nutzung unklar'],
        status: 'conflict',
        evidenceIds: ['tank', 'conversation'],
        note: 'Beide Anlagen können gleichzeitig genutzt werden. Anschluss und Nutzung des Speichers klären.',
        humanEdited: false,
      },
      {
        id: 'connection-photo',
        label: 'Foto vom Hausanschlusskasten',
        value: [],
        status: 'missing',
        evidenceIds: [],
        note: 'Ein Übersichtsbild ergänzen. Keine Abdeckung öffnen.',
        humanEdited: false,
      },
      {
        id: 'cabinet-review',
        label: 'Muss der Zählerschrank ersetzt werden?',
        value: ['Nicht sicher'],
        status: 'needs_human',
        evidenceIds: ['cabinet'],
        note: 'Im Beispiel sind Schraubsicherungen dargestellt. Eine Fachperson muss den Austauschbedarf prüfen.',
        humanEdited: false,
      },
    ],
  };
}

export function resolveHotWater(visit: Visit, selection: string[], note: string): Visit {
  if (!selection.length || !note.trim())
    throw new Error('Bitte eine Antwort wählen und die Klärung kurz begründen.');
  return {
    ...visit,
    answers: visit.answers.map((a) =>
      a.id === 'hot-water'
        ? { ...a, value: selection, status: 'filled', note: note.trim(), humanEdited: true }
        : a,
    ),
  };
}

export function addExamplePhoto(visit: Visit): Visit {
  return {
    ...visit,
    answers: visit.answers.map((a) =>
      a.id === 'connection-photo'
        ? {
            ...a,
            value: ['connection'],
            evidenceIds: ['connection'],
            status: 'filled',
            note: 'Schematischer Beleg im Demofall ergänzt; keine echte Aufnahme ausgewertet.',
            humanEdited: false,
          }
        : a,
    ),
  };
}

// Integration boundary: re-analysis must not silently replace a human correction.
export function mergeProposals(current: Answer[], proposals: Answer[]): Answer[] {
  return current.map((a) => (a.humanEdited ? a : (proposals.find((p) => p.id === a.id) ?? a)));
}

export function exportVisit(visit: Visit) {
  return {
    ...visit,
    exportedAt: new Date().toISOString(),
    notice:
      'Illustrativer Demofall. Keine KI-Auswertung. Export enthält Medien-Metadaten, nicht die Mediendateien.',
    media: visit.media.map(({ blob: _blob, ...metadata }) => metadata),
    evidence,
  };
}
