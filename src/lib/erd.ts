/**
 * Pure helpers behind the diagram editor's ERD toolbar: parsing a column list, sizing a table, building the
 * Excalidraw elements for it, and wiring a relationship (crow's foot) connector between two tables.
 *
 * Everything produced is a plain Excalidraw element (rectangles, bound text, an elbow arrow), so a saved scene
 * renders in the reviewer's view and in the PNG / Word export with no extra code. The only addition is
 * `customData.erd`, which lets the toolbar recognise a table again; Excalidraw ignores it when drawing.
 *
 * Nothing here imports Excalidraw at runtime, so it stays out of the main bundle and is unit-testable in node.
 */

export interface ErdColumn {
  /** Key markers such as 'PK', 'FK', 'UK' or 'PK,FK'; '' when the column has none. */
  key: string;
  name: string;
  type: string;
}

export interface TableColour {
  id: string;
  label: string;
  /** Header fill and outline. */
  header: string;
  /** Body fill. */
  body: string;
}

export const TABLE_COLOURS: readonly TableColour[] = [
  { id: 'blue', label: 'Blue', header: '#1971c2', body: '#e7f5ff' },
  { id: 'green', label: 'Green', header: '#2f9e44', body: '#ebfbee' },
  { id: 'orange', label: 'Orange', header: '#e8590c', body: '#fff4e6' },
  { id: 'pink', label: 'Pink', header: '#c2255c', body: '#fff0f6' },
  { id: 'violet', label: 'Violet', header: '#6741d9', body: '#f3f0ff' },
  { id: 'slate', label: 'Slate', header: '#495057', body: '#f1f3f5' },
];

export const DEFAULT_TABLE_NAME = 'table_name';
export const DEFAULT_COLUMNS_TEXT = 'PK id INT\nFK parent_id INT\nname VARCHAR(100)\ncreated_at TIMESTAMP';

const KEY_TOKEN = /^(?:PK|FK|UK)(?:,(?:PK|FK|UK))*,?$/i;

/** Parses "PK id INT", "FK customer_id INT", "name VARCHAR(50)" or just "name" lines. Blank lines are dropped. */
export function parseColumns(text: string): ErdColumn[] {
  const out: ErdColumn[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    // Leading key markers: "PK id", "PK,FK id", "PK, FK id" and "PK FK id" all give a combined marker.
    const keys: string[] = [];
    let i = 0;
    while (i < parts.length - 1 && KEY_TOKEN.test(parts[i])) keys.push(parts[i++].replace(/,$/, ''));
    const key = keys.join(',').toUpperCase();
    const rest = parts.slice(i);
    if (!rest.length) continue;
    out.push({ key, name: rest[0], type: rest.slice(1).join(' ') });
  }
  return out;
}

/** Lays columns out as aligned monospace lines: key marker, name, then type. */
export function formatColumns(cols: readonly ErdColumn[]): string {
  const keyWidth = Math.max(0, ...cols.map((c) => c.key.length));
  const nameWidth = Math.max(0, ...cols.map((c) => c.name.length));
  return cols
    .map((c) => {
      const key = keyWidth ? c.key.padEnd(keyWidth) + ' ' : '';
      const name = c.type ? c.name.padEnd(nameWidth) : c.name;
      return `${key}${name}${c.type ? ' ' + c.type : ''}`.trimEnd();
    })
    .join('\n');
}

// Layout constants. Excalidraw wraps bound text to the container width, so the width estimate errs wide.
const BODY_FONT = 14;
const HEADER_FONT = 18;
const BODY_CHAR_W = BODY_FONT * 0.66;
const HEADER_CHAR_W = HEADER_FONT * 0.62;
const LINE_HEIGHT = 1.3;
const TEXT_PADDING = 10;
export const HEADER_HEIGHT = 38;
export const MIN_TABLE_WIDTH = 190;

export function tableSize(name: string, bodyText: string): { width: number; height: number; bodyHeight: number } {
  const lines = bodyText.split('\n');
  const longest = Math.max(0, ...lines.map((l) => l.length));
  const width = Math.max(MIN_TABLE_WIDTH, Math.ceil(longest * BODY_CHAR_W + 2 * TEXT_PADDING + 12), Math.ceil(name.length * HEADER_CHAR_W + 2 * TEXT_PADDING + 12));
  const bodyHeight = Math.max(44, Math.ceil(lines.length * BODY_FONT * LINE_HEIGHT + 2 * TEXT_PADDING));
  return { width: Math.ceil(width / 10) * 10, height: HEADER_HEIGHT + bodyHeight, bodyHeight };
}

