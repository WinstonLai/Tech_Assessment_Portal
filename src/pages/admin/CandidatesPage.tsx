import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { saveAs } from 'file-saver';
import { errorMessage, supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { formatDateTime, formatDateTimeSgt, formatDuration, isExpired, isScheduled, toLocalInput } from '../../lib/format';
import { computeAutoMarks, sectionTotals } from '../../lib/marking';
import { buildSummaryCsv } from '../../lib/summary';
import { buildInvitationEmail } from '../../lib/invitationEmail';
import { fetchAllRows } from '../../lib/paginate';
import { buildSummaryReport } from '../../lib/exportDocx';
import type { AnswerKey, Candidate, Mark, Question } from '../../lib/types';
import { Alert, Button, Modal, Spinner, StatusBadge, inputClass } from '../../components/ui';
import ActionMenu, { type ActionItem } from '../../components/ActionMenu';
import AdminHeader from './AdminHeader';

const DEFAULT_ACCESS_DAYS = 3;
const daysAfter = (baseMs: number, days: number) => toLocalInput(new Date(baseMs + days * 86400_000));
/** Expiry suggested for a new candidate: counted from the scheduled start if there is one, otherwise from now. */
const defaultExpiry = (mode: StartMode, start: string) => {
  const from = mode === 'later' ? Date.parse(start) : NaN;
  return daysAfter(Number.isNaN(from) ? Date.now() : from, DEFAULT_ACCESS_DAYS);
};
/** Tomorrow at 10:00, the admin's time: only a starting point for the picker. */
const defaultStart = () => {
  const d = new Date(Date.now() + 86400_000);
  d.setHours(10, 0, 0, 0);
  return toLocalInput(d);
};
const portalUrl = () => window.location.href.split('#')[0];

interface Credentials {
  candidate: Candidate;
  password: string;
  isNew: boolean;
  /** A start time was requested but the server did not store it, so the candidate can sign in already. */
  startNotSaved?: boolean;
}

type StartMode = 'now' | 'later';

async function invoke(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('admin-candidates', { body });
  if (error) throw new Error(await errorMessage(error));
  if (data?.error) throw new Error(data.error);
  return data;
}

export default function CandidatesPage() {
  const { session } = useAuth();
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [showAdd, setShowAdd] = useState(false);
  const [creds, setCreds] = useState<Credentials | null>(null);
  const [editAccess, setEditAccess] = useState<Candidate | null>(null);
  const [confirmDisable, setConfirmDisable] = useState<Candidate | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Candidate | null>(null);
  const [confirmReset, setConfirmReset] = useState<Candidate | null>(null);
  const [confirmReopen, setConfirmReopen] = useState<Candidate | null>(null);
  const [extendOnReopen, setExtendOnReopen] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [scoring, setScoring] = useState<string | null>(null); // progress text while bulk auto-scoring
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null); // a successful retry must not leave the previous failure on screen
    // Paged: PostgREST silently truncates at 1000 rows, which is ~76 candidates' marks, and a truncated
    // marks list would show wrong totals and a wrong ranking without any error.
    const [c, m, q] = await Promise.all([
      fetchAllRows((from, to) => supabase.from('candidates').select('*').order('created_at', { ascending: false }).order('id').range(from, to)),
      fetchAllRows((from, to) => supabase.from('marks').select('candidate_id,question_id,auto_score,final_score').order('candidate_id').order('question_id').range(from, to)),
      supabase.from('questions').select('*').order('sort_order'),
    ]);
    const err = c.error ?? m.error ?? q.error;
    if (err) setError(await errorMessage(err));
    // A failed refresh (after an action, or a retry) keeps what is already on screen instead of blanking the table;
    // only a first load that fails ends up with the empty "Could not load" state.
    setCandidates((prev) => (c.error ? prev ?? [] : (c.data ?? []) as Candidate[]));
    setMarks((prev) => (m.error ? prev : (m.data ?? []) as Mark[]));
    setQuestions((prev) => (q.error ? prev : (q.data ?? []) as Question[]));
  }, []);

  useEffect(() => { void load(); }, [load]);

  // The table can be long; make sure a failed row action is not reported out of sight above the fold.
  useEffect(() => { if (error) window.scrollTo({ top: 0, behavior: 'smooth' }); }, [error]);

  const marksByCandidate = useMemo(() => {
    const map = new Map<string, Record<string, Mark>>();
    for (const m of marks) {
      const rec = map.get(m.candidate_id) ?? {};
      rec[m.question_id] = m;
      map.set(m.candidate_id, rec);
    }
    return map;
  }, [marks]);

  const scoreOf = (id: string) => {
    const rec = marksByCandidate.get(id);
    return rec ? sectionTotals(questions, rec).total : null;
  };

  const maxTotal = useMemo(() => questions.reduce((n, q) => n + Number(q.max_score), 0), [questions]);

  // Marks are only written when a review page is opened, so candidates nobody has opened show "not marked"
  // and are left out of the ranking. This scores every submitted candidate with the same code the review page uses.
  const autoScoreSubmitted = async () => {
    const targets = (candidates ?? []).filter((c) => c.status === 'submitted');
    if (!targets.length) { setNotice('No submitted candidates to score.'); return; }
    setError(null);
    setNotice(null);
    try {
      setScoring('Loading answer key…');
      const { data: keyRows, error: keyErr } = await supabase.from('answer_key').select('question_id,rubric');
      if (keyErr) throw keyErr;
      const keys = Object.fromEntries((keyRows as AnswerKey[]).map((k) => [k.question_id, k]));
      let updated = 0;
      const failed: string[] = [];
      for (const [i, c] of targets.entries()) {
        setScoring(`Scoring ${i + 1} of ${targets.length}…`);
        // One candidate at a time: diagram scenes can be large.
        const [a, m] = await Promise.all([
          supabase.from('answers').select('question_id,rich_text_json,code,diagram_scene').eq('candidate_id', c.id),
          supabase.from('marks').select('*').eq('candidate_id', c.id),
        ]);
        if (a.error || m.error) { failed.push(c.email); continue; }
        const answers = Object.fromEntries((a.data ?? []).map((x) => [x.question_id as string, x]));
        const stored = Object.fromEntries(((m.data ?? []) as Mark[]).map((x) => [x.question_id, x]));
        const { changed } = computeAutoMarks(c.id, questions, keys, answers, stored);
        if (!changed.length) continue;
        const { error: upErr } = await supabase.from('marks').upsert(changed, { onConflict: 'candidate_id,question_id' });
        if (upErr) failed.push(c.email); else updated++;
      }
      await load();
      setNotice(`Auto-scored ${targets.length - failed.length} submitted candidate${targets.length - failed.length === 1 ? '' : 's'} (${updated} updated).`);
      if (failed.length) setError(`Could not score: ${failed.join(', ')}`);
    } catch (e) {
      setError(await errorMessage(e));
    }
    setScoring(null);
  };

  const act = async (c: Candidate, fn: () => Promise<void>) => {
    setBusyId(c.id);
    setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    setBusyId(null);
  };

  const resetPassword = (c: Candidate) => act(c, async () => {
    const extend = isExpired(c.access_expires_at) ? new Date(Date.now() + DEFAULT_ACCESS_DAYS * 86400_000).toISOString() : undefined;
    const data = await invoke({ action: 'reset_password', candidate_id: c.id, access_expires_at: extend });
    setCreds({ candidate: data.candidate, password: data.password, isNew: false });
    await load();
  });

  const toggleActive = (c: Candidate) => act(c, async () => {
    const { error } = await supabase.from('candidates').update({ is_active: !c.is_active }).eq('id', c.id);
    if (error) throw error;
    await load();
  });

  const reopen = (c: Candidate, extend: boolean) => act(c, async () => {
    const patch: Record<string, unknown> = { status: 'in_progress', submitted_at: null };
    if (extend) patch.access_expires_at = new Date(Date.now() + DEFAULT_ACCESS_DAYS * 86400_000).toISOString();
    const { error } = await supabase.from('candidates').update(patch).eq('id', c.id);
    if (error) throw error;
    await load();
  });

  const exportSummary = async (kind: 'docx' | 'csv') => {
    if (!candidates) return;
    const rows = candidates.map((c) => ({ candidate: c, marks: marksByCandidate.get(c.id) ?? {} }));
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === 'docx') {
      saveAs(await buildSummaryReport(rows, questions, session?.user.email ?? 'admin'), `WellnessTrack_Candidate_Summary_${stamp}.docx`);
      return;
    }
    // The BOM is part of the text; a Blob keeps it as-is (file-saver's autoBom is not needed).
    saveAs(new Blob([buildSummaryCsv(rows, questions)], { type: 'text/csv;charset=utf-8' }), `WellnessTrack_Candidate_Summary_${stamp}.csv`);
  };

  // Everything except opening the review page lives in the row's menu, so rows stay narrow and hard to mis-click.
  const rowActions = (c: Candidate): ActionItem[] => [
    { label: 'Edit access', onSelect: () => setEditAccess(c) },
    { label: 'New password', onSelect: () => setConfirmReset(c) },
    // Disabling locks out a signed-in candidate at once, so it asks first; enabling is harmless.
    { label: c.is_active ? 'Disable' : 'Enable', onSelect: () => (c.is_active ? setConfirmDisable(c) : void toggleActive(c)) },
    ...(c.status === 'submitted' ? [{ label: 'Reopen', onSelect: () => { setExtendOnReopen(true); setConfirmReopen(c); } }] : []),
    { label: 'Delete', danger: true, onSelect: () => setConfirmDelete(c) },
  ];

  const visible = (candidates ?? []).filter((c) =>
    !filter || `${c.full_name ?? ''} ${c.email}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="min-h-screen">
      <AdminHeader />
      <main className="mx-auto max-w-[1400px] space-y-5 px-4 py-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-bold">Candidates</h1>
          <input className={`${inputClass} max-w-xs`} placeholder="Search name or email…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Search candidates" />
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="secondary" onClick={autoScoreSubmitted} disabled={!candidates?.length || scoring !== null}>
              {scoring ?? 'Auto-score submitted'}
            </Button>
            <Button variant="secondary" onClick={() => exportSummary('csv')} disabled={!candidates?.length}>⬇ Summary CSV</Button>
            <Button variant="secondary" onClick={() => exportSummary('docx')} disabled={!candidates?.length}>⬇ Summary Word</Button>
            <Button onClick={() => setShowAdd(true)}>+ Add candidate</Button>
          </div>
        </div>

        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="info">{notice}</Alert>}

        {!candidates ? <Spinner /> : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-surface shadow-sm">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-3 py-3">Candidate</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-3 py-3">Active time</th>
                  <th className="px-3 py-3">Submitted</th>
                  <th className="px-3 py-3">Access window</th>
                  <th className="px-3 py-3">Score</th>
                  <th className="px-3 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visible.length === 0 && (
                  <tr><td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                    {error && candidates.length === 0
                      ? <>Could not load candidates. <button className="underline" onClick={() => void load()}>Try again</button></>
                      : filter ? 'No candidates match your search.' : 'No candidates yet. Click “Add candidate” to issue access.'}
                  </td></tr>
                )}
                {visible.map((c) => {
                  const expired = isExpired(c.access_expires_at);
                  const scheduled = isScheduled(c.access_starts_at);
                  const score = scoreOf(c.id);
                  const busy = busyId === c.id;
                  return (
                    <tr key={c.id} className="border-t border-slate-100 align-top">
                      <td className="px-3 py-3">
                        {/* Capped so one long address cannot push the actions off a small screen. */}
                        <div className="min-w-40 max-w-64 wrap-anywhere">
                          <div className="font-medium">{c.full_name || '—'}</div>
                          <div className="text-slate-500">{c.email}</div>
                        </div>
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex flex-wrap gap-1">
                          <StatusBadge status={c.status} />
                          {scheduled && c.status !== 'submitted' && <StatusBadge status="scheduled" />}
                          {!c.is_active && <StatusBadge status="inactive" />}
                          {expired && c.status !== 'submitted' && <StatusBadge status="expired" />}
                        </div>
                      </td>
                      <td className="px-3 py-3 font-mono">{formatDuration(c.active_seconds)}</td>
                      <td className="px-3 py-3">{formatDateTime(c.submitted_at)}</td>
                      <td className={`whitespace-nowrap px-3 py-3 ${expired ? 'text-rose-600 dark:text-rose-400' : ''}`}>
                        {scheduled && <div className="text-xs text-slate-500">Opens {formatDateTime(c.access_starts_at)}</div>}
                        <button className="text-left underline decoration-dotted hover:text-indigo-700 dark:hover:text-indigo-300" title="Edit access" onClick={() => setEditAccess(c)}>
                          {scheduled && 'Until '}{formatDateTime(c.access_expires_at)}
                        </button>
                      </td>
                      <td className="px-3 py-3 font-semibold">{score == null ? <span className="font-normal text-slate-500">not marked</span> : `${score} / ${maxTotal}`}</td>
                      <td className="px-3 py-3">
                        <div className="flex items-center justify-end gap-3">
                          <Link to={`/admin/candidates/${c.id}`} className="min-w-28 whitespace-nowrap rounded-lg bg-indigo-600 px-3 py-1.5 text-center text-xs font-semibold text-white hover:bg-indigo-700">
                            {c.status === 'submitted' ? 'Mark & export' : 'View'}
                          </Link>
                          <ActionMenu label={`More actions for ${c.email}`} items={rowActions(c)} disabled={busy} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-slate-500">
          The ⋯ menu on each row holds the other actions. “New password” issues a fresh password (the old one stops working for new sign-ins) and, if access had expired, extends it by {DEFAULT_ACCESS_DAYS} days.
          It does not re-enable a disabled candidate and does not sign out a candidate who is already signed in.
          “Disable” blocks access immediately, even for a candidate who is already signed in; “Enable” restores it.
        </p>
      </main>

      <AddCandidateModal
        open={showAdd}
        onClose={() => setShowAdd(false)}
        onCreated={async (cr) => { setShowAdd(false); setCreds(cr); await load(); }}
      />
      <CredentialsModal creds={creds} onClose={() => setCreds(null)} />
      <AccessModal candidate={editAccess} onClose={() => setEditAccess(null)} onSaved={async () => { setEditAccess(null); await load(); }} />
      <Modal
        open={!!confirmDisable}
        title="Disable this candidate?"
        onClose={() => setConfirmDisable(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDisable(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => { const c = confirmDisable!; setConfirmDisable(null); void toggleActive(c); }}>Disable</Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          <strong>{confirmDisable?.email}</strong> loses access straight away, even if they are signed in and working on the
          assessment. Their answers are kept, and you can enable them again.
        </p>
      </Modal>
      <Modal
        open={!!confirmReset}
        title="Issue a new password?"
        onClose={() => setConfirmReset(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmReset(null)}>Cancel</Button>
            <Button onClick={() => { const c = confirmReset!; setConfirmReset(null); void resetPassword(c); }}>Issue new password</Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          The current password for <strong>{confirmReset?.email}</strong> stops working for new sign-ins straight away, so they
          cannot sign back in until you send them the new one. A candidate who is already signed in is not affected.
        </p>
      </Modal>
      <Modal
        open={!!confirmReopen}
        title="Reopen this submission?"
        onClose={() => setConfirmReopen(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmReopen(null)}>Cancel</Button>
            <Button onClick={() => { const c = confirmReopen!; setConfirmReopen(null); void reopen(c, extendOnReopen && isExpired(c.access_expires_at)); }}>Reopen</Button>
          </>
        }
      >
        <div className="space-y-3 text-sm text-slate-600">
          <p>
            <strong>{confirmReopen?.email}</strong> will be able to edit their answers and submit again. Their submitted time is cleared;
            marks and comments you already entered are kept.
          </p>
          {confirmReopen && isExpired(confirmReopen.access_expires_at) && (
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-0.5" checked={extendOnReopen} onChange={(e) => setExtendOnReopen(e.target.checked)} />
              <span>Their access has expired, so they could not sign in. Also extend access by {DEFAULT_ACCESS_DAYS} days from now.</span>
            </label>
          )}
          {confirmReopen && !confirmReopen.is_active && (
            <p className="text-amber-800 dark:text-amber-300">This candidate is currently disabled. Choose “Enable” from their ⋯ menu as well, or they still cannot sign in.</p>
          )}
        </div>
      </Modal>
      <Modal
        open={!!confirmDelete}
        title="Delete candidate?"
        onClose={() => setConfirmDelete(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirmDelete(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => {
              const c = confirmDelete!;
              setConfirmDelete(null);
              void act(c, async () => { await invoke({ action: 'delete', candidate_id: c.id }); await load(); });
            }}>Delete permanently</Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          This permanently deletes <strong>{confirmDelete?.email}</strong>, their answers and marks. Export their report first if you need it.
        </p>
      </Modal>
    </div>
  );
}

function AddCandidateModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (c: Credentials) => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [mode, setMode] = useState<StartMode>('now');
  const [start, setStart] = useState(defaultStart);
  const [expiry, setExpiry] = useState(() => defaultExpiry('now', ''));
  // Until the admin types an expiry of their own, it follows the start time.
  const [expiryEdited, setExpiryEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setEmail(''); setName(''); setMode('now'); setStart(defaultStart()); setExpiry(defaultExpiry('now', ''));
    setExpiryEdited(false); setError(null);
    // Wake the Edge Function while the admin types, so "Create" does not pay for a cold start. Best effort only.
    void supabase.functions.invoke('admin-candidates', { body: { action: 'ping' } }).catch(() => {});
  }, [open]);

  const changeMode = (m: StartMode) => {
    setMode(m);
    if (!expiryEdited) setExpiry(defaultExpiry(m, start));
  };
  const changeStart = (v: string) => {
    setStart(v);
    if (!expiryEdited) setExpiry(defaultExpiry('later', v));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (mode === 'later') {
      if (!(Date.parse(start) > Date.now())) { setError('The start time must be in the future. Choose “Start now” to open access immediately.'); return; }
      if (!(Date.parse(expiry) > Date.parse(start))) { setError('Access must expire after the start time.'); return; }
    }
    setBusy(true);
    try {
      const startsAt = mode === 'later' ? new Date(start).toISOString() : undefined;
      const data = await invoke({ action: 'create', email, full_name: name, access_starts_at: startsAt, access_expires_at: new Date(expiry).toISOString() });
      // An Edge Function deployed before scheduling existed ignores the start time without an error.
      onCreated({ candidate: data.candidate, password: data.password, isNew: true, startNotSaved: !!startsAt && !data.candidate.access_starts_at });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusy(false);
  };

  return (
    <Modal open={open} title="Add candidate" onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="c-email">Email</label>
          <input id="c-email" type="email" required className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="c-name">Full name</label>
          <input id="c-name" className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <StartFields idPrefix="c" mode={mode} onMode={changeMode} value={start} onValue={changeStart} nowLabel="Start now" />
        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="c-exp">Access expires</label>
          <input id="c-exp" type="datetime-local" required className={inputClass} value={expiry} onChange={(e) => { setExpiry(e.target.value); setExpiryEdited(true); }} />
        </div>
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? 'Creating…' : 'Create & generate password'}</Button>
        </div>
      </form>
    </Modal>
  );
}

function CredentialsModal({ creds, onClose }: { creds: Credentials | null; onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  // Built once per issued password: the text depends on the clock, so re-rendering must not change what gets copied.
  const email = useMemo(() => {
    if (!creds) return null;
    const { candidate: c, password, isNew } = creds;
    return {
      ...buildInvitationEmail({
        fullName: c.full_name, email: c.email, password, startsAtIso: c.access_starts_at, expiresAtIso: c.access_expires_at,
        portalUrl: portalUrl(), isNew,
      }),
      expired: isExpired(c.access_expires_at),
    };
  }, [creds]);
  if (!creds || !email) return null;
  const { candidate: c, password } = creds;
  const { subject, body, expired } = email;

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setCopied('failed'); // clipboard blocked (permissions / insecure context): the text is selectable on screen
    }
    window.setTimeout(() => setCopied(null), 2500);
  };

  return (
    <Modal open title={creds.isNew ? 'Candidate created' : 'New password issued'} onClose={onClose} wide dismissible={false}
      footer={<Button onClick={onClose}>Done</Button>}>
      <div className="space-y-4">
        <Alert kind="warning">This password is shown only once. Copy it now — you can always issue a new one later.</Alert>
        {!c.is_active && (
          <Alert kind="warning">This candidate is currently <strong>disabled</strong> and cannot sign in. Choose “Enable” from their ⋯ menu before sending these details.</Alert>
        )}
        {creds.startNotSaved && (
          <Alert>
            The start time was <strong>not saved</strong>: this candidate can sign in right now, and the email below does not
            mention a start time. Do not send it. Deploy the latest <code>admin-candidates</code> function, set the start with
            ⋯ → Edit access, then issue a new password.
          </Alert>
        )}
        {expired && (
          <Alert kind="warning">This candidate’s access has <strong>already expired</strong>, so the dates in the email below are in the past. Set a new expiry on the candidates page, then issue a new password before sending.</Alert>
        )}
        {copied === 'failed' && <Alert>Could not access the clipboard. Select the text on screen and copy it manually.</Alert>}
        <div className="grid grid-cols-[110px_1fr_auto] items-center gap-2 text-sm">
          <span className="text-slate-500">Email</span><span className="font-mono">{c.email}</span>
          <Button variant="ghost" className="!py-1 !text-xs" onClick={() => copy(c.email, 'email')}>{copied === 'email' ? 'Copied' : 'Copy'}</Button>
          <span className="text-slate-500">Password</span><span className="font-mono text-base font-semibold">{password}</span>
          <Button variant="ghost" className="!py-1 !text-xs" onClick={() => copy(password, 'pw')}>{copied === 'pw' ? 'Copied' : 'Copy'}</Button>
          {isScheduled(c.access_starts_at) && (
            <><span className="text-slate-500">Opens</span><span>{formatDateTimeSgt(c.access_starts_at!)}</span><span /></>
          )}
          <span className="text-slate-500">Expires</span><span>{formatDateTimeSgt(c.access_expires_at)}</span><span />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-sm font-medium">Invitation email: subject</span>
            <Button variant="secondary" className="!py-1 !text-xs" onClick={() => copy(subject, 'subject')}>{copied === 'subject' ? 'Copied ✓' : 'Copy subject'}</Button>
          </div>
          <input readOnly className={`${inputClass} font-mono text-xs`} value={subject} aria-label="Invitation email subject" />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between">
            <span className="text-sm font-medium">Invitation email: body</span>
            <Button variant="secondary" className="!py-1 !text-xs" onClick={() => copy(body, 'body')}>{copied === 'body' ? 'Copied ✓' : 'Copy body'}</Button>
          </div>
          <textarea readOnly className={`${inputClass} h-56 font-mono text-xs`} value={body} aria-label="Invitation email body" />
        </div>
      </div>
    </Modal>
  );
}

/** "Start now" or a scheduled date and time. */
function StartFields({ idPrefix, mode, onMode, value, onValue, nowLabel }: {
  idPrefix: string; mode: StartMode; onMode: (m: StartMode) => void; value: string; onValue: (v: string) => void; nowLabel: string;
}) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">Assessment access</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {([['now', nowLabel], ['later', 'Schedule a start time']] as const).map(([m, label]) => (
          <label key={m} className="flex items-center gap-2">
            <input type="radio" name={`${idPrefix}-mode`} checked={mode === m} onChange={() => onMode(m)} />
            {label}
          </label>
        ))}
      </div>
      {mode === 'later' && (
        <div className="mt-2">
          <label className="mb-1 block text-sm font-medium" htmlFor={`${idPrefix}-start`}>Starts at</label>
          <input id={`${idPrefix}-start`} type="datetime-local" required className={inputClass} value={value} onChange={(e) => onValue(e.target.value)} />
          <p className="mt-1 text-xs text-slate-500">In your computer’s time zone. The candidate cannot see the questions or data before this.</p>
        </div>
      )}
    </fieldset>
  );
}

function AccessModal({ candidate, onClose, onSaved }: { candidate: Candidate | null; onClose: () => void; onSaved: () => void }) {
  const [mode, setMode] = useState<StartMode>('now');
  const [start, setStart] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!candidate) return;
    const scheduled = isScheduled(candidate.access_starts_at);
    setMode(scheduled ? 'later' : 'now');
    setStart(scheduled ? toLocalInput(candidate.access_starts_at!) : defaultStart());
    setValue(toLocalInput(candidate.access_expires_at));
    setError(null);
  }, [candidate]);
  if (!candidate) return null;

  const save = async () => {
    const expires = new Date(value);
    if (!value || Number.isNaN(expires.getTime())) { setError('Enter a valid expiry date and time.'); return; }
    const current = candidate.access_starts_at ?? null;
    // undefined = leave the stored start alone, so editing only the expiry never rewrites it.
    let startsAt: string | null | undefined;
    if (mode === 'later') {
      const unchanged = current !== null && start === toLocalInput(current);
      const from = unchanged ? Date.parse(current) : Date.parse(start);
      if (!unchanged && !(from > Date.now())) { setError('The start time must be in the future.'); return; }
      if (!(expires.getTime() > from)) { setError('Access must expire after the start time.'); return; }
      if (!unchanged) startsAt = new Date(from).toISOString();
    } else if (current !== null && (isScheduled(current) || Date.parse(current) >= expires.getTime())) {
      // Opening a scheduled candidate now, or ending access before an old start (which the database rejects).
      startsAt = null;
    }
    const { error } = await supabase.from('candidates')
      .update({ access_expires_at: expires.toISOString(), ...(startsAt === undefined ? {} : { access_starts_at: startsAt }) })
      .eq('id', candidate.id);
    if (error) setError(await errorMessage(error));
    else onSaved();
  };

  const from = mode === 'later' ? Date.parse(start) : NaN;
  return (
    <Modal open title={`Edit access — ${candidate.email}`} onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={save}>Save</Button></>}>
      <div className="space-y-3">
        <StartFields idPrefix="a" mode={mode} onMode={setMode} value={start} onValue={setStart} nowLabel="Open now" />
        {mode === 'later' && candidate.status !== 'not_started' && (
          <Alert kind="warning">This candidate has already started. A later start time locks them out until then.</Alert>
        )}
        <div>
          <label className="mb-1 block text-sm font-medium" htmlFor="exp">Access expires</label>
          <input id="exp" type="datetime-local" className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} />
          <div className="mt-2 flex flex-wrap gap-2">
            {[1, 3, 7].map((d) => (
              <Button key={d} variant="ghost" className="!px-2 !py-1 !text-xs" onClick={() => setValue(daysAfter(Number.isNaN(from) ? Date.now() : from, d))}>
                +{d} day{d > 1 ? 's' : ''} {mode === 'later' ? 'after start' : 'from now'}
              </Button>
            ))}
          </div>
        </div>
        <p className="text-xs text-slate-500">An invitation you have already sent keeps its old dates, so tell the candidate about any change.</p>
        {error && <Alert>{error}</Alert>}
      </div>
    </Modal>
  );
}
