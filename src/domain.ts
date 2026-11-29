export type Status = 'filled' | 'missing' | 'conflict' | 'needs_human';
export type Evidence = {
  id: string;
  type: 'photo' | 'transcript';
  label: string;
  excerpt?: string;
  timestamp?: string;
};
export type ConflictingProposal = {
  value: string[];
  status: Status;
  evidenceIds: string[];
  note: string;
};
export type Answer = {
  id: string;
  label: string;
  value: string[];
  status: Status;
  evidenceIds: string[];
  note: string;
  humanEdited: boolean;
  conflictingProposal?: ConflictingProposal;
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

function normalizeAnswerValues(values: readonly string[]): string {
  return JSON.stringify(
    values
      .map((v) => v.trim().toLowerCase().replace(/[–—]/g, '-'))
      .filter(Boolean)
      .sort(),
  );
}

// Integration boundary: re-analysis must never silently overwrite a human correction,
// and any conflicting proposal (different normalized value or status === 'conflict') MUST
// surface visibly regardless of whether new evidenceIds arrived.
export function mergeProposals(current: Answer[], proposals: Answer[]): Answer[] {
  return current.map((a) => {
    const proposal = proposals.find((p) => p.id === a.id);
    if (!a.humanEdited) return proposal ?? a;
    if (!proposal) return a;

    const knownEvidence = new Set(a.evidenceIds);
    const newEvidenceIds = Array.from(
      new Set(proposal.evidenceIds.filter((id) => id && !knownEvidence.has(id))),
    );

    const proposalHasDifferentValue =
      proposal.value.length > 0 &&
      normalizeAnswerValues(proposal.value) !== normalizeAnswerValues(a.value);
    const hasConflict = proposal.status === 'conflict' || proposalHasDifferentValue;

    if (!hasConflict) {
      return newEvidenceIds.length > 0
        ? { ...a, evidenceIds: [...a.evidenceIds, ...newEvidenceIds] }
        : a;
    }

    const proposalSummary =
      proposal.value.length > 0
        ? proposal.value.join(', ')
        : proposal.note.trim() || 'Widersprüchlicher Befund';
    const evidenceLabel =
      newEvidenceIds.length > 0
        ? newEvidenceIds.join(', ')
        : proposal.evidenceIds.length > 0
          ? proposal.evidenceIds.join(', ')
          : 'Re-Analyse';
    const conflictCore = `Vorschlag „${proposalSummary}“ weicht von menschlicher Korrektur ab — bitte erneut prüfen.`;
    const conflictNotice = `Neuer Konflikt aus Re-Analyse (${evidenceLabel}): ${conflictCore}`;
    const trimmedNote = a.note.trim();
    const alreadyNoted = trimmedNote.includes(conflictNotice) || trimmedNote.includes(conflictCore);
    const note = alreadyNoted
      ? a.note
      : trimmedNote
        ? `${trimmedNote} | ${conflictNotice}`
        : conflictNotice;

    return {
      ...a,
      status: 'conflict',
      evidenceIds: [...a.evidenceIds, ...newEvidenceIds],
      note,
      humanEdited: true,
      conflictingProposal: {
        value: [...proposal.value],
        status: proposal.status,
        evidenceIds: [...proposal.evidenceIds],
        note: proposal.note,
      },
    };
  });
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
