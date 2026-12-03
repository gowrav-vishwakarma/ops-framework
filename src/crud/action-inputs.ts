import type { ActionInput } from './entity-action.js';

/**
 * The problems of an action's body against its declared `inputs`, by field: a required one left empty, a `select` given
 * a value outside its options (compared as given: `'true'` is not `true`). Empty when all is well.
 */
export function actionInputProblems(inputs: readonly ActionInput[], body: Record<string, unknown>): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  for (const field of inputs) {
    const given = body[field.id];
    const empty = given === undefined || given === null || String(given).trim() === '';
    if (field.required && empty) (problems[field.id] ??= []).push(`${field.label} is required`);
    else if (!empty && field.options && !field.options.some((option) => option.value === given)) (problems[field.id] ??= []).push(`${field.label} must be one of: ${field.options.map((option) => option.label).join(', ')}`);
  }
  return problems;
}
