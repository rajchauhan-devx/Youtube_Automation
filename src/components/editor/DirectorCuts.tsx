import { useCallback, useEffect, useState } from 'react';
import { useWorkspaceApi } from '../../services/workspaceApi';

type Shot = { id: string; line: string; start: number; end: number; filename: string };
const buses = ['narration', 'music', 'ambience', 'effects'] as const;
type Mix = Record<(typeof buses)[number], number>;
type Pair = {
  id: string;
  created?: string;
  revision: number;
  range: { start: number; end: number };
  a: { label: string; url: string };
  b: { label: string; url: string };
};
type Cut = {
  revision: number;
  duration: number;
  shots: Shot[];
  edit: { graphics: unknown[]; mix: Mix };
  comparisons: Pair[];
  choices: { label: string; reason: string; revision: number }[];
  exports: { id: string; revision: number; url: string; created: string }[];
};

export function DirectorCuts({ id, imagePopups = false }: { id: string; imagePopups?: boolean }) {
  const { fetch: request } = useWorkspaceApi();
  const [cut, setCut] = useState<Cut>(),
    [message, setMessage] = useState(''),
    [busy, setBusy] = useState(false);
  const [start, setStart] = useState(0),
    [length, setLength] = useState(7),
    [alternate, setAlternate] = useState('');
  const [mix, setMix] = useState<Mix>({ narration: 1, music: 1, ambience: 1, effects: 1 });
  const [shape, setShape] = useState(imagePopups ? 'square' : 'full'),
    [popupX, setPopupX] = useState(0.8),
    [popupY, setPopupY] = useState(0.35);
  const [popupSize, setPopupSize] = useState(0.28),
    [subject, setSubject] = useState('');
  const [library, setLibrary] = useState<
    { id: string; subject: string; aspect: string; filename: string }[]
  >([]);
  const [selected, setSelected] = useState(''),
    [reason, setReason] = useState('');
  const route = '/api/director/' + encodeURIComponent(id);
  const load = useCallback(async () => {
    const res = await request(route),
      data = await res.json();
    if (!res.ok) throw Error(data.error);
    setCut(data);
    setMix(data.edit.mix);
  }, [request, route]);
  useEffect(() => {
    load().catch((e) => setMessage(e.message));
  }, [load]);
  useEffect(() => {
    const controller = new AbortController();
    request('/api/director/library', { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw Error('Unable to load the shot library.');
        const rows = await res.json();
        if (!controller.signal.aborted)
          setLibrary(rows.filter((r: { aspect: string }) => r.aspect !== 'audio'));
      })
      .catch((e) => {
        if (!controller.signal.aborted) setMessage(e.message);
      });
    return () => controller.abort();
  }, [request]);
  async function action(name: string, body: unknown) {
    setBusy(true);
    setMessage('');
    try {
      const res = await request(route + '/' + name, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error);
      if (name === 'compare') setSelected(result.id);
      if (name === 'choose') setReason('');
      if (name === 'popup') {
        setLibrary((items) => [...items.filter((item) => item.id !== result.id), result]);
        setAlternate('library:' + result.id);
        setMessage('Saved ' + result.subject + ' to the channel library.');
        return;
      }
      await load();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const pairs = [...(cut?.comparisons ?? [])].sort(
    (a, b) => b.revision - a.revision || (b.created ?? '').localeCompare(a.created ?? '')
  );
  const pair = pairs.find((p) => p.id === selected) ?? pairs[0];
  const shot = cut?.shots.find((s) => start >= s.start && start < s.end);
  const end = Math.min(start + length, cut?.duration ?? 0);
  const alternativeLabel = alternate.startsWith('library:')
    ? library.find((a) => 'library:' + a.id === alternate)?.subject
    : alternate.slice(5);
  const changedMix = buses.some((bus) => mix[bus] !== cut?.edit.mix[bus]);
  const stillFile = (file: string) => /\.(png|jpe?g|webp)$/i.test(file);
  const generationControls = (
    <>
      <label>
        Generate a new picture
        <input
          className="studio-input block"
          placeholder="e.g. Side view of a clownfish"
          maxLength={180}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
        />
      </label>
      <button
        className="studio-btn-ghost"
        disabled={busy || !subject.trim()}
        onClick={() =>
          action('popup', {
            subject: subject.trim(),
            prompt: subject.trim(),
            cutout: shape === 'cutout',
          })
        }
      >
        Generate still
      </button>
    </>
  );
  return (
    <section className="studio-card space-y-4 p-4">
      <h2 className="text-lg font-semibold">Director cuts</h2>
      {message && <p role="alert">{message}</p>}
      {!cut && imagePopups && (
        <div className="flex flex-wrap items-end gap-3">
          <label>
            <input
              type="checkbox"
              checked={shape === 'cutout'}
              onChange={(e) => setShape(e.target.checked ? 'cutout' : 'square')}
            />{' '}
            Transparent cutout
          </label>
          {generationControls}
        </div>
      )}
      {cut && (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <label>
              Start (s)
              <input
                className="studio-input block w-24"
                type="number"
                min="0"
                step=".1"
                value={start}
                onChange={(e) => setStart(Number(e.target.value))}
              />
            </label>
            <label>
              Length (s)
              <input
                className="studio-input block w-24"
                type="number"
                min=".1"
                max="60"
                step=".1"
                value={length}
                onChange={(e) => setLength(Number(e.target.value))}
              />
            </label>
            <label>
              Alternate picture
              <select
                className="studio-input block max-w-xs"
                value={alternate}
                onChange={(e) => setAlternate(e.target.value)}
              >
                <option value="">Keep picture</option>
                <optgroup label="Episode shots">
                  {cut.shots
                    .filter((s) => shape === 'full' || stillFile(s.filename))
                    .map((s) => (
                      <option key={s.id} value={'shot:' + s.id}>
                        {s.id} — {s.line.slice(0, 45)}
                      </option>
                    ))}
                </optgroup>
                {!!library.length && (
                  <optgroup label="Channel library">
                    {library
                      .filter((item) => shape === 'full' || stillFile(item.filename))
                      .map((a) => (
                        <option key={a.id} value={'library:' + a.id}>
                          {a.subject}
                        </option>
                      ))}
                  </optgroup>
                )}
              </select>
            </label>
            <label>
              Picture treatment
              <select
                className="studio-input block"
                value={shape}
                onChange={(e) => {
                  const filename = alternate.startsWith('library:')
                    ? library.find((a) => 'library:' + a.id === alternate)?.filename
                    : cut.shots.find((s) => 'shot:' + s.id === alternate)?.filename;
                  if (e.target.value !== 'full' && filename && !stillFile(filename)) setAlternate('');
                  setShape(e.target.value);
                }}
              >
                <option value="full">Full picture</option>
                <option value="square">Square pop-up</option>
                <option value="circle">Circular pop-up</option>
                <option value="cutout">Transparent cutout</option>
              </select>
            </label>
          </div>
          {shape !== 'full' && (
            <fieldset className="flex flex-wrap items-end gap-3">
              <legend>Image pop-up</legend>
              <label>
                Horizontal position
                <input
                  className="studio-input block"
                  type="range"
                  min="0"
                  max="1"
                  step=".01"
                  value={popupX}
                  onChange={(e) => setPopupX(Number(e.target.value))}
                />
              </label>
              <label>
                Vertical position
                <input
                  className="studio-input block"
                  type="range"
                  min="0"
                  max="1"
                  step=".01"
                  value={popupY}
                  onChange={(e) => setPopupY(Number(e.target.value))}
                />
              </label>
              <label>
                Size ({Math.round(100 * popupSize)}%)
                <input
                  className="studio-input block"
                  type="range"
                  min=".06"
                  max=".85"
                  step=".01"
                  value={popupSize}
                  onChange={(e) => setPopupSize(Number(e.target.value))}
                />
              </label>
              {generationControls}
            </fieldset>
          )}
          <fieldset className="flex flex-wrap gap-3">
            <legend>Alternate mix</legend>
            {buses.map((bus) => (
              <label key={bus} className="capitalize">
                {bus} (%)
                <input
                  className="studio-input block w-24"
                  type="number"
                  min="0"
                  max="200"
                  step="1"
                  value={Math.round(mix[bus] * 100)}
                  onChange={(e) =>
                    setMix({ ...mix, [bus]: Math.min(2, Math.max(0, Number(e.target.value) / 100)) })
                  }
                />
              </label>
            ))}
          </fieldset>
          <button
            disabled={busy || !shot || (!alternate && !changedMix) || length <= 0 || length > 60}
            className="studio-btn-primary"
            onClick={() =>
              shot &&
              action('compare', {
                revision: cut.revision,
                range: { start, end },
                a: { label: 'Current cut', edit: {} },
                b: {
                  label: alternate
                    ? (shape === 'full' ? 'Cut to ' : 'Pop-up · ') + alternativeLabel
                    : 'Alternate mix',
                  edit: {
                    mix,
                    ...(alternate
                      ? {
                          graphics: [
                            ...cut.edit.graphics,
                            {
                              id: 'cut-' + crypto.randomUUID(),
                              at: { scene: shot.id, offset: start - shot.start },
                              duration: end - start,
                              source: alternate,
                              ...(shape === 'full'
                                ? {}
                                : { popup: { shape, x: popupX, y: popupY, size: popupSize } }),
                            },
                          ],
                        }
                      : {}),
                  },
                },
              })
            }
          >
            Preview both cuts
          </button>
          {busy && <p role="status">Preparing the cut…</p>}
          {pair && (
            <>
              <label>
                Comparison{' '}
                <select value={pair.id} onChange={(e) => setSelected(e.target.value)}>
                  {pairs.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.range.start}s–{p.range.end}s · {p.b.label} · revision {p.revision}
                    </option>
                  ))}
                </select>
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                {(['a', 'b'] as const).map((side) => (
                  <div key={side}>
                    <video
                      aria-label={pair[side].label}
                      controls
                      preload="metadata"
                      className="max-h-96 w-full bg-black"
                      src={pair[side].url}
                    />
                    <button
                      className="studio-btn-ghost"
                      disabled={busy || !reason.trim() || pair.revision !== cut.revision}
                      onClick={() =>
                        action('choose', { revision: cut.revision, pair: pair.id, side, reason })
                      }
                    >
                      Use {pair[side].label}
                    </button>
                  </div>
                ))}
              </div>
              <label>
                Why this version?
                <input
                  className="studio-input block w-full"
                  maxLength={2000}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
            </>
          )}
          {cut.choices.slice(-1).map((c) => (
            <p key={c.revision}>
              Selected {c.label} · {c.reason}
            </p>
          ))}
          <button
            className="studio-btn-primary"
            disabled={busy}
            onClick={() => action('export', { revision: cut.revision })}
          >
            Export full cut
          </button>
          {cut.exports
            .slice()
            .sort((a, b) => b.created.localeCompare(a.created))
            .map((e) => (
              <a className="block underline" key={e.id} href={e.url} target="_blank" rel="noreferrer">
                Open full export · revision {e.revision} · {new Date(e.created).toLocaleString()}
              </a>
            ))}
        </>
      )}
      <button
        className="studio-btn-ghost"
        disabled={busy}
        onClick={() => {
          setMessage('');
          load().catch((e) => setMessage(e.message));
        }}
      >
        Refresh director edits
      </button>
    </section>
  );
}
