import { describe, expect, it } from 'vitest';
import { operationPresentation, transitionOperation, type OperationEvent, type OperationState } from './media-operation.js';

function apply(events: OperationEvent[]): OperationState {
  return events.reduce(transitionOperation, { phase: 'idle' });
}

describe('media operation state', () => {
  it('models inspection, format readiness, download, and completion', () => {
    const state = apply([
      { type: 'inspect' }, { type: 'options-loaded', count: 3 }, { type: 'download' }, { type: 'completed' },
    ]);
    expect(state).toEqual({ phase: 'complete' });
    expect(operationPresentation(state, { usesStreamDownloader: false, canCancel: true })).toMatchObject({
      label: 'Sent', disabled: true, selectorsDisabled: false,
    });
  });

  it('preserves the operation when cancel is rejected and returns to the prior phase', () => {
    const state = apply([{ type: 'inspect' }, { type: 'cancel' }, { type: 'cancel-rejected' }]);
    expect(state).toEqual({ phase: 'loading-options' });
    expect(operationPresentation(state, { usesStreamDownloader: false, canCancel: true })).toMatchObject({
      label: 'Cancel', disabled: false, selectorsDisabled: true,
    });
  });

  it('shows immediate visible activity while a non-cancellable stream starts', () => {
    const state = apply([{ type: 'download' }]);
    expect(operationPresentation(state, { usesStreamDownloader: true, canCancel: false })).toMatchObject({
      label: 'Working…', disabled: true, selectorsDisabled: true, busy: true,
    });
  });

  it('allows retryable failures and ignores invalid transitions', () => {
    const failed = apply([{ type: 'failed', retryable: true }]);
    expect(operationPresentation(failed, { usesStreamDownloader: false, canCancel: true }).label).toBe('Retry');
    expect(transitionOperation({ phase: 'idle' }, { type: 'options-loaded', count: 2 })).toEqual({ phase: 'idle' });
  });
});
