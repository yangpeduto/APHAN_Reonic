import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { BRAINSTORM_ZONES, type BrainstormChecklistItem, type ZoneId } from './brainstormingData';

export type VoiceNoteSpeaker = 'Berater' | 'Kunde';

export type NextQuestionCardProps = {
  scopedItems: BrainstormChecklistItem[];
  activeZone: ZoneId | 'all';
  liveWaveBars: number[];
  recordingMemo: boolean;
  onOpenItem: (item: BrainstormChecklistItem) => void;
  latestVoiceNoteText?: string;
  latestVoiceNoteSpeaker?: VoiceNoteSpeaker;
  onUpdateVoiceNote?: (nextText: string, speaker: VoiceNoteSpeaker) => void;
};

const KNOWN_QUESTION_BY_ID: Record<string, string> = {
  'hot-water': 'Wie wird das Warmwasser erzeugt?',
  hot_water_supply: 'Wie wird das Warmwasser erzeugt?',
  'outdoor-location': 'Wo steht die Außeneinheit?',
  photos_hp_location: 'Wo steht die Außeneinheit?',
  'hak-photo': 'Wo sitzt der Hausanschlusskasten?',
  photo_house_connection_box: 'Wo sitzt der Hausanschlusskasten?',
  'meter-cabinet': 'Muss der Zählerschrank ersetzt werden?',
  meter_cabinet_replacement: 'Muss der Zählerschrank ersetzt werden?',
  'roof-garage': 'Welche Dacheindeckung liegt vor?',
  roof_tile_type: 'Welche Dacheindeckung liegt vor?',
  hp_distance_neighbours: 'Abstand zum Nachbargebäude?',
  'heat-distribution': 'Wie wird die Wärme im Haus verteilt?',
};

const STATUS_PRIORITY: Record<BrainstormChecklistItem['status'], number> = {
  conflict: 0,
  missing: 1,
  needs_human: 2,
  filled: 3,
};

const ZONE_TITLE_BY_ID: Record<ZoneId, string> = BRAINSTORM_ZONES.reduce(
  (acc, zone) => {
    acc[zone.id] = zone.title;
    return acc;
  },
  {
    dach: 'Dach',
    keller: 'Keller',
    wohnraum: 'Wohnraum',
    aussen: 'Außen',
  } as Record<ZoneId, string>,
);

const MAX_CONCISE_LENGTH = 58;
const MAX_THREE_LINE_LENGTH = 76;

function truncateAtWordBoundary(
  text: string,
  maxChars: number,
  appendQuestionMark: boolean,
): string {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return text;

  let result = '';
  for (const word of words) {
    const candidate = result ? `${result} ${word}` : word;
    if (candidate.length > maxChars && result.length > 0) {
      break;
    }
    result = candidate;
  }

  const cleaned = result.replace(/[,;:\-–—/]+$/u, '').trim();
  if (appendQuestionMark) {
    return cleaned.endsWith('?') ? cleaned : `${cleaned}?`;
  }
  return cleaned.endsWith('…') ? cleaned : `${cleaned}…`;
}

/**
 * Converts any checklist item (including long schema.json labels) into a natural,
 * scannable German question for field technicians without mid-word clipping.
 */
