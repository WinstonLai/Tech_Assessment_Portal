import { useEffect, useRef, useState } from 'react';
import { CaptureUpdateAction, convertToExcalidrawElements } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import {
  DEFAULT_COLUMNS_TEXT,
  DEFAULT_TABLE_NAME,
  RELATIONSHIP_PRESETS,
  TABLE_COLOURS,
  buildConnector,
  buildTableSkeleton,
  fitTableLabels,
  parseColumns,
  selectedTables,
  tableSize,
  formatColumns,
  type ElementLike,
  type RelationshipPreset,
} from '../lib/erd';

export interface ErdSelection {
  /** Distinct ERD tables in the selection. */
  tables: number;
  /** Arrows (relationships) in the selection. */
  arrows: number;
  grid: boolean;
}

export const NO_SELECTION: ErdSelection = { tables: 0, arrows: 0, grid: false };

/** Bumps version fields so Excalidraw redraws the element and the editor's change detection sees an edit. */
function patch<T extends ExcalidrawElement>(el: T, changes: Record<string, unknown>): T {
  return { ...el, ...changes, version: el.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31), updated: Date.now() } as T;
}

function selectedIds(api: ExcalidrawImperativeAPI): string[] {
  return Object.entries(api.getAppState().selectedElementIds)
    .filter(([, on]) => on)
    .map(([id]) => id);
}

const btn = 'rounded border border-slate-300 bg-surface px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-surface';

