import { useRef, useState } from 'react';

// The sync page: the same in Swell's Algolia, Cropster and Omnisend apps. App.tsx has what differs.

export type Kind = {
  // what the Worker calls it; nothing where it syncs only one kind
  entity?: string;
  label: string;
  hint: string;
};
type RecordError = { id: string; name: string; error: string };
// skipped, failed and errors come only from apps that check each record
type SyncPage = {
  page: number; limit: number; count: number; synced: number;
  skipped?: number; failed?: number; errors?: RecordError[]; done: boolean;
};
type Status = 'idle' | 'running' | 'stopped' | 'failed' | 'complete';

type Progress = { page: number; processed: number; synced: number; skipped: number; failed: number; total: number };
type SyncOptions = { since?: string; limit: number };

// record problems kept on screen per sync
const MAX_ERRORS = 100;

const emptyProgress: Progress = { page: 0, processed: 0, synced: 0, skipped: 0, failed: 0, total: 0 };

class SyncError extends Error {
  details: unknown;
  constructor(message: string, details: unknown) {
    super(message);
    this.details = details;
  }
}

// Start of the selected day in the merchant's local time zone, as ISO
function startOfDay(date: string) {
  return new Date(`${date}T00:00:00`).toISOString();
}

// A picked day as the merchant reads it, e.g. Sep 1, 2026
function formatDate(date: string) {
  return new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function count(value: number) {
  return value.toLocaleString();
}

async function syncPage(entity: string | undefined, page: number, { since, limit }: SyncOptions): Promise<SyncPage> {
  const response = await fetch('/app-api/admin/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entity, page, limit, created_after: since && startOfDay(since) }),
  }).catch((err) => {
    throw new SyncError('Couldn’t reach Swell. Check your connection and try again.', String(err));
  });
  const text = await response.text();
  let result: Partial<SyncPage> & { error?: string; details?: unknown } = {};
  try { result = JSON.parse(text); } catch { /* not JSON */ }
  // the Worker's own answer always has the page
  if (!response.ok || !result.page) {
    throw new SyncError(
      result.error || `Sync failed with status ${response.status}`,
      result.details ?? { entity, page, status: response.status, response: text.slice(0, 2000) },
    );
  }
  return result as SyncPage;
}

export default function Sync({ app, about, kinds, pageSizes, defaultPageSize }: {
  app: string;
  about: string;
  // in the order to sync them
  kinds: Kind[];
  pageSizes: number[];
  defaultPageSize: number;
}) {
  const [scope, setScope] = useState<'all' | 'since'>('all');
  const [sinceDate, setSinceDate] = useState('');
  const [pageSize, setPageSize] = useState(defaultPageSize);
  const [statuses, setStatuses] = useState<Record<string, Status>>({});

  const next = kinds.find((kind) => statuses[kind.label] !== 'complete');

  return <main>
    <header>
      <h1>{app} sync</h1>
      <p>{about}</p>
    </header>

    <fieldset className="card options" disabled={Object.values(statuses).includes('running')}>
      <div className="field" role="radiogroup" aria-labelledby="scope">
        <span className="label" id="scope">What to sync</span>
        <div className="choices">
          <label>
            <input type="radio" name="scope" checked={scope === 'all'} onChange={() => setScope('all')} />
            Everything
          </label>
          <label>
            <input type="radio" name="scope" checked={scope === 'since'} onChange={() => setScope('since')} />
            Created since a date
          </label>
        </div>
      </div>
      {scope === 'since' && <div className="field">
        <label className="label" htmlFor="since">Created on or after</label>
        <input
          type="date"
          id="since"
          value={sinceDate}
          max={new Date().toLocaleDateString('en-CA')}
          aria-describedby="since-hint"
          onChange={(event) => setSinceDate(event.target.value)}
        />
        <span className="hint" id="since-hint">From the start of that day, in your time zone</span>
      </div>}
      <div className="field per-request">
        <label className="label" htmlFor="page-size">Records per request</label>
        <span className="select">
          <select id="page-size" value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
            {pageSizes.map((size) => <option key={size} value={size}>{count(size)}</option>)}
          </select>
        </span>
      </div>
    </fieldset>

    <div className="card">
      {kinds.map((kind) => <KindSync
        key={kind.label}
        {...kind}
        app={app}
        isNext={kind === next}
        options={{ since: scope === 'since' ? sinceDate : undefined, limit: pageSize }}
        canStart={scope === 'all' || Boolean(sinceDate)}
        status={statuses[kind.label] ?? 'idle'}
        onStatus={(status) => setStatuses((current) => ({ ...current, [kind.label]: status }))}
      />)}
      <p className="card-foot">Keep this page open while a sync runs.</p>
    </div>
  </main>;
}