export interface TableSpec {
  name: string;
  columnsText: string;
  colourId?: string;
  x: number;
  y: number;
}

export const ERD_ROLE_HEADER = 'header';
export const ERD_ROLE_BODY = 'body';

export interface ErdMeta {
  role: typeof ERD_ROLE_HEADER | typeof ERD_ROLE_BODY;
  tableId: string;
}

function randomId(): string {
  return Math.random().toString(36).slice(2, 12);
}

/**
 * Skeleton elements (for `convertToExcalidrawElements`) of one table: a coloured header box and a body box under
 * it that share a border, both with square corners, grouped so they move and resize together.
 */
export function buildTableSkeleton(spec: TableSpec): Record<string, unknown>[] {
  const colour = TABLE_COLOURS.find((c) => c.id === spec.colourId) ?? TABLE_COLOURS[0];
  const name = spec.name.trim() || DEFAULT_TABLE_NAME;
  const body = formatColumns(parseColumns(spec.columnsText));
  const { width, bodyHeight } = tableSize(name, body);
  const groupId = `erd-${randomId()}`;
  const tableId = groupId;
  const common = {
    type: 'rectangle',
    x: spec.x,
    width,
    roundness: null,
    strokeColor: colour.header,
    strokeWidth: 2,
    fillStyle: 'solid',
    roughness: 0,
    groupIds: [groupId],
  };
  return [
    {
      ...common,
      y: spec.y,
      height: HEADER_HEIGHT,
      backgroundColor: colour.header,
      customData: { erd: { role: ERD_ROLE_HEADER, tableId } satisfies ErdMeta },
      label: { text: name, fontSize: HEADER_FONT, fontFamily: 2, strokeColor: '#ffffff', textAlign: 'center', verticalAlign: 'middle', groupIds: [groupId] },
    },
    {
      ...common,
      y: spec.y + HEADER_HEIGHT,
      height: bodyHeight,
      backgroundColor: colour.body,
      customData: { erd: { role: ERD_ROLE_BODY, tableId } satisfies ErdMeta },
      label: { text: body || ' ', fontSize: BODY_FONT, fontFamily: 3, strokeColor: '#1e1e1e', textAlign: 'left', verticalAlign: 'top', groupIds: [groupId] },
    },
  ];
}

/** Excalidraw's inset between a container's edge and its bound text. */
const BOUND_TEXT_PADDING = 5;

interface TextLike extends ElementLike {
  containerId?: string | null;
  text?: string;
  fontSize?: number;
  lineHeight?: number;
}

/**
 * `convertToExcalidrawElements` measures each label with whatever font is loaded at that moment. The first time a
 * monospace table is inserted the real font is usually not loaded yet, so the label is measured with a narrower
 * fallback and its box comes out too small; Excalidraw draws text inside its own box, so the ends of the lines are
 * cut off. This resizes every table label to the space its table gives it (the table width already has headroom).
 */