export default function ErdToolbar({ api, selection }: { api: ExcalidrawImperativeAPI | null; selection: ErdSelection }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(DEFAULT_TABLE_NAME);
  const [columns, setColumns] = useState(DEFAULT_COLUMNS_TEXT);
  const [colourId, setColourId] = useState(TABLE_COLOURS[0].id);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) nameRef.current?.select();
  }, [open]);

  const insertTable = () => {
    if (!api) return;
    const st = api.getAppState();
    const zoom = st.zoom.value;
    const existing = api.getSceneElements();
    const { width, height } = tableSize(name.trim() || DEFAULT_TABLE_NAME, formatColumns(parseColumns(columns)));
    // First table: middle of the visible canvas. After that, beside the right-most table so nothing stacks.
    const headers = existing.filter((e) => !e.isDeleted && (e.customData as { erd?: { role?: string } } | undefined)?.erd?.role === 'header');
    const rightmost = headers.reduce<ExcalidrawElement | null>((best, h) => (!best || h.x + h.width > best.x + best.width ? h : best), null);
    const x = rightmost ? Math.round(rightmost.x + rightmost.width + 80) : Math.round(-st.scrollX + st.width / 2 / zoom - width / 2);
    const y = rightmost ? Math.round(rightmost.y) : Math.round(-st.scrollY + st.height / 2 / zoom - height / 2);
    const els = fitTableLabels(convertToExcalidrawElements(buildTableSkeleton({ name, columnsText: columns, colourId, x, y }) as never));
    const groupId = els[0].groupIds[0];
    api.updateScene({
      elements: [...existing, ...els],
      appState: {
        selectedElementIds: Object.fromEntries(els.map((e) => [e.id, true])),
        selectedGroupIds: { [groupId]: true },
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    api.setActiveTool({ type: 'selection' });
    // Bring it into view if it landed off-screen.
    const visibleRight = -st.scrollX + st.width / zoom;
    if (x + width > visibleRight || x < -st.scrollX) api.scrollToContent(els, { animate: true });
    setOpen(false);
    setName(DEFAULT_TABLE_NAME);
  };

  /** Two tables selected -> connect them with this relationship. Otherwise change the selected arrows. */
  const applyRelationship = (preset: RelationshipPreset) => {
    if (!api) return;
    const elements = api.getSceneElements();
    const ids = selectedIds(api);
    const tables = selectedTables(elements as unknown as ElementLike[], ids);
    if (tables.length >= 2) {
      const [a, b] = tables;
      const { arrow, ref } = buildConnector(a, b, preset);
      // The converter builds the arrow but drops pre-made bindings (it only binds from `start`/`end` skeletons), so set them here.
      const [converted] = convertToExcalidrawElements([arrow] as never, { regenerateIds: false });
      const created = { ...converted, startBinding: arrow.startBinding, endBinding: arrow.endBinding } as ExcalidrawElement;
      const next = elements.map((el) =>
        el.id === a.id || el.id === b.id ? patch(el, { boundElements: [...(el.boundElements ?? []), ref] }) : el,
      );
      api.updateScene({ elements: [...next, created], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      return;
    }
    const picked = new Set(ids);
    api.updateScene({
      elements: elements.map((el) =>
        picked.has(el.id) && el.type === 'arrow' ? patch(el, { startArrowhead: preset.start, endArrowhead: preset.end }) : el,
      ),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  };

  const swapEnds = () => {
    if (!api) return;
    const picked = new Set(selectedIds(api));
    api.updateScene({
      elements: api.getSceneElements().map((el) => {
        if (!picked.has(el.id) || el.type !== 'arrow') return el;
        const a = el as unknown as { startArrowhead: unknown; endArrowhead: unknown };
        return patch(el, { startArrowhead: a.endArrowhead, endArrowhead: a.startArrowhead });
      }),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  };

  const toggleGrid = () => {
    if (!api) return;
    api.updateScene({ appState: { gridModeEnabled: !api.getAppState().gridModeEnabled } });
  };

  const canConnect = selection.tables >= 2;
  const canRestyle = selection.arrows > 0;
  const relationshipHint = canConnect
    ? 'Connect the selected tables'
    : canRestyle
      ? 'Change the markers on the selected connector'
      : 'Select two tables (shift-click) to connect them, or select a connector to change its markers';

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="rounded bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700"
      >
        + Table
      </button>

      <span className="mx-1 h-5 w-px bg-slate-300" aria-hidden />
      <span className="text-xs font-semibold text-slate-600">Relationship</span>
      <div className="flex items-center gap-1" role="group" aria-label="Relationship (crow's foot)">
        {RELATIONSHIP_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            title={`${p.title}. ${relationshipHint}`}
            disabled={!api || !(canConnect || canRestyle)}
            onClick={() => applyRelationship(p)}
            className={btn}
          >
            {p.label}
          </button>
        ))}
        <button type="button" title="Swap the markers at each end of the selected connector" disabled={!api || !canRestyle} onClick={swapEnds} className={btn}>
          ⇄ Swap
        </button>
      </div>

      <span className="mx-1 h-5 w-px bg-slate-300" aria-hidden />
      <button
        type="button"
        title="Snap to a grid so tables line up"
        aria-pressed={selection.grid}
        onClick={toggleGrid}
        className={`${btn} ${selection.grid ? 'border-indigo-400 bg-indigo-50 text-indigo-700 dark:text-indigo-200' : ''}`}
      >
        # Grid
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="New table"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) insertTable();
          }}
          className="absolute left-3 top-full z-30 mt-1 w-80 rounded-lg border border-slate-200 bg-surface-raised p-3 shadow-xl"
        >
          <label className="block text-xs font-semibold text-slate-600" htmlFor="erd-table-name">Table name</label>
          <input
            id="erd-table-name"
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full rounded border border-slate-300 bg-surface px-2 py-1 text-sm"
          />
          <label className="mt-3 block text-xs font-semibold text-slate-600" htmlFor="erd-table-columns">Columns, one per line</label>
          <textarea
            id="erd-table-columns"
            value={columns}
            onChange={(e) => setColumns(e.target.value)}
            rows={6}
            spellCheck={false}
            className="mt-1 w-full rounded border border-slate-300 bg-surface px-2 py-1 font-mono text-xs leading-5"
          />
          <p className="mt-1 text-[11px] text-slate-500">
            <code>[PK|FK|UK] name type</code>, e.g. <code>PK id INT</code> or <code>FK order_id INT</code>. Aligned automatically.
          </p>
          <div className="mt-3 flex items-center gap-1.5" role="radiogroup" aria-label="Table colour">
            {TABLE_COLOURS.map((c) => (
              <button
                key={c.id}
                type="button"
                role="radio"
                aria-checked={colourId === c.id}
                aria-label={c.label}
                title={c.label}
                onClick={() => setColourId(c.id)}
                style={{ backgroundColor: c.header }}
                className={`h-6 w-6 rounded-sm ${colourId === c.id ? 'ring-2 ring-slate-900 ring-offset-2 ring-offset-white' : ''}`}
              />
            ))}
          </div>
          <div className="mt-3 flex items-center justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className={btn}>Cancel</button>
            <button
              type="button"
              onClick={insertTable}
              disabled={!api || parseColumns(columns).length === 0}
              className="rounded bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
            >
              Insert table
            </button>
          </div>
        </div>
      )}
    </>
  );
}
