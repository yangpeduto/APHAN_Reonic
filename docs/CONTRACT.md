# Datenvertrag v0 — zur gemeinsamen Abstimmung

**Eigener Entwurf, nicht Reonics Originalschema.** Erst den Adapter gegen die echte `schema.json` bauen, sobald sie vorliegt. Das Original wird nicht aus diesem Beispiel abgeleitet.

Frontend und lokale Demo verwenden `src/domain.ts`. IDs bleiben über Analyse und Korrektur stabil.

```ts
type AnalysisRequest = {
  visitId: string;
  checklistVersion: string;
  photos: { id: string; mediaId: string }[];
  transcript: { id: string; speaker: string; startSeconds: number; text: string }[];
};
type Answer = {
  id: string; // Checklist item ID
  label: string;
  value: string[]; // v0 simplification; adapter must honor official item types
  status: 'filled' | 'missing' | 'conflict' | 'needs_human';
  evidenceIds: string[];
  note: string;
  humanEdited: boolean;
};
```

Geplante Grenze: `analyzeVisit(request)` → Ergebnis mit Antworten, Quellen und Warnungen. Transport und Server-Routen erst bei gemeinsamer Integration festlegen. Im Repo existiert noch kein Analyse-Endpunkt. Der Server bekommt tatsächliche Medieninhalte über einen noch zu bauenden Upload; IDs alleine reichen nicht.

Regeln:

- Jede referenzierte Quelle muss zum Besuch gehören. Kein frei erfundenes Zitat, keine fremde Datei.
- `filled` erfordert sachliche Belege oder eine nachvollziehbare menschliche Korrektur. Eine Konfidenzzahl ersetzt keinen Beleg.
- `missing` enthält keinen geratenen Wert.
- `conflict` bewahrt beide Quellen und erklärt, was zu klären ist.
- Änderungen durch Menschen werden bei erneuter Analyse nicht still überschrieben; `mergeProposals` schützt sie. Ein späterer Konflikt muss zusätzlich angezeigt werden, nicht verborgen bleiben.
- Originalfoto und Video-Zeitstempel erhalten. Klassifikation nicht aus sprechenden Dateinamen ableiten.
- Echte Signaturen werden ausschließlich durch Menschen vorgenommen.
- API-Keys serverseitig. Keine `VITE_GEMINI_API_KEY`-Variable; Frontend-Builds sind öffentlich lesbar.
