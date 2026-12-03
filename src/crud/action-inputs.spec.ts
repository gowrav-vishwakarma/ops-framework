import { describe, expect, it } from 'vitest';
import { actionInputProblems } from './action-inputs.js';
import type { ActionInput } from './entity-action.js';

describe('action inputs', () => {
  const inputs: ActionInput[] = [
    { id: 'reason', label: 'Reason', required: true },
    { id: 'status', label: 'Status', kind: 'select', required: true, options: [{ value: true, label: 'Active' }, { value: false, label: 'Inactive' }] },
    { id: 'tone', label: 'Tone', kind: 'select', options: [{ value: 'calm', label: 'Calm' }] },
  ];

  it('a required input left empty is a problem on its field; an optional one may be left out', () => {
    expect(actionInputProblems(inputs, { reason: 'ok', status: false })).toEqual({});
    expect(actionInputProblems(inputs, { reason: '  ', status: null })).toEqual({ reason: ['Reason is required'], status: ['Status is required'] });
  });

  it('a select takes its options only, as given: "false" is not false', () => {
    expect(actionInputProblems(inputs, { reason: 'ok', status: 'false' })).toEqual({ status: ['Status must be one of: Active, Inactive'] });
    expect(actionInputProblems(inputs, { reason: 'ok', status: true, tone: 'loud' })).toEqual({ tone: ['Tone must be one of: Calm'] });
  });
});
