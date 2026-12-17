import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { saveAs } from 'file-saver';
import { errorMessage, supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { formatDateTime, formatDuration, isExpired, isScheduled } from '../../lib/format';
import { computeAutoMarks, sectionTotals } from '../../lib/marking';
import { buildSummaryCsv } from '../../lib/summary';
import { fetchAllRows } from '../../lib/paginate';
import { byQuestionId } from '../../lib/collections';
import { buildSummaryReport } from '../../lib/exportDocx';
import type { Answer, AnswerKey, Candidate, Mark, Question } from '../../lib/types';
import { Alert, Button, ConfirmModal, Spinner, StatusBadge, inputClass } from '../../components/ui';
import ActionMenu, { type ActionItem } from '../../components/ActionMenu';
import AdminHeader from './AdminHeader';
import {
  AccessModal, AddCandidateModal, CredentialsModal, DAY_MS, DEFAULT_ACCESS_DAYS, invokeAdmin, type Credentials,
} from './CandidateModals';

/** New expiry when access is extended: DEFAULT_ACCESS_DAYS from now. */
const defaultExtension = () => new Date(Date.now() + DEFAULT_ACCESS_DAYS * DAY_MS).toISOString();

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

  // Totals per marked candidate; absent = not marked. Memoized so typing in the search box does not re-total every row.
  const scores = useMemo(() => {
    const map = new Map<string, number>();
    for (const [id, rec] of marksByCandidate) map.set(id, sectionTotals(questions, rec).total);
    return map;
  }, [marksByCandidate, questions]);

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
      const keys = byQuestionId(keyRows as AnswerKey[]);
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
        const answers = byQuestionId(a.data as Pick<Answer, 'question_id' | 'rich_text_json' | 'code' | 'diagram_scene'>[] | null);
        const stored = byQuestionId(m.data as Mark[] | null);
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
    try { await fn(); } catch (e) { setError(await errorMessage(e)); }
    setBusyId(null);
  };

  const resetPassword = (c: Candidate) => act(c, async () => {
    const extend = isExpired(c.access_expires_at) ? defaultExtension() : undefined;
    const data = await invokeAdmin({ action: 'reset_password', candidate_id: c.id, access_expires_at: extend });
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
    if (extend) patch.access_expires_at = defaultExtension();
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

  const visible = useMemo(() => {
    const needle = filter.toLowerCase();
    return (candidates ?? []).filter((c) => !needle || `${c.full_name ?? ''} ${c.email}`.toLowerCase().includes(needle));
  }, [candidates, filter]);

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
                  const score = scores.get(c.id) ?? null;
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
      <ConfirmModal
        open={!!confirmDisable}
        title="Disable this candidate?"
        confirmLabel="Disable"
        variant="danger"
        onClose={() => setConfirmDisable(null)}
        onConfirm={() => void toggleActive(confirmDisable!)}
      >
        <p className="text-sm text-slate-600">
          <strong>{confirmDisable?.email}</strong> loses access straight away, even if they are signed in and working on the
          assessment. Their answers are kept, and you can enable them again.
        </p>
      </ConfirmModal>
      <ConfirmModal
        open={!!confirmReset}
        title="Issue a new password?"
        confirmLabel="Issue new password"
        onClose={() => setConfirmReset(null)}
        onConfirm={() => void resetPassword(confirmReset!)}
      >
        <p className="text-sm text-slate-600">
          The current password for <strong>{confirmReset?.email}</strong> stops working for new sign-ins straight away, so they
          cannot sign back in until you send them the new one. A candidate who is already signed in is not affected.
        </p>
      </ConfirmModal>
      <ConfirmModal
        open={!!confirmReopen}
        title="Reopen this submission?"
        confirmLabel="Reopen"
        onClose={() => setConfirmReopen(null)}
        onConfirm={() => void reopen(confirmReopen!, extendOnReopen && isExpired(confirmReopen!.access_expires_at))}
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
      </ConfirmModal>
      <ConfirmModal
        open={!!confirmDelete}
        title="Delete candidate?"
        confirmLabel="Delete permanently"
        variant="danger"
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          const c = confirmDelete!;
          void act(c, async () => { await invokeAdmin({ action: 'delete', candidate_id: c.id }); await load(); });
        }}
      >
        <p className="text-sm text-slate-600">
          This permanently deletes <strong>{confirmDelete?.email}</strong>, their answers and marks. Export their report first if you need it.
        </p>
      </ConfirmModal>
    </div>
  );
}
