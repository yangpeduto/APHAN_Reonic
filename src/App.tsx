import { useEffect, useState } from 'react';
import {
  addExamplePhoto,
  createVisit,
  evidence,
  exportVisit,
  resolveHotWater,
  type Media,
} from './domain';
import { loadVisit, saveVisit } from './storage';
import { EvidenceDrawing } from './components/EvidenceDrawing';

const labels = {
  filled: 'Belegt',
  missing: 'Aufnahme fehlt',
  conflict: 'Bitte klären',
  needs_human: 'Fachperson prüfen lassen',
};

export default function App() {
  const [visit, setVisit] = useState(createVisit);
  const [loaded, setLoaded] = useState(false);
  const [storage, setStorage] = useState('Lokalen Speicher öffnen …');
  const [tab, setTab] = useState('review');
  const [source, setSource] = useState('tank');
  const [online, setOnline] = useState(navigator.onLine);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [mediaPreview, setMediaPreview] = useState<Media>();

  useEffect(() => {
    let active = true;
    loadVisit()
      .then((saved) => {
        if (active && saved) setVisit(saved);
      })
      .catch(() => {
        if (active)
          setMessage('Lokaler Speicher nicht verfügbar. Änderungen können verloren gehen.');
      })
      .finally(() => {
        if (active) setLoaded(true);
      });
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      active = false;
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  useEffect(() => {
    if (!loaded) return;
    let active = true;
    setStorage('Wird lokal gespeichert …');
    saveVisit(visit)
      .then(() => {
        if (active) setStorage('Lokal gespeichert');
      })
      .catch(() => {
        if (active) setStorage('Nicht gespeichert — bitte Speicherplatz und Browser prüfen');
      });
    return () => {
      active = false;
    };
  }, [visit, loaded]);

  const isOffline = !online || simulatedOffline;
  const selectedSource = evidence.find((e) => e.id === source)!;
  const open = visit.answers.filter((a) => a.status !== 'filled').length;

  async function importMedia(files: FileList | null) {
    if (!files) return;
    const accepted: Media[] = [];
    const rejected: string[] = [];
    for (const file of Array.from(files)) {
      if (!/^(image|video|audio)\//.test(file.type) || file.size > 30 * 1024 * 1024) {
        rejected.push(file.name);
        continue;
      }
      accepted.push({
        id: crypto.randomUUID(),
        name: file.name,
        type: file.type,
        bytes: file.size,
        blob: file,
        createdAt: new Date().toISOString(),
      });
    }
    setVisit((v) => ({ ...v, media: [...v.media, ...accepted] }));
    setMessage(
      `${accepted.length} Aufnahme(n) übernommen. Noch nicht ausgewertet.${rejected.length ? ' Einige Dateien wurden abgelehnt: nur Bild, Audio oder Video bis 30 MB je Datei.' : ''}`,
    );
  }

  function correct() {
    try {
      const corrected = resolveHotWater(visit, selection, reason);
      setVisit(corrected);
      setEditing(false);
      setError('');
      setMessage(
        'Antwort mit deiner Begründung korrigiert. Beide Originalbelege bleiben erhalten.',
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function download() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(exportVisit(visit), null, 2)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'aphan-reonic-beispiel.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage('Checkliste exportiert. Mediendateien sind nicht im JSON enthalten.');
  }

  return (
    <main className="workspace">
      <header className="masthead">
        <a className="wordmark" href="#">
          APHAN<span>Reonic</span>
        </a>
        <span className={`connection ${isOffline ? 'offline' : ''}`}>
          {simulatedOffline
            ? 'Offline-Simulation'
            : online
              ? 'Verbindung vorhanden'
              : 'Ohne Internet'}
        </span>
      </header>
      <section className="intro">
        <div>
          <h1>
            Einmal vor Ort.
            <br />
            Alles nachvollziehbar.
          </h1>
          <p>Aufnehmen. Belege prüfen. Mit Klarheit weiterplanen.</p>
        </div>
        <div className="project-stamp">
          <span>Beispielbesuch</span>
          <strong>Haus 01</strong>
          <span>PV & Wärmepumpe</span>
        </div>
      </section>
      <div className="demo-notice">
        <strong>Klickbare Produktvision</strong>
        <span>
          Erfundener Beispielfall, keine KI-Auswertung. Eigene Aufnahmen bleiben lokal und werden
          nicht analysiert.
        </span>
      </div>
      <nav className="view-nav" aria-label="Arbeitsbereich">
        {[
          ['capture', 'Aufnehmen'],
          ['review', 'Prüfen'],
          ['team', 'Unser Bauplan'],
        ].map(([id, label]) => (
          <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
            {label}
            {id === 'review' && <span className="count">{open}</span>}
          </button>
        ))}
      </nav>
      {!loaded ? (
        <p role="status">Besuch wird geladen …</p>
      ) : (
        <>
          {tab === 'review' && (
            <section className="review-layout" aria-label="Checkliste und Belege">
              <aside className="evidence-panel">
                <div className="panel-heading">
                  <h2>Der Beleg</h2>
                  <span>Beispielmaterial</span>
                </div>
                <div className="source-tabs" aria-label="Beispielbeleg auswählen">
                  {evidence
                    .filter((e) => e.id !== 'connection' || visit.answers[1].status === 'filled')
                    .map((e) => (
                      <button
                        key={e.id}
                        aria-pressed={source === e.id}
                        onClick={() => setSource(e.id)}
                      >
                        {e.id === 'tank'
                          ? 'Speicher'
                          : e.id === 'cabinet'
                            ? 'Zählerschrank'
                            : e.id === 'conversation'
                              ? 'Gespräch'
                              : 'Anschluss'}
                      </button>
                    ))}
                </div>
                <div className="evidence-canvas">
                  {source === 'conversation' ? (
                    <blockquote>
                      <span>Hausbesitzer · {selectedSource.timestamp}</span>
                      {selectedSource.excerpt}
                    </blockquote>
                  ) : (
                    <EvidenceDrawing kind={source} />
                  )}
                </div>
                <p className="source-caption">{selectedSource.label}</p>
                <div className="field-note">
                  <span>Worauf es ankommt</span>
                  <p>
                    {source === 'tank' || source === 'conversation'
                      ? 'Ein sichtbarer Speicher und ein Durchlauferhitzer schließen einander nicht aus. Die tatsächliche Nutzung muss geklärt werden.'
                      : source === 'cabinet'
                        ? 'Ein Bild liefert einen Hinweis. Die technische Freigabe bleibt bei der Fachperson.'
                        : 'Der Beispielbeleg ist jetzt zugeordnet. Für echte Besuche braucht es ein eigenes Originalfoto.'}
                  </p>
                </div>
              </aside>
              <div className="checklist">
                <div className="panel-heading">
                  <h2>Was noch offen ist</h2>
                  <span>
                    {open} von {visit.answers.length} Punkten
                  </span>
                </div>
                {visit.answers.map((a) => (
                  <article className={`answer ${a.status}`} key={a.id}>
                    <div className="answer-top">
                      <span className={`status ${a.status}`}>{labels[a.status]}</span>
                      {a.humanEdited && <span className="human">Von dir geklärt</span>}
                    </div>
                    <h3>{a.label}</h3>
                    <p className="answer-value">
                      {a.value.length
                        ? a.id === 'connection-photo'
                          ? 'Beispielbeleg zugeordnet'
                          : a.value.join(' / ')
                        : 'Noch kein Beleg'}
                    </p>
                    <p className="answer-note">{a.note}</p>
                    <div className="answer-actions">
                      {a.evidenceIds.map((id) => (
                        <button
                          className="source-link"
                          key={id}
                          onClick={() => {
                            setSource(id);
                            setMessage('Beleg links geöffnet.');
                          }}
                        >
                          {id === 'conversation' ? 'Gespräch 00:42' : 'Bildbeleg ansehen'}
                        </button>
                      ))}
                      {a.id === 'hot-water' && (
                        <button
                          className="action"
                          onClick={() => {
                            setEditing(!editing);
                            setSelection(a.humanEdited ? a.value : []);
                            setReason(a.humanEdited ? a.note : '');
                          }}
                        >
                          Antwort klären
                        </button>
                      )}
                      {a.id === 'connection-photo' && a.status === 'missing' && (
                        <button
                          className="action"
                          onClick={() => {
                            setVisit(addExamplePhoto);
                            setSource('connection');
                            setMessage(
                              'Schematischer Beispielbeleg ergänzt. Keine echte KI-Auswertung.',
                            );
                          }}
                        >
                          Beispiel-Foto ergänzen
                        </button>
                      )}
                    </div>
                    {a.id === 'hot-water' && editing && (
                      <form
                        className="correction"
                        onSubmit={(e) => {
                          e.preventDefault();
                          correct();
                        }}
                      >
                        <fieldset>
                          <legend>Was ist nach der Rückfrage bestätigt?</legend>
                          {['Durchlauferhitzer', 'Warmwasserspeicher'].map((value) => (
                            <label key={value}>
                              <input
                                type="checkbox"
                                checked={selection.includes(value)}
                                onChange={(e) =>
                                  setSelection((s) =>
                                    e.target.checked ? [...s, value] : s.filter((x) => x !== value),
                                  )
                                }
                              />
                              {value}
                            </label>
                          ))}
                        </fieldset>
                        <label>
                          Begründung
                          <textarea
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Zum Beispiel: Speicher ist laut Rückfrage stillgelegt."
                            required
                          />
                        </label>
                        {error && <p role="alert">{error}</p>}
                        <button className="primary" type="submit">
                          Korrektur speichern
                        </button>
                      </form>
                    )}
                  </article>
                ))}
              </div>
            </section>
          )}
          {tab === 'capture' && (
            <section className="capture-layout">
              <div>
                <h2>Deine Aufnahmen</h2>
                <p className="muted">
                  Pocket, Handy oder Audiorecorder: Dateien hinzufügen und auf diesem Gerät
                  behalten.
                </p>
                <label className="import-zone">
                  Aufnahmen hinzufügen
                  <input
                    type="file"
                    multiple
                    accept="image/*,video/*,audio/*"
                    onChange={(e) => {
                      void importMedia(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <span>Bilder, Audio, Video · maximal 30 MB je Datei</span>
                </label>
                <p className="storage-state" role="status">
                  {storage}
                </p>
                {visit.media.length === 0 ? (
                  <p className="empty">
                    Noch keine eigenen Aufnahmen. Der Demofall unter „Prüfen“ ist davon getrennt.
                  </p>
                ) : (
                  <ul className="media-list">
                    {visit.media.map((m) => (
                      <li key={m.id}>
                        <div>
                          <button className="source-link" onClick={() => setMediaPreview(m)}>
                            {m.name}
                          </button>
                          <small>{(m.bytes / 1024 / 1024).toFixed(1)} MB · Inhalt ungeprüft</small>
                        </div>
                        <button
                          className="subtle"
                          aria-label={`${m.name} entfernen`}
                          onClick={() => {
                            setVisit((v) => ({
                              ...v,
                              media: v.media.filter((x) => x.id !== m.id),
                            }));
                            if (mediaPreview?.id === m.id) setMediaPreview(undefined);
                          }}
                        >
                          Entfernen
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {mediaPreview && <MediaPreview media={mediaPreview} />}
                <label className="note-label">
                  Notiz zum Besuch
                  <textarea
                    value={visit.note}
                    onChange={(e) => setVisit((v) => ({ ...v, note: e.target.value }))}
                    placeholder="Was hat der Hausbesitzer erklärt? Was fehlt noch?"
                  />
                </label>
              </div>
              <aside className="capture-guide">
                <h3>Auch im Keller weiterarbeiten</h3>
                <ol>
                  <li>Aufnahmen und Notizen lokal sichern.</li>
                  <li>Später bei Empfang die Auswertung starten.</li>
                  <li>Antworten mit ihren Quellen prüfen.</li>
                </ol>
                <p>
                  Geplant: Gemini-Auswertung und lokale Bildqualitätsprüfung. Beides ist in diesem
                  Grundgerüst noch nicht verbunden.
                </p>
                <button
                  className="action"
                  aria-pressed={simulatedOffline}
                  onClick={() => setSimulatedOffline((x) => !x)}
                >
                  {simulatedOffline ? 'Simulation beenden' : 'Offline-Anzeige simulieren'}
                </button>
                <small>Der Schalter ändert nur die Anzeige, nicht deine Netzwerkverbindung.</small>
              </aside>
            </section>
          )}
          {tab === 'team' && (
            <section className="team-view">
              <h2>Ein Ablauf. Zwei Arbeitsbereiche.</h2>
              <div className="flow">
                <div>
                  <span>Vor Ort · offline</span>
                  <strong>Aufnahmen sichern</strong>
                  <p>Originale, Notizen und erste Qualitätschecks.</p>
                </div>
                <div>
                  <span>Bei Verbindung</span>
                  <strong>Mit Gemini auswerten</strong>
                  <p>Sortieren, Fakten extrahieren, Quellen abgleichen.</p>
                </div>
                <div>
                  <span>Vor der Übergabe</span>
                  <strong>Belegt entscheiden</strong>
                  <p>Lücken ergänzen, Widersprüche klären, exportieren.</p>
                </div>
              </div>
              <div className="roles">
                <article>
                  <h3>Yang</h3>
                  <p>Datenvertrag, Gemini-Pipeline, Quellenbezüge und Testfälle.</p>
                  <code>src/domain.ts · src/pipeline/</code>
                </article>
                <article>
                  <h3>Sascha</h3>
                  <p>Erfassung, Offline-Speicherung, Prüfoberfläche und Demo.</p>
                  <code>src/App.tsx · src/components/ · src/storage.ts</code>
                </article>
              </div>
              <p className="team-scope">
                Erster gemeinsamer Meilenstein: ein Besuch mit Fotos und Transkript, eine belegte
                Checkliste, eine nachvollziehbare Korrektur. 3D und Brille später.
              </p>
              <p className="muted">
                Arbeitsvorschlag für euch beide; noch keine bestätigte Aufgabenübernahme.
              </p>
            </section>
          )}
        </>
      )}
      <footer className="visit-footer">
        <span role="status">{storage}</span>
        <button disabled={!loaded} className="action" onClick={download}>
          Checkliste exportieren
        </button>
      </footer>
      <p className="feedback" role="status" aria-live="polite">
        {message}
      </p>
    </main>
  );
}

function MediaPreview({ media }: { media: Media }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(media.blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [media]);
  return (
    <div className="media-preview">
      {media.type.startsWith('image/') ? (
        <img src={url} alt={media.name} />
      ) : media.type.startsWith('video/') ? (
        <video src={url} controls />
      ) : (
        <audio src={url} controls />
      )}
      <small>{media.name} · nur lokal</small>
    </div>
  );
}
