import { describe, expect, it } from 'vitest';
import { byQuestionId } from './collections';

describe('byQuestionId', () => {
  it('keys rows by question id', () => {
    const rows = [{ question_id: 'A1', v: 1 }, { question_id: 'B2', v: 2 }];
    expect(byQuestionId(rows)).toEqual({ A1: rows[0], B2: rows[1] });
  });

  it('treats a missing result as no rows', () => {
    expect(byQuestionId(null)).toEqual({});
    expect(byQuestionId(undefined)).toEqual({});
  });
});