function KindSync({ entity, label, hint, app, isNext, options, canStart, status, onStatus }: Kind & {
  app: string;
  isNext: boolean;
  options: SyncOptions;
  canStart: boolean;
  status: Status;
  onStatus: (status: Status) => void;
}) {
  const [progress, setProgress] = useState<Progress>(emptyProgress);
  const [error, setError] = useState<{ message: string; details: unknown } | null>(null);
  const [recordErrors, setRecordErrors] = useState<RecordError[]>([]);
  const [stopping, setStopping] = useState(false);
  // options of the current sync, kept for resume even if the form changes (page numbers depend on the size)
  const [activeSync, setActiveSync] = useState(options);
  const stopRequested = useRef(false);

  // Sync pages one after another, starting from `fromPage`.
  async function run(fromPage: number, initial: Progress, syncOptions: SyncOptions) {
    stopRequested.current = false;
    setStopping(false);
    onStatus('running');
    setError(null);
    let current = initial;
    let page = fromPage;
    try {
      for (;;) {
        const { skipped = 0, failed = 0, errors = [], ...result } = await syncPage(entity, page, syncOptions);
        current = {
          page: result.page,
          processed: Math.min(result.count, (result.page - 1) * result.limit + result.synced + skipped + failed),
          synced: current.synced + result.synced,
          skipped: current.skipped + skipped,
          failed: current.failed + failed,
          total: result.count,
        };
        setProgress(current);
        setRecordErrors((list) => [...list, ...errors].slice(-MAX_ERRORS));
        if (result.done) { onStatus('complete'); return; }
        if (stopRequested.current) { onStatus('stopped'); return; }
        page = result.page + 1;
      }
    } catch (err) {
      setError({
        message: err instanceof Error ? err.message : `Unable to sync ${unit}`,
        details: err instanceof SyncError ? err.details : String(err),
      });
      onStatus('failed');
    }
  }

  const start = () => {
    setActiveSync(options);
    setProgress(emptyProgress);
    setRecordErrors([]);
    void run(1, emptyProgress, options);
  };
  const resume = () => void run(progress.page + 1, progress, activeSync);
  const stop = () => { stopRequested.current = true; setStopping(true); };

  const running = status === 'running';
  const canResume = (status === 'stopped' || status === 'failed') && progress.page > 0;
  const percent = progress.total ? Math.min(100, Math.round((progress.processed / progress.total) * 100)) : 0;
  const unit = label.toLowerCase();

  const statusText = statusLabel(status, progress, recordErrors.length > 0);
  const [startLabel, tone] = {
    idle: [`Sync ${unit}`, ''],
    running: ['', 'accent'],
    stopped: ['Resume', 'stopped'],
    failed: [canResume ? 'Resume' : 'Try again', 'danger'],
    complete: ['Sync again', recordErrors.length ? 'warning' : progress.synced ? 'success' : ''],
  }[status];
  const done = `${count(progress.processed)} of ${count(progress.total)}`;
  const facts = [
    `${count(progress.synced)} sent to ${app}`,
    progress.skipped > 0 && `${count(progress.skipped)} skipped`,
    progress.failed > 0 && `${count(progress.failed)} failed`,
    activeSync.since && `created on or after ${formatDate(activeSync.since)}`,
  ].filter(Boolean).join(' · ');
  // For screen readers: every quarter of the way, not every page. The error itself is an alert.
  const announcement = {
    idle: '',
    running: percent < 25 ? `Syncing ${unit}` : `${label}: ${Math.floor(percent / 25) * 25}% done`,
    stopped: `${label} sync stopped, ${done} done`,
    failed: `${label} sync failed${canResume ? `, ${done} done` : ''}`,
    complete: `${label}: ${statusText}, ${facts}`,
  }[status];

  return <article className="kind" aria-label={`${label} sync`}>
    <div className="kind-head">
      <div className="kind-text">
        <div className="kind-name">
          <h2>{label}</h2>
          {status !== 'idle' && <span className={`badge ${tone}`}>{statusText}</span>}
        </div>
        <p>{hint}</p>
      </div>
      {/* the second press of a double-click isn't for the button that has come under it */}
      <div className="actions" onClickCapture={(event) => { if (event.detail > 1) event.stopPropagation(); }}>
        {canResume && <button
          type="button"
          disabled={!canStart}
          onClick={(event) => {
            // this button goes, the one beside it stays
            (event.currentTarget.nextElementSibling as HTMLElement).focus();
            start();
          }}
        >
          Start over
        </button>}
        {/* one button for all of it, so it keeps the focus */}
        <button
          type="button"
          className={isNext && !running ? 'primary' : undefined}
          disabled={!running && !canResume && !canStart}
          aria-disabled={running && stopping}
          // Enter held down presses it once
          onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
          onClick={running ? stop : canResume ? resume : start}
        >
          {running ? (stopping ? 'Stopping…' : 'Stop') : startLabel}
        </button>
      </div>
    </div>

    {(running || canResume) && <div
      className={`bar ${tone}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-label={`${label} sync progress`}
    >
      <span style={{ width: `${percent}%` }} />
    </div>}
    {progress.total > 0 && <div className="facts">
      <span>{done}{status !== 'complete' && ` · ${percent}%`}</span>
      <span>{facts}</span>
    </div>}
    <p role="status" className="visually-hidden">{announcement}</p>

    {error && <div className="notice danger" role="alert">
      <p>{error.message}</p>
      {error.details != null && <details>
        <summary>Error details</summary>
        <pre>{JSON.stringify(error.details, null, 2)}</pre>
      </details>}
    </div>}
    {/* open once the sync ends */}
    {recordErrors.length > 0 && <details className="not-sent" open={!running}>
      <summary>
        {recordErrors.length === MAX_ERRORS && 'The last '}
        {recordErrors.length} {recordErrors.length === 1 ? unit.slice(0, -1) : unit} not sent
      </summary>
      <ul>
        {recordErrors.map((item, index) => <li key={`${item.id}-${index}`}>
          <strong>{item.name || item.id}</strong>
          <span>{item.error}</span>
        </li>)}
      </ul>
    </details>}
  </article>;
}

function statusLabel(status: Status, { synced, total }: Progress, isPartly: boolean) {
  switch (status) {
    case 'running': return 'Syncing';
    case 'stopped': return 'Stopped';
    case 'failed': return 'Failed';
    case 'complete':
      if (!total) return 'Nothing to sync';
      if (!synced) return 'Nothing synced';
      return isPartly ? 'Synced with errors' : 'Synced';
    default: return '';
  }
}
