import { useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '../../lib/auth';
import { formatDeadlineSgt } from '../../lib/format';
import { supabase } from '../../lib/supabase';
import { hasUnsyncedEdits } from '../../lib/useAutosave';
import type { Candidate } from '../../lib/types';
import { Alert, Button, FullPageSpinner } from '../../components/ui';
import CandidateHeader from '../../components/CandidateHeader';

/** How often a waiting page re-reads the account, so a start time the admin moves is picked up. */
const RECHECK_MS = 60_000;

/**
 * Holds a candidate with a scheduled start on a waiting screen until the server says access is open.
 * The database enforces the start time (migration 006); this only avoids showing an empty assessment.
 */
export default function ScheduledGate({ candidate, children }: { candidate: Candidate; children: ReactNode }) {
  const { refreshCandidate, signOut } = useAuth();
  const startsAt = candidate.access_starts_at ?? null;
  // Remembers which start time the answer was for, so a rescheduled one is never judged by the old answer.
  const [checked, setChecked] = useState<{ startsAt: string; open: boolean } | null>(null);

  useEffect(() => {
    if (!startsAt) return;
    let cancelled = false;
    let timer: number | undefined;
    const check = async () => {
      const { data, error } = await supabase.rpc('seconds_until_start');
      if (cancelled) return;
      // Server clock first; the browser's is only a fallback when the call itself fails.
      const seconds = error ? Math.ceil((Date.parse(startsAt) - Date.now()) / 1000) : Number(data);
      const open = !(seconds > 0);
      setChecked({ startsAt, open });
      if (open) return;
      timer = window.setTimeout(async () => {
        await refreshCandidate().catch(() => null);
        if (!cancelled) void check();
      }, Math.min(seconds * 1000, RECHECK_MS));
    };
    void check();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [startsAt, refreshCandidate]);

  if (!startsAt) return <>{children}</>;
  if (checked?.startsAt !== startsAt) return <FullPageSpinner />;
  if (checked.open) return <>{children}</>;

  return (
    <div className="min-h-screen">
      <CandidateHeader right={<Button variant="ghost" onClick={() => signOut()}>Sign out</Button>} />
      <main className="mx-auto max-w-xl px-4 py-16">
        <div className="space-y-4 rounded-xl border border-slate-200 bg-surface p-8 text-center shadow-sm">
          <h1 className="text-xl font-bold">Your assessment is not open yet</h1>
          <p className="text-slate-600">
            It opens on <strong>{formatDeadlineSgt(startsAt)} (Singapore Time)</strong>.
          </p>
          <p className="text-sm text-slate-600">
            Access then lasts until {formatDeadlineSgt(candidate.access_expires_at)} (Singapore Time). You can leave this
            page open and it will unlock by itself, or sign in again later.
          </p>
          {hasUnsyncedEdits(candidate.id) && (
            <Alert kind="warning">
              Some of your recent edits are not saved yet. They are kept in this browser and will be restored when access
              opens again. Do not clear this browser's site data until then.
            </Alert>
          )}
        </div>
      </main>
    </div>
  );
}
