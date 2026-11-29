import { useEffect, useRef, useState } from 'react';
import { Camera, Check, Pencil } from 'lucide-react';
import { inferCameraGuideForItem } from './cameraGuide';
import type { BrainstormChecklistItem, BrainstormEvidence } from './brainstormingData';
import {
  EXAMPLE_PHOTO_GUIDE_QUERY,
  applyManualChecklistEntry,
  getInitialManualDraft,
  getManualDraftPlausibilityReason,
  isPhotoOnlyChecklistItem,
  isSignatureChecklistItem,
  shouldShowExamplePhoto,
  type ExamplePhotoKey,
} from './detailManualAndExampleLogic';
import { EXAMPLE_PHOTO_URL_BY_KEY } from './examplePhotos';
import { DictationField } from './DictationField';
import './detailManualAndExample.css';

const GENERIC_CAMERA_REQUIREMENT = 'Bauteil vollständig, scharf und gut ausgeleuchtet';

function resolveExampleRequirement(item: BrainstormChecklistItem, key: ExamplePhotoKey): string {
  const direct = inferCameraGuideForItem(item).requirement;
  if (direct !== GENERIC_CAMERA_REQUIREMENT) return direct;
  return inferCameraGuideForItem({
    id: EXAMPLE_PHOTO_GUIDE_QUERY[key],
    label: item.label,
  }).requirement;
}

/**
 * Example photo with a one-line instruction. Shown above the camera button so the
 * consultant sees how the photo should look before shooting. Never counts as evidence.
 */
export function ExamplePhotoGuide({
  item,
  exampleKey,
}: {
  item: BrainstormChecklistItem;
  exampleKey: ExamplePhotoKey;
}) {
  const requirement = resolveExampleRequirement(item, exampleKey);
  return (
    <div className="ap-example-photo" aria-label={`Beispielfoto für ${item.label}`}>
      <div className="ap-example-thumb">
        <img
          src={EXAMPLE_PHOTO_URL_BY_KEY[exampleKey]}
          alt={`Beispielfoto: ${item.label} (kein Beleg)`}
          loading="lazy"
          decoding="async"
        />
        <span className="ap-example-badge">Beispiel · kein Beleg</span>
      </div>
      <div className="ap-example-copy">
        <p className="ap-example-caption">Beispiel · so fotografieren</p>
        <p className="ap-example-req" title={requirement}>
          {requirement}
        </p>
      </div>
    </div>
  );
}

/**
 * Example photo as the top stage of an open photo point: it takes the place of the
 * empty camera placeholder, so the card below stays free for the actions.
 * Never counts as evidence.
 */
export function ExamplePhotoStage({
  item,
  exampleKey,
}: {
  item: BrainstormChecklistItem;
  exampleKey: ExamplePhotoKey;
}) {
  const requirement = resolveExampleRequirement(item, exampleKey);
  return (
    <figure className="ap-example-stage" aria-label={`Beispielfoto für ${item.label}`}>
      <img
        src={EXAMPLE_PHOTO_URL_BY_KEY[exampleKey]}
        alt={`Beispielfoto: ${item.label} (kein Beleg)`}
        decoding="async"
      />
      <span className="ap-example-badge">Beispiel · kein Beleg</span>
      <figcaption>
        <strong>So fotografieren</strong>
        <span>{requirement}</span>
      </figcaption>
    </figure>
  );
}

