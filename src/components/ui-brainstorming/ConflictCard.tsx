import { Camera, Mic } from 'lucide-react';

export type ConflictCardProps = {
  title: string;
  photoSourceLabel: string;
  photoValue: string;
  photoDetail?: string;
  transcriptSourceLabel: string;
  transcriptValue: string;
  transcriptDetail?: string;
  sourceTag?: string;
  embedded?: boolean;
  onResolve: (choiceLabel: string) => void;
};

export function ConflictCard({
  title,
  photoSourceLabel,
  photoValue,
  photoDetail,
  transcriptSourceLabel,
  transcriptValue,
  transcriptDetail,
  sourceTag,
  embedded = false,
  onResolve,
}: ConflictCardProps) {
  const grid = (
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
          <Camera size={13} strokeWidth={2} />
          <span>{photoSourceLabel}</span>
        </span>
        <strong style={{ overflowWrap: 'anywhere' }}>{photoValue}</strong>
        {photoDetail && (
          <span className="ap-choice-detail" style={{ color: '#e4e4e7' }}>
            {photoDetail}
          </span>
        )}
        <span className="ap-choice-cta" style={{ color: '#ffffff' }}>
          Foto bestätigen →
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
          <Mic size={13} strokeWidth={2} />
          <span>{transcriptSourceLabel}</span>
        </span>
        <strong style={{ overflowWrap: 'anywhere' }}>{transcriptValue}</strong>
        {transcriptDetail && (
          <span className="ap-choice-detail" style={{ color: '#52525b' }}>
            {transcriptDetail}
          </span>
        )}
        <span className="ap-choice-cta" style={{ color: '#09090b' }}>
          Aussage bestätigen →
        </span>
      </button>
    </div>
  );

  if (embedded) {
    return grid;
  }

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
        {sourceTag && <span className="ap-demo-tag">{sourceTag}</span>}
      </div>

      <h3 style={{ marginBottom: 14, overflowWrap: 'anywhere' }}>{title}</h3>

      {grid}
    </div>
  );
}

export default ConflictCard;
