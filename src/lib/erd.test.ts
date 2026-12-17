import { describe, expect, it } from 'vitest';
import {
  RELATIONSHIP_PRESETS,
  buildConnector,
  buildTableSkeleton,
  erdMeta,
  facingSides,
  fitTableLabels,
  formatColumns,
  parseColumns,
  selectedTables,
  tableSize,
  type ElementLike,
} from './erd';

const el = (over: Partial<ElementLike> & { id: string }): ElementLike => ({ type: 'rectangle', x: 0, y: 0, width: 200, height: 100, ...over });
const meta = (role: 'header' | 'body', tableId: string) => ({ erd: { role, tableId } });

describe('parseColumns', () => {
  it('reads key markers, names and types', () => {
    expect(parseColumns('PK id INT\nFK order_id INT\nname VARCHAR(50)\nnotes')).toEqual([
      { key: 'PK', name: 'id', type: 'INT' },
      { key: 'FK', name: 'order_id', type: 'INT' },
      { key: '', name: 'name', type: 'VARCHAR(50)' },
      { key: '', name: 'notes', type: '' },
    ]);
  });

  it('is case-insensitive and combines markers', () => {
    expect(parseColumns('pk,fk user_id int')[0]).toEqual({ key: 'PK,FK', name: 'user_id', type: 'int' });
    expect(parseColumns('PK, FK user_id int')[0].key).toBe('PK,FK');
    expect(parseColumns('PK FK user_id int')[0].key).toBe('PK,FK');
  });

  it('keeps multi-word types and ignores blank lines and a lone marker word', () => {
    expect(parseColumns('\n  price  DECIMAL(10, 2) NOT NULL \n\n')).toEqual([{ key: '', name: 'price', type: 'DECIMAL(10, 2) NOT NULL' }]);
    expect(parseColumns('PK')).toEqual([{ key: '', name: 'PK', type: '' }]);
  });
});

describe('formatColumns', () => {
  it('aligns the marker, name and type columns', () => {
    const text = formatColumns(parseColumns('PK id INT\nFK customer_id INT\nname VARCHAR(50)'));
    expect(text.split('\n')).toEqual(['PK id          INT', 'FK customer_id INT', '   name        VARCHAR(50)']);
  });

  it('adds no marker column when no column has one', () => {
    expect(formatColumns(parseColumns('a INT\nlonger TEXT'))).toBe('a      INT\nlonger TEXT');
  });
});

describe('tableSize', () => {
  it('grows with the widest line and the number of rows, never below the minimum', () => {
    const small = tableSize('t', 'id');
    const wide = tableSize('t', 'x'.repeat(60));
    const tall = tableSize('t', 'a\nb\nc\nd\ne\nf');
    expect(small.width).toBeGreaterThanOrEqual(190);
    expect(wide.width).toBeGreaterThan(small.width);
    expect(tall.height).toBeGreaterThan(small.height);
  });

  it('is wide enough for a long table name', () => {
    expect(tableSize('a_really_long_table_name_for_orders', 'id').width).toBeGreaterThan(190);
  });
});

describe('buildTableSkeleton', () => {
  const sk = buildTableSkeleton({ name: 'orders', columnsText: 'PK id INT\ncustomer TEXT', colourId: 'green', x: 100, y: 50 }) as Array<Record<string, any>>;

  it('is a header over a body, both square-cornered and in one group', () => {
    expect(sk).toHaveLength(2);
    const [header, body] = sk;
    expect(header.roundness).toBeNull();
    expect(body.roundness).toBeNull();
    expect(header.x).toBe(body.x);
    expect(header.width).toBe(body.width);
    expect(body.y).toBe(header.y + header.height);
    expect(header.groupIds).toEqual(body.groupIds);
    expect(header.groupIds).toHaveLength(1);
    expect(header.label.text).toBe('orders');
    expect(body.label.text).toBe('PK id       INT\n   customer TEXT');
  });

  it('tags the parts so the toolbar can find the table again', () => {
    expect(erdMeta(sk[0] as never)).toEqual({ role: 'header', tableId: sk[0].groupIds[0] });
    expect(erdMeta(sk[1] as never)).toEqual({ role: 'body', tableId: sk[0].groupIds[0] });
  });

  it('falls back to defaults for a blank name or unknown colour', () => {
    const d = buildTableSkeleton({ name: '  ', columnsText: 'id', colourId: 'nope', x: 0, y: 0 }) as Array<Record<string, any>>;
    expect(d[0].label.text).toBe('table_name');
    expect(d[0].backgroundColor).toBe('#1971c2');
  });

  it('gives each table its own group', () => {
    const other = buildTableSkeleton({ name: 'x', columnsText: 'id', x: 0, y: 0 }) as Array<Record<string, any>>;
    expect(other[0].groupIds[0]).not.toBe(sk[0].groupIds[0]);
  });
});

describe('erdMeta', () => {
  it('rejects missing or malformed metadata', () => {
    expect(erdMeta({})).toBeNull();
    expect(erdMeta({ customData: { erd: { role: 'nope', tableId: 't' } } })).toBeNull();
    expect(erdMeta({ customData: { erd: { role: 'body' } } })).toBeNull();
  });
});

