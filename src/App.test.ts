// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Candidate } from './lib/types';

const { auth } = vi.hoisted(() => ({ auth: { candidate: null as unknown } }));

vi.mock('./lib/auth', () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
  useAuth: () => ({ loading: false, session: {}, role: 'candidate', candidate: auth.candidate, signOut: () => {} }),
}));
vi.mock('./lib/supabase', () => ({ supabase: {}, supabaseConfigured: true }));
vi.mock('./pages/LoginPage', () => ({ default: () => 'login page' }));
vi.mock('./pages/candidate/WelcomePage', () => ({ default: () => 'welcome page' }));
vi.mock('./pages/candidate/SubmittedPage', () => ({ default: () => 'submitted page' }));

import App from './App';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

/** Loads the app at a hash address, as a reload does, for a candidate in the given state. */
function open(path: string, over: Partial<Candidate>) {
  auth.candidate = { id: 'c1', is_active: true, access_expires_at: new Date(Date.now() + 86400_000).toISOString(), ...over };
  window.location.hash = path;
  const el = document.createElement('div');
  root = createRoot(el);
  act(() => root!.render(createElement(App)));
  return el;
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe('candidate route guard', () => {
  it('keeps a submitted candidate on the submitted page', () => {
    expect(open('/submitted', { status: 'submitted' }).textContent).toBe('submitted page');
    expect(window.location.hash).toBe('#/submitted');
  });

  it('sends a submitted candidate to the submitted page from anywhere else', () => {
    expect(open('/welcome', { status: 'submitted' }).textContent).toBe('submitted page');
    expect(window.location.hash).toBe('#/submitted');
  });

  it.each(['in_progress', 'not_started'] as const)('moves a reopened (%s) candidate off the submitted page', (status) => {
    expect(open('/submitted', { status }).textContent).toBe('welcome page');
    expect(window.location.hash).toBe('#/welcome');
  });

  it('does not show the submitted page to a reopened candidate who is disabled', () => {
    const el = open('/submitted', { status: 'in_progress', is_active: false });
    expect(el.textContent).toContain('Access unavailable');
    expect(el.textContent).not.toContain('submitted page');
  });
});