export function fitTableLabels<T extends TextLike>(elements: readonly T[]): T[] {
  const byId = new Map(elements.map((e) => [e.id, e]));
  return elements.map((el) => {
    if (el.type !== 'text' || !el.containerId) return el;
    const container = byId.get(el.containerId);
    const role = container && erdMeta(container)?.role;
    if (!container || !role) return el;
    const lines = (el.text ?? '').split('\n').length;
    const height = Math.ceil(lines * (el.fontSize ?? BODY_FONT) * (el.lineHeight ?? 1.25));
    const width = container.width - 2 * BOUND_TEXT_PADDING;
    const y = role === ERD_ROLE_HEADER ? container.y + (container.height - height) / 2 : container.y + BOUND_TEXT_PADDING;
    return { ...el, x: container.x + BOUND_TEXT_PADDING, y, width, height };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Relationships (crow's foot notation)

export type Arrowhead = 'crowfoot_one' | 'crowfoot_many' | 'crowfoot_one_or_many';

export interface RelationshipPreset {
  id: string;
  label: string;
  title: string;
  /** Marker at the first table / the second table. */
  start: Arrowhead;
  end: Arrowhead;
}

export const RELATIONSHIP_PRESETS: readonly RelationshipPreset[] = [
  { id: '1-1', label: '1 : 1', title: 'One to one', start: 'crowfoot_one', end: 'crowfoot_one' },
  { id: '1-n', label: '1 : N', title: 'One to many (first table is the “one” side)', start: 'crowfoot_one', end: 'crowfoot_many' },
  { id: 'n-1', label: 'N : 1', title: 'Many to one (second table is the “one” side)', start: 'crowfoot_many', end: 'crowfoot_one' },
  { id: 'n-m', label: 'N : M', title: 'Many to many', start: 'crowfoot_many', end: 'crowfoot_many' },
  { id: '1-1n', label: '1 : 1..N', title: 'One to one-or-many (at least one)', start: 'crowfoot_one', end: 'crowfoot_one_or_many' },
];

/** Minimal element shape the helpers need, so they work on real Excalidraw elements and on test fixtures. */
export interface ElementLike {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  customData?: Record<string, unknown> | null;
  boundElements?: readonly { id: string; type: string }[] | null;
}

export function erdMeta(el: { customData?: Record<string, unknown> | null }): ErdMeta | null {
  const m = el.customData?.erd as Partial<ErdMeta> | undefined;
  if (!m || typeof m.tableId !== 'string') return null;
  if (m.role !== ERD_ROLE_HEADER && m.role !== ERD_ROLE_BODY) return null;
  return { role: m.role, tableId: m.tableId };
}

/**
 * Tables among the selected elements, in the order they were selected. A table counts once however many of
 * its parts (header, body) are selected. Returns the body rectangle of each, which is what connectors attach to.
 */
export function selectedTables<T extends ElementLike>(elements: readonly T[], selectedIds: readonly string[]): T[] {
  const live = elements.filter((e) => !e.isDeleted);
  const byId = new Map(live.map((e) => [e.id, e]));
  const seen = new Set<string>();
  const out: T[] = [];
  for (const id of selectedIds) {
    const el = byId.get(id);
    const meta = el && erdMeta(el);
    if (!el || !meta || seen.has(meta.tableId)) continue;
    seen.add(meta.tableId);
    const body = live.find((e) => erdMeta(e)?.tableId === meta.tableId && erdMeta(e)?.role === ERD_ROLE_BODY);
    if (body) out.push(body);
  }
  return out;
}

export type Side = 'left' | 'right' | 'top' | 'bottom';

/** Which sides of `a` and `b` face each other, so the connector takes the short, uncrossed route. */
export function facingSides(a: ElementLike, b: ElementLike): { from: Side; to: Side } {
  if (b.x >= a.x + a.width) return { from: 'right', to: 'left' };
  if (b.x + b.width <= a.x) return { from: 'left', to: 'right' };
  return b.y >= a.y ? { from: 'bottom', to: 'top' } : { from: 'top', to: 'bottom' };
}

const SIDE_FIXED_POINT: Record<Side, [number, number]> = {
  left: [0, 0.5],
  right: [1, 0.5],
  top: [0.5, 0],
  bottom: [0.5, 1],
};

function sidePoint(el: ElementLike, side: Side): [number, number] {
  const [fx, fy] = SIDE_FIXED_POINT[side];
  return [el.x + el.width * fx, el.y + el.height * fy];
}

export interface ConnectorSpec {
  arrow: Record<string, unknown>;
  /** boundElements entries to add to the first / second table. */
  ref: { id: string; type: 'arrow' };
}

/**
 * An elbow (right-angle) arrow bound to the two body rectangles, with crow's foot markers from `preset`.
 * Excalidraw re-routes elbow arrows by itself when either table is moved, so only a starting route is built here.
 */
export function buildConnector(a: ElementLike, b: ElementLike, preset: RelationshipPreset): ConnectorSpec {
  const { from, to } = facingSides(a, b);
  const [sx, sy] = sidePoint(a, from);
  const [ex, ey] = sidePoint(b, to);
  const dx = ex - sx;
  const dy = ey - sy;
  const horizontal = from === 'left' || from === 'right';
  const points: [number, number][] = horizontal
    ? [[0, 0], [dx / 2, 0], [dx / 2, dy], [dx, dy]]
    : [[0, 0], [0, dy / 2], [dx, dy / 2], [dx, dy]];
  const id = `erd-rel-${randomId()}`;
  const arrow = {
    id,
    type: 'arrow',
    x: sx,
    y: sy,
    width: Math.abs(dx),
    height: Math.abs(dy),
    points,
    elbowed: true,
    roundness: null,
    roughness: 0,
    strokeColor: '#1e1e1e',
    strokeWidth: 2,
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    startArrowhead: preset.start,
    endArrowhead: preset.end,
    startBinding: { elementId: a.id, focus: 0, gap: 1, fixedPoint: SIDE_FIXED_POINT[from] },
    endBinding: { elementId: b.id, focus: 0, gap: 1, fixedPoint: SIDE_FIXED_POINT[to] },
    fixedSegments: null,
    startIsSpecial: false,
    endIsSpecial: false,
  };
  return { arrow, ref: { id, type: 'arrow' } };
}