export function formatConciseQuestion(item: BrainstormChecklistItem): string {
  const mapped = KNOWN_QUESTION_BY_ID[item.id];
  if (mapped) return mapped;

  const raw = item.label.replace(/\s+/g, ' ').trim();
  if (!raw) return 'Offenen Punkt prüfen';

  const alreadyQuestion = /\?\s*$/.test(raw);
  let text = raw;

  if (text.length > MAX_CONCISE_LENGTH) {
    // 1) Remove parenthetical clarifications first
    text = text
      .replace(/\s*\([^)]*\)/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  if (text.length > MAX_CONCISE_LENGTH) {
    // 2) Trim verbose prefixes & filler words common in form schemas
    text = text
      .replace(/^(bitte\s+(angeben|prüfen|klären|dokumentieren)[,:]?\s+)/i, '')
      .replace(/^(bitte\s+|angabe(n)?\s+zu(m|r)?\s+|informationen\s+zu(m|r)?\s+)/i, '')
      .replace(
        /\b(bitte|aktuell|gegebenenfalls|ggf\.|eventuell|evtl\.|möglichst|genau|entsprechend|vorhandene[rns]?|bestehende[rns]?)\b/gi,
        '',
      )
      .replace(/\s+([?,.:;])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
  }

  if (text.length > 0) {
    text = text.charAt(0).toUpperCase() + text.slice(1);
  }

  if (text.length > MAX_THREE_LINE_LENGTH) {
    return truncateAtWordBoundary(text, MAX_THREE_LINE_LENGTH - 1, alreadyQuestion);
  }

  if (alreadyQuestion) {
    return text.endsWith('?') ? text : `${text}?`;
  }

  if (/prüfen$/i.test(text)) {
    return text;
  }

  const withCheck = `${text} prüfen`;
  if (withCheck.length > MAX_THREE_LINE_LENGTH) {
    return truncateAtWordBoundary(text, MAX_THREE_LINE_LENGTH - 1, false);
  }
  return withCheck;
}

/**
 * Returns open checklist items ordered strictly by priority (conflict -> missing -> needs_human).
 * When a specific zone is active, open items in that zone come first; if none are open there,
 * the remaining open items of the visit are returned.
 */
export function getOrderedOpenQuestions(
  scopedItems: BrainstormChecklistItem[],
  activeZone: ZoneId | 'all',
): BrainstormChecklistItem[] {
  const openItems = scopedItems.filter((item) => item.status !== 'filled');
  const sortByPriority = (list: BrainstormChecklistItem[]) =>
    [...list].sort((a, b) => (STATUS_PRIORITY[a.status] ?? 3) - (STATUS_PRIORITY[b.status] ?? 3));

  if (activeZone === 'all') {
    return sortByPriority(openItems);
  }

  const inZone = sortByPriority(openItems.filter((item) => item.zoneId === activeZone));
  const otherZones = sortByPriority(openItems.filter((item) => item.zoneId !== activeZone));
  return inZone.length > 0 ? [...inZone, ...otherZones] : otherZones;
}

function getHeadlineFontSize(text: string): string {
  if (text.length <= 34) return '21px';
  if (text.length <= 54) return '18.5px';
  return '16.5px';
}

export function NextQuestionCard({
  scopedItems,
  activeZone,
  liveWaveBars,
  recordingMemo,
  onOpenItem,
  latestVoiceNoteText,
  latestVoiceNoteSpeaker = 'Berater',
  onUpdateVoiceNote,
}: NextQuestionCardProps) {
  const openQuestions = useMemo(
    () => getOrderedOpenQuestions(scopedItems, activeZone),
    [scopedItems, activeZone],
  );

  const [activeIndex, setActiveIndex] = useState(0);
  const [editingNote, setEditingNote] = useState(false);
  const [draftNote, setDraftNote] = useState(latestVoiceNoteText ?? '');
  const [speaker, setSpeaker] = useState<VoiceNoteSpeaker>(latestVoiceNoteSpeaker);

  useEffect(() => {
    setActiveIndex(0);
  }, [activeZone]);

  useEffect(() => {
    setDraftNote(latestVoiceNoteText ?? '');
  }, [latestVoiceNoteText]);

  useEffect(() => {
    setSpeaker(latestVoiceNoteSpeaker);
  }, [latestVoiceNoteSpeaker]);

  const safeIndex = openQuestions.length > 0 ? Math.min(activeIndex, openQuestions.length - 1) : 0;
  const currentQuestion = openQuestions[safeIndex] ?? null;

  const headline = currentQuestion
    ? formatConciseQuestion(currentQuestion)
    : 'Alle Punkte mit Originalbeleg verknüpft';

  const eyebrow = currentQuestion
    ? `Nächste Frage · ${ZONE_TITLE_BY_ID[currentQuestion.zoneId] ?? currentQuestion.zoneId}`
    : 'Begehung vollständig';

  const showVoiceNoteBox = Boolean(
    editingNote || (latestVoiceNoteText && latestVoiceNoteText.trim().length > 0),
  );

  function stepQuestion(delta: number, e: MouseEvent<HTMLButtonElement>) {
    e.stopPropagation();
    if (openQuestions.length <= 1) return;
    setActiveIndex((prev) => {
      const base = Math.min(prev, openQuestions.length - 1);
      return (base + delta + openQuestions.length) % openQuestions.length;
    });
  }

  function handleCardKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target !== e.currentTarget) return;
    if ((e.key === 'Enter' || e.key === ' ') && currentQuestion) {
      e.preventDefault();
      onOpenItem(currentQuestion);
    }
  }

  function handleSpeakerChange(nextSpeaker: VoiceNoteSpeaker) {
    setSpeaker(nextSpeaker);
    onUpdateVoiceNote?.(draftNote.trim(), nextSpeaker);
  }

  function saveVoiceNote() {
    const cleaned = draftNote.trim();
    setDraftNote(cleaned);
    setEditingNote(false);
    onUpdateVoiceNote?.(cleaned, speaker);
  }

  function cancelVoiceNoteEdit() {
    setDraftNote(latestVoiceNoteText ?? '');
    setEditingNote(false);
  }

  return (
    <div
      className="ap-question-card"
      role="button"
      tabIndex={currentQuestion ? 0 : -1}
      style={{ boxSizing: 'border-box', minWidth: 0 }}
      onClick={() => {
        if (currentQuestion) onOpenItem(currentQuestion);
      }}
      onKeyDown={handleCardKeyDown}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 10,
          minWidth: 0,
        }}
      >
        <span
          className="ap-eyebrow"
          style={{
            marginBottom: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {eyebrow}
        </span>

        {openQuestions.length > 1 && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              flexShrink: 0,
              padding: '2px 4px',
              borderRadius: 999,
              background: 'var(--ap-stone-pill)',
              border: '1px solid var(--ap-stone-line)',
            }}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label="Vorherige offene Frage"
              onClick={(e) => stepQuestion(-1, e)}
              style={{
                width: 24,
                height: 24,
                minHeight: 24,
                padding: 0,
                border: 0,
                borderRadius: '50%',
                background: 'transparent',
                color: 'var(--ap-ink)',
                fontSize: 15,
                lineHeight: 1,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              ‹
            </button>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 600,
                color: 'var(--ap-ink-soft)',
                padding: '0 2px',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {safeIndex + 1}/{openQuestions.length}
            </span>
            <button
              type="button"
              aria-label="Nächste offene Frage"
              onClick={(e) => stepQuestion(1, e)}
              style={{
                width: 24,
                height: 24,
                minHeight: 24,
                padding: 0,
                border: 0,
                borderRadius: '50%',
                background: 'transparent',
                color: 'var(--ap-ink)',
                fontSize: 15,
                lineHeight: 1,
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              }}
            >
              ›
            </button>
          </div>
        )}
      </div>

      <h2
        className="ap-question-headline"
        style={{
          fontSize: getHeadlineFontSize(headline),
          lineHeight: 1.24,
          overflowWrap: 'anywhere',
          margin: 0,
        }}
      >
        {headline}
      </h2>

      <div className={`ap-waveform ${recordingMemo ? 'live' : ''}`} aria-hidden="true">
        {liveWaveBars.map((h, i) => (
          <span key={i} style={{ height: `${h}px` }} />
        ))}
      </div>

      {showVoiceNoteBox && (
        <div
          style={{
            marginTop: 14,
            paddingTop: 12,
            borderTop: '1px solid var(--ap-stone-line)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            minWidth: 0,
            boxSizing: 'border-box',
          }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <div
              role="group"
              aria-label="Sprecher der Sprachnotiz"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 2,
                padding: 2,
                borderRadius: 999,
                background: 'var(--ap-stone-pill)',
                border: '1px solid var(--ap-stone-line)',
              }}
            >
              {(['Berater', 'Kunde'] as const).map((role) => {
                const active = speaker === role;
                return (
                  <button
                    key={role}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleSpeakerChange(role)}
                    style={{
                      minHeight: 24,
                      padding: '2px 9px',
                      borderRadius: 999,
                      border: 0,
                      background: active ? '#111113' : 'transparent',
                      color: active ? '#ffffff' : 'var(--ap-ink-soft)',
                      fontSize: 11.5,
                      fontWeight: active ? 600 : 500,
                      cursor: 'pointer',
                    }}
                  >
                    {role}
                  </button>
                );
              })}
            </div>

            {editingNote ? (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  onClick={cancelVoiceNoteEdit}
                  style={{
                    minHeight: 24,
                    padding: '2px 8px',
                    borderRadius: 999,
                    border: '1px solid var(--ap-stone-line)',
                    background: 'transparent',
                    color: 'var(--ap-ink-soft)',
                    fontSize: 11.5,
                    fontWeight: 500,
                    cursor: 'pointer',
                  }}
                >
                  Abbrechen
                </button>
                <button
                  type="button"
                  onClick={saveVoiceNote}
                  style={{
                    minHeight: 24,
                    padding: '2px 10px',
                    borderRadius: 999,
                    border: 0,
                    background: '#111113',
                    color: '#ffffff',
                    fontSize: 11.5,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Speichern
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setEditingNote(true)}
                style={{
                  minHeight: 24,
                  padding: '2px 8px',
                  borderRadius: 999,
                  border: '1px solid var(--ap-stone-line)',
                  background: 'transparent',
                  color: 'var(--ap-ink-soft)',
                  fontSize: 11.5,
                  fontWeight: 550,
                  cursor: 'pointer',
                }}
              >
                Text korrigieren
              </button>
            )}
          </div>

          {editingNote ? (
            <input
              type="text"
              value={draftNote}
              aria-label="Transkribierten Satz korrigieren"
              autoFocus
              onChange={(e) => setDraftNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  saveVoiceNote();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  cancelVoiceNoteEdit();
                }
              }}
              style={{
                width: '100%',
                minWidth: 0,
                boxSizing: 'border-box',
                padding: '7px 10px',
                borderRadius: 10,
                border: '1px solid rgba(9, 9, 11, 0.24)',
                background: '#ffffff',
                color: '#09090b',
                fontSize: 13,
                lineHeight: 1.35,
                outline: 'none',
              }}
            />
          ) : (
            <p
              style={{
                margin: 0,
                fontSize: 13,
                lineHeight: 1.4,
                color: 'var(--ap-ink-soft)',
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
                overflowWrap: 'anywhere',
              }}
            >
              „{draftNote}“
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default NextQuestionCard;
