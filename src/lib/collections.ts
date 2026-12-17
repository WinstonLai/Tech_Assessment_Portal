/** Rows keyed by their question id (one row per question, e.g. one candidate's answers or marks). */
export function byQuestionId<T extends { question_id: string }>(rows: readonly T[] | null | undefined): Record<string, T> {
  return Object.fromEntries((rows ?? []).map((r) => [r.question_id, r]));
}
