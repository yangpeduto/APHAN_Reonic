export type ConflictCardProps = {
  title: string;
  photoSourceLabel: string;
  photoValue: string;
  transcriptSourceLabel: string;
  transcriptValue: string;
  onResolve: (choiceLabel: string) => void;
};

export function ConflictCard({
  title,
  photoSourceLabel,
  photoValue,
  transcriptSourceLabel,
  transcriptValue,
  onResolve,
}: ConflictCardProps) {
  return (
    <div
      className="ap-detail-card"
      style={{
        boxSizing: 'border-box',
        minWidth: 0,
      }}
    >
      <div className="ap-detail-meta">
        <span className="ap-eyebrow">Widerspruch</span>
        <span className="ap-demo-tag">Demo</span>
      </div>

      <h3 style={{ marginBottom: 14, overflowWrap: 'anywhere' }}>{title}</h3>

      <div className="ap-conflict-grid" style={{ minWidth: 0 }}>
        <button
          type="button"
          className="ap-choice-card primary"
          style={{
            boxSizing: 'border-box',
            minWidth: 0,
            background: '#111113',
            color: '#ffffff',
            borderColor: '#111113',
            cursor: 'pointer',
          }}
          onClick={() => onResolve(photoValue)}
        >
          <span
            className="ap-choice-kicker"
            style={{ color: '#d4d4d8', opacity: 1, overflowWrap: 'anywhere' }}
          >
            {photoSourceLabel}
          </span>
          <strong style={{ overflowWrap: 'anywhere' }}>{photoValue}</strong>
          <span className="ap-choice-cta" style={{ color: '#ffffff' }}>
            Übernehmen →
          </span>
        </button>

        <button
          type="button"
          className="ap-choice-card"
          style={{
            boxSizing: 'border-box',
            minWidth: 0,
            background: '#ffffff',
            color: '#09090b',
            borderColor: 'rgba(9, 9, 11, 0.16)',
            cursor: 'pointer',
          }}
          onClick={() => onResolve(transcriptValue)}
        >
          <span
            className="ap-choice-kicker"
            style={{ color: '#52525b', opacity: 1, overflowWrap: 'anywhere' }}
          >
            {transcriptSourceLabel}
          </span>
          <strong style={{ overflowWrap: 'anywhere' }}>{transcriptValue}</strong>
          <span className="ap-choice-cta" style={{ color: '#09090b' }}>
            Übernehmen →
          </span>
        </button>
      </div>
    </div>
  );
}

export default ConflictCard;
