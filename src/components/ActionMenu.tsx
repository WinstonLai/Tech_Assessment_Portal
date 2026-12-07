import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

export interface ActionItem {
  label: string;
  onSelect: () => void;
  /** Styled red and set apart below a divider, away from the everyday actions. */
  danger?: boolean;
}

const GAP = 4;

/**
 * A "⋯" button that opens a small menu. The menu is position:fixed so that a scrolling container (the candidates
 * table has overflow-x-auto) cannot clip it; because it then would not move with the page, scrolling closes it.
 */
export default function ActionMenu({ label, items, disabled }: { label: string; items: ActionItem[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const entries = () => Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);

  const close = (refocus = true) => {
    setOpen(false);
    setPos(null);
    if (refocus) triggerRef.current?.focus();
  };

  // Placed after the menu has rendered (still invisible), because flipping upward depends on its height.
  useLayoutEffect(() => {
    if (!open || !triggerRef.current || !menuRef.current) return;
    const button = triggerRef.current.getBoundingClientRect();
    const height = menuRef.current.offsetHeight;
    const below = button.bottom + GAP;
    const fitsBelow = below + height <= window.innerHeight;
    setPos({
      top: fitsBelow ? below : Math.max(GAP, button.top - GAP - height),
      right: Math.max(GAP, document.documentElement.clientWidth - button.right),
    });
  }, [open]);

  // Focus the first entry once the menu is visible (an invisible element cannot take focus).
  useEffect(() => { if (pos) entries()[0]?.focus({ preventScroll: true }); }, [pos]);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !triggerRef.current?.contains(t)) close(false);
    };
    const dismiss = () => close(false);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, [open]);

  const onKeyDown = (e: KeyboardEvent) => {
    const list = entries();
    const at = list.indexOf(document.activeElement as HTMLButtonElement);
    const go = (i: number) => { e.preventDefault(); list[(i + list.length) % list.length]?.focus(); };
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'Tab') close(); // focus goes back to the trigger, then Tab moves on from there
    else if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        title="More actions"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? close() : setOpen(true))}
        className="inline-flex h-8 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-surface text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400"
      >
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
          <circle cx="5" cy="12" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="19" cy="12" r="2" />
        </svg>
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
          style={pos ?? { top: 0, right: 0, visibility: 'hidden' }}
          className="fixed z-40 min-w-48 rounded-lg border border-slate-300 bg-surface-raised py-1 text-left shadow-xl ring-1 ring-slate-900/5"
        >
          {items.map((item) => (
            <div key={item.label} role="none" className={item.danger ? 'mt-1 border-t border-slate-200 pt-1' : ''}>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                // Refocus the trigger first, so a dialog opened by the action returns focus there when it closes.
                onClick={() => { close(); item.onSelect(); }}
                className={`block w-full px-4 py-2 text-left text-sm hover:bg-slate-100 focus:bg-slate-100 focus:outline-none ${
                  item.danger ? 'text-rose-700 dark:text-rose-300' : 'text-slate-800'
                }`}
              >
                {item.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