export function DetailItemManualAndExample({
  item,
  evidenceMap,
  strictPhotoOnlyHint,
  hideExamplePhoto = false,
  onSaveItem,
  onOpenCamera,
}: {
  item: BrainstormChecklistItem;
  evidenceMap: Record<string, BrainstormEvidence>;
  strictPhotoOnlyHint: boolean;
  /** True when the parent already shows the example above its camera button. */
  hideExamplePhoto?: boolean;
  onSaveItem: (updated: BrainstormChecklistItem) => void;
  onOpenCamera: (itemId: string) => void;
}) {
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [draft, setDraft] = useState<string>('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const isSignature = isSignatureChecklistItem(item);
  const isPhotoOnly = isPhotoOnlyChecklistItem(item, strictPhotoOnlyHint);
  const isEditing = editingItemId === item.id;
  const exampleKey = shouldShowExamplePhoto(item, evidenceMap);

  useEffect(() => {
    if (!isEditing) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    const len = input.value.length;
    input.setSelectionRange(len, len);
  }, [isEditing]);

  function openEditor() {
    setDraft(getInitialManualDraft(item, isPhotoOnly));
    setEditingItemId(item.id);
  }

  function closeEditor() {
    setEditingItemId(null);
    setDraft('');
  }

  function commitSave() {
    const updated = applyManualChecklistEntry(item, draft, { isPhotoOnly });
    if (!updated) return;
    onSaveItem(updated);
    setEditingItemId(null);
    setDraft('');
  }

  const showPhotoOnlyAction = isPhotoOnly && item.status !== 'filled';
  const showManualAnswerAction = !isPhotoOnly && !isSignature;

  if ((!exampleKey || hideExamplePhoto) && !showPhotoOnlyAction && !showManualAnswerAction) {
    return null;
  }

  const canSave = draft.trim().length > 0;
  const manualPlausibilityReason = isEditing
    ? getManualDraftPlausibilityReason(item, draft, { isPhotoOnly })
    : null;
  const photoOnlyDeferred = isPhotoOnly && item.humanEdited && item.status === 'needs_human';

  return (
    <div className="ap-detail-assist">
      {exampleKey && !hideExamplePhoto && <ExamplePhotoGuide item={item} exampleKey={exampleKey} />}

      {photoOnlyDeferred && !isEditing && (
        <div className="ap-detail-manual-deferred-note">
          <strong>Vor Ort nicht möglich · Vermerk geschützt</strong>
          <span>Bleibt für die Fachprüfung offen (ohne Foto kein Haken).</span>
        </div>
      )}

      {(showPhotoOnlyAction || showManualAnswerAction) &&
        (isEditing ? (
          <form
            className="ap-detail-manual-editor"
            onSubmit={(e) => {
              e.preventDefault();
              commitSave();
            }}
          >
            <label className="ap-detail-manual-label" htmlFor={`ap-manual-input-${item.id}`}>
              {isPhotoOnly ? 'Warum ist das Foto vor Ort nicht möglich?' : 'Antwort des Beraters'}
            </label>
            <DictationField
              value={draft}
              onChange={setDraft}
              fieldLabel={
                isPhotoOnly ? 'Grund, warum kein Foto möglich ist' : 'Antwort des Beraters'
              }
            >
              <input
                ref={inputRef}
                id={`ap-manual-input-${item.id}`}
                type="text"
                className="ap-detail-manual-input"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    closeEditor();
                  }
                }}
                placeholder={isPhotoOnly ? 'z. B. Raum verschlossen' : 'Antwort eintragen …'}
                autoComplete="off"
              />
            </DictationField>
            {manualPlausibilityReason ? (
              <p className="ap-detail-manual-plausibility" role="status">
                {manualPlausibilityReason}
              </p>
            ) : null}
            <div className="ap-detail-manual-actions">
              <button type="button" className="ap-detail-manual-cancel" onClick={closeEditor}>
                Abbrechen
              </button>
              <button type="submit" className="ap-detail-manual-save" disabled={!canSave}>
                <Check size={15} strokeWidth={2.5} aria-hidden="true" />
                <span>Speichern</span>
              </button>
            </div>
          </form>
        ) : (
          <div className="ap-detail-manual-row">
            <button type="button" className="ap-detail-manual-trigger" onClick={openEditor}>
              <Pencil size={13} strokeWidth={2} aria-hidden="true" />
              <span>
                {isPhotoOnly
                  ? photoOnlyDeferred
                    ? 'Grund bearbeiten'
                    : 'Vor Ort nicht möglich'
                  : item.status === 'filled'
                    ? 'Antwort ändern'
                    : 'Antwort selbst eintragen'}
              </span>
            </button>
            {photoOnlyDeferred && (
              <button
                type="button"
                className="ap-detail-manual-trigger"
                onClick={() => onOpenCamera(item.id)}
              >
                <Camera size={13} strokeWidth={2} aria-hidden="true" />
                <span>Foto aufnehmen</span>
              </button>
            )}
          </div>
        ))}
    </div>
  );
}
