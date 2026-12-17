import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { errorMessage, supabase } from '../../lib/supabase';
import { formatDateTimeSgt, isExpired, isScheduled, toLocalInput } from '../../lib/format';
import { buildInvitationEmail } from '../../lib/invitationEmail';
import type { Candidate } from '../../lib/types';
import { Alert, Button, Modal, inputClass } from '../../components/ui';

export const DEFAULT_ACCESS_DAYS = 3;
export const DAY_MS = 86_400_000;
const daysAfter = (baseMs: number, days: number) => toLocalInput(new Date(baseMs + days * DAY_MS));
/** Expiry suggested for a new candidate: counted from the scheduled start if there is one, otherwise from now. */
const defaultExpiry = (mode: StartMode, start: string) => {
  const from = mode === 'later' ? Date.parse(start) : NaN;
  return daysAfter(Number.isNaN(from) ? Date.now() : from, DEFAULT_ACCESS_DAYS);
};
/** Tomorrow at 10:00, the admin's time: only a starting point for the picker. */
const defaultStart = () => {
  const d = new Date(Date.now() + DAY_MS);
  d.setHours(10, 0, 0, 0);
  return toLocalInput(d);
};
const portalUrl = () => window.location.href.split('#')[0];

export interface Credentials {
  candidate: Candidate;
  password: string;
  isNew: boolean;
  /** A start time was requested but the server did not store it, so the candidate can sign in already. */
  startNotSaved?: boolean;
}

type StartMode = 'now' | 'later';

/** Calls the admin-candidates Edge Function and surfaces its JSON error body. */
export async function invokeAdmin(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke('admin-candidates', { body });
  if (error) throw new Error(await errorMessage(error));
  if (data?.error) throw new Error(data.error);
  return data;
}

export function AddCandidateModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (c: Credentials) => void }) {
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
      const data = await invokeAdmin({ action: 'create', email, full_name: name, access_starts_at: startsAt, access_expires_at: new Date(expiry).toISOString() });
      // An Edge Function deployed before scheduling existed ignores the start time without an error.
      onCreated({ candidate: data.candidate, password: data.password, isNew: true, startNotSaved: !!startsAt && !data.candidate.access_starts_at });
    } catch (err) {
      setError(await errorMessage(err));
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

export function CredentialsModal({ creds, onClose }: { creds: Credentials | null; onClose: () => void }) {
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

export function AccessModal({ candidate, onClose, onSaved }: { candidate: Candidate | null; onClose: () => void; onSaved: () => void }) {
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
