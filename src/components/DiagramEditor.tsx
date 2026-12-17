import { useCallback, useEffect, useRef, useState } from 'react';
import { Excalidraw, exportToBlob, getSceneVersion } from '@excalidraw/excalidraw';
import type { AppState, ExcalidrawImperativeAPI, BinaryFiles } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import '@excalidraw/excalidraw/index.css';
import type { DiagramScene } from '../lib/types';
import { registerDiagramFlush, trackDiagramSave } from '../lib/diagramFlush';
import { useTheme } from '../lib/theme';
import { reviewElements, safeFiles } from '../lib/diagramScene';
import { configureExcalidrawAssets } from '../lib/excalidrawAssets';
import { selectedTables, type ElementLike } from '../lib/erd';
import ErdToolbar, { NO_SELECTION, type ErdSelection } from './ErdToolbar';

configureExcalidrawAssets();

interface Props {
  initialScene: DiagramScene | null;
  onChange?: (scene: DiagramScene, png: string | null) => void;
  readOnly?: boolean;
  height?: number;
}

const SAVE_DEBOUNCE_MS = 1500;

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export default function DiagramEditor({ initialScene, onChange, readOnly = false, height = 560 }: Props) {
  const { theme } = useTheme();
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [selection, setSelection] = useState<ErdSelection>(NO_SELECTION);
  const lastVersion = useRef<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // Latest scene seen in onChange. emit() must read this, not the imperative API: on unmount Excalidraw
  // swaps in an empty Scene (and files = {}) *before* our effect cleanup runs, so querying the API there
  // would save an empty diagram over the candidate's real one.
  const latest = useRef<{ elements: readonly ExcalidrawElement[]; files: BinaryFiles } | null>(null);

  const emit = useCallback((): Promise<void> => {
    const snap = latest.current;
    if (!snap) return Promise.resolve();
    const elements = snap.elements.filter((el) => !el.isDeleted);
    const files = snap.files;
    return trackDiagramSave((async () => {
      const scene: DiagramScene = {
        elements: elements as unknown as Record<string, unknown>[],
        appState: { viewBackgroundColor: '#ffffff' },
        files: files as unknown as Record<string, unknown>,
      };
      let png: string | null = null;
      if (elements.length > 0) {
        try {
          const blob = await exportToBlob({
            elements,
            files,
            appState: { exportBackground: true, viewBackgroundColor: '#ffffff' },
            mimeType: 'image/png',
            exportPadding: 24,
            maxWidthOrHeight: 1800,
          });
          png = await blobToDataUrl(blob);
        } catch {
          png = null;
        }
      }
      onChangeRef.current?.(scene, png);
    })());
  }, []);

  // Emit a pending debounced change now (unmount, Save & exit, submit).
  const flushPending = useCallback(async () => {
    if (timer.current === undefined) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    await emit();
  }, [emit]);

  useEffect(() => {
    if (readOnly) return;
    registerDiagramFlush(flushPending);
    return () => {
      registerDiagramFlush(null);
      void flushPending(); // e.g. switching question within the debounce window
    };
  }, [flushPending, readOnly]);

  const handleChange = (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
    if (readOnly) return;
    latest.current = { elements, files };
    // What the ERD toolbar needs to know to enable its buttons. Primitive fields, so most calls bail out of the re-render.
    const ids = Object.keys(appState.selectedElementIds);
    const tables = ids.length ? selectedTables(elements as unknown as ElementLike[], ids).length : 0;
    const arrows = ids.length ? elements.filter((el) => el.type === 'arrow' && !el.isDeleted && appState.selectedElementIds[el.id]).length : 0;
    const grid = !!appState.gridModeEnabled;
    setSelection((prev) => (prev.tables === tables && prev.arrows === arrows && prev.grid === grid ? prev : { tables, arrows, grid }));
    const version = getSceneVersion(elements);
    if (lastVersion.current === null) {
      lastVersion.current = version; // initial render
      return;
    }
    if (version === lastVersion.current) return; // pointer moves, selection etc.
    lastVersion.current = version;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      void emit();
    }, SAVE_DEBOUNCE_MS);
  };

  return (
    <div
      className={
        fullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-surface p-3'
          : 'flex flex-col overflow-hidden rounded-lg border border-slate-300 bg-surface'
      }
    >
      {!readOnly && (
        <div className="relative flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5">
          <ErdToolbar api={api} selection={selection} />
          <button
            type="button"
            onClick={() => setFullscreen((f) => !f)}
            className="ml-auto rounded px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-200"
          >
            {fullscreen ? '✕ Exit full screen' : '⛶ Full screen'}
          </button>
        </div>
      )}
      <div style={fullscreen ? { flex: 1 } : { height }}>
        <Excalidraw
          excalidrawAPI={setApi}
          theme={theme}
          initialData={{
            // A read-only view is the reviewer's: strip element links so a candidate-planted hyperlink cannot be clicked.
            elements: (readOnly ? reviewElements(initialScene) : (initialScene?.elements ?? [])) as never,
            files: safeFiles(initialScene?.files),
            appState: {
              viewBackgroundColor: '#ffffff',
              currentItemFontFamily: 2 as never,
              // Defaults for shapes drawn by hand, so they match the tables: square corners, clean lines, right-angle connectors.
              currentItemRoundness: 'sharp',
              currentItemRoughness: 0,
              currentItemArrowType: 'elbow',
            },
            scrollToContent: true,
          }}
          onChange={handleChange}
          viewModeEnabled={readOnly}
          UIOptions={{
            canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: !readOnly, toggleTheme: false },
            tools: { image: false },
          }}
        />
      </div>
    </div>
  );
}