describe('selectedTables', () => {
  const elements = [
    el({ id: 'h1', customData: meta('header', 't1') }),
    el({ id: 'b1', customData: meta('body', 't1') }),
    el({ id: 'h2', customData: meta('header', 't2') }),
    el({ id: 'b2', customData: meta('body', 't2') }),
    el({ id: 'plain' }),
  ];

  it('counts a table once however many of its parts are selected, in selection order, as body rectangles', () => {
    expect(selectedTables(elements, ['h2', 'b2', 'h1', 'b1']).map((e) => e.id)).toEqual(['b2', 'b1']);
  });

  it('ignores non-table and deleted elements', () => {
    expect(selectedTables(elements, ['plain'])).toEqual([]);
    expect(selectedTables(elements.map((e) => (e.id === 'b1' ? { ...e, isDeleted: true } : e)), ['h1'])).toEqual([]);
  });
});

describe('facingSides', () => {
  const a = el({ id: 'a', x: 0, y: 0 });
  it('connects side to side when one table is beside the other', () => {
    expect(facingSides(a, el({ id: 'b', x: 400, y: 30 }))).toEqual({ from: 'right', to: 'left' });
    expect(facingSides(a, el({ id: 'b', x: -400, y: 30 }))).toEqual({ from: 'left', to: 'right' });
  });
  it('connects top to bottom when they overlap horizontally', () => {
    expect(facingSides(a, el({ id: 'b', x: 50, y: 300 }))).toEqual({ from: 'bottom', to: 'top' });
    expect(facingSides(a, el({ id: 'b', x: 50, y: -300 }))).toEqual({ from: 'top', to: 'bottom' });
  });
});

describe('buildConnector', () => {
  const a = el({ id: 'a', x: 0, y: 0, width: 200, height: 100 });
  const b = el({ id: 'b', x: 400, y: 200, width: 200, height: 100 });
  const oneToMany = RELATIONSHIP_PRESETS.find((p) => p.id === '1-n')!;
  const { arrow, ref } = buildConnector(a, b, oneToMany) as { arrow: Record<string, any>; ref: { id: string; type: string } };

  it('is an elbow arrow bound to both tables with the preset markers', () => {
    expect(arrow.type).toBe('arrow');
    expect(arrow.elbowed).toBe(true);
    expect(arrow.startArrowhead).toBe('crowfoot_one');
    expect(arrow.endArrowhead).toBe('crowfoot_many');
    expect(arrow.startBinding).toMatchObject({ elementId: 'a', fixedPoint: [1, 0.5] });
    expect(arrow.endBinding).toMatchObject({ elementId: 'b', fixedPoint: [0, 0.5] });
    expect(ref).toEqual({ id: arrow.id, type: 'arrow' });
  });

  it('starts on the first table’s edge and ends on the second’s', () => {
    expect([arrow.x, arrow.y]).toEqual([200, 50]);
    const last = arrow.points[arrow.points.length - 1];
    expect([arrow.x + last[0], arrow.y + last[1]]).toEqual([400, 250]);
    expect(arrow.points.every((p: number[], i: number, all: number[][]) => i === 0 || p[0] === all[i - 1][0] || p[1] === all[i - 1][1])).toBe(true);
  });

  it('routes vertically between tables stacked on top of each other', () => {
    const c = buildConnector(a, el({ id: 'c', x: 0, y: 300 }), oneToMany).arrow as Record<string, any>;
    expect(c.startBinding.fixedPoint).toEqual([0.5, 1]);
    expect(c.endBinding.fixedPoint).toEqual([0.5, 0]);
  });
});

describe('RELATIONSHIP_PRESETS', () => {
  it('has unique ids and only crow’s foot markers', () => {
    expect(new Set(RELATIONSHIP_PRESETS.map((p) => p.id)).size).toBe(RELATIONSHIP_PRESETS.length);
    for (const p of RELATIONSHIP_PRESETS) {
      expect(p.start).toMatch(/^crowfoot_/);
      expect(p.end).toMatch(/^crowfoot_/);
    }
  });
});

describe('fitTableLabels', () => {
  const rect = (id: string, role: 'header' | 'body', y: number, height: number) =>
    ({ ...el({ id, x: 100, y, width: 300, height, customData: meta(role, 't') }) });
  const text = (id: string, containerId: string | null, body: string) =>
    ({ ...el({ id, type: 'text', x: 0, y: 0, width: 40, height: 10 }), containerId, text: body, fontSize: 14, lineHeight: 1.2 });

  it('sizes a body label to its container, top-left, whatever width it was measured at', () => {
    const [, label] = fitTableLabels([rect('b', 'body', 138, 80), text('l', 'b', 'a\nb\nc')]);
    expect(label).toMatchObject({ x: 105, y: 143, width: 290 });
    expect(label.height).toBe(Math.ceil(3 * 14 * 1.2));
  });

  it('centres a header label vertically', () => {
    const [, label] = fitTableLabels([rect('h', 'header', 100, 38), text('l', 'h', 'orders')]);
    expect(label.y).toBe(100 + (38 - Math.ceil(14 * 1.2)) / 2);
  });

  it('leaves other text and containers alone', () => {
    const free = text('free', null, 'note');
    const plain = el({ id: 'plain' });
    const inPlain = text('t2', 'plain', 'x');
    expect(fitTableLabels([plain, free, inPlain])).toEqual([plain, free, inPlain]);
  });
});
