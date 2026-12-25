export type OperationPhase = 'idle' | 'loading-options' | 'ready' | 'running' | 'cancelling' | 'complete' | 'failed';

export type OperationEvent =
  | { type: 'inspect' }
  | { type: 'options-loaded'; count: number }
  | { type: 'download' }
  | { type: 'cancel' }
  | { type: 'cancel-rejected' }
  | { type: 'cancelled' }
  | { type: 'completed' }
  | { type: 'failed'; retryable: boolean }
  | { type: 'progress'; phase: 'queued' | 'fetching' | 'muxing' | 'saving' | 'completed' | 'failed' | 'cancelled' }
  | { type: 'reset' };

export interface OperationState {
  phase: OperationPhase;
  retryable?: boolean;
  previousPhase?: 'loading-options' | 'running';
}

export interface OperationPresentation {
  label: string;
  disabled: boolean;
  selectorsDisabled: boolean;
  cancelAction: boolean;
  busy: boolean;
}

export function transitionOperation(state: OperationState, event: OperationEvent): OperationState {
  if (event.type === 'reset') return { phase: 'idle' };
  switch (event.type) {
    case 'inspect':
      return ['idle', 'failed', 'ready', 'complete'].includes(state.phase) ? { phase: 'loading-options' } : state;
    case 'options-loaded':
      return state.phase === 'loading-options'
        ? event.count > 0 ? { phase: 'ready' } : { phase: 'failed', retryable: false }
        : state;
    case 'download':
      return ['idle', 'ready', 'failed', 'complete'].includes(state.phase) ? { phase: 'running' } : state;
    case 'cancel':
      return state.phase === 'loading-options' || state.phase === 'running'
        ? { phase: 'cancelling', previousPhase: state.phase }
        : state;
    case 'cancel-rejected':
      return state.phase === 'cancelling' ? { phase: state.previousPhase ?? 'running' } : state;
    case 'cancelled':
      return state.phase === 'cancelling' || state.phase === 'loading-options' || state.phase === 'running'
        ? { phase: 'idle' }
        : state;
    case 'completed':
      return state.phase === 'running' || state.phase === 'cancelling' ? { phase: 'complete' } : state;
    case 'failed':
      return { phase: 'failed', retryable: event.retryable };
    case 'progress':
      if (event.phase === 'completed') return { phase: 'complete' };
      if (event.phase === 'failed') return { phase: 'failed', retryable: true };
      if (event.phase === 'cancelled') return { phase: 'idle' };
      return state.phase === 'idle' || state.phase === 'ready' ? { phase: 'running' } : state;
  }
}

export function operationPresentation(
  state: OperationState,
  options: { usesStreamDownloader: boolean; canCancel: boolean },
): OperationPresentation {
  if (state.phase === 'loading-options') {
    return { label: 'Cancel', disabled: false, selectorsDisabled: true, cancelAction: true, busy: true };
  }
  if (state.phase === 'running') {
    return {
      label: options.canCancel ? 'Cancel' : 'Working…',
      disabled: !options.canCancel,
      selectorsDisabled: true,
      cancelAction: options.canCancel,
      busy: true,
    };
  }
  if (state.phase === 'cancelling') {
    return { label: 'Cancelling…', disabled: true, selectorsDisabled: true, cancelAction: true, busy: true };
  }
  if (state.phase === 'failed') {
    return { label: state.retryable ? 'Retry' : 'Unavailable', disabled: !state.retryable, selectorsDisabled: false, cancelAction: false, busy: false };
  }
  if (state.phase === 'complete') {
    return { label: 'Sent', disabled: true, selectorsDisabled: false, cancelAction: false, busy: false };
  }
  return {
    label: state.phase === 'ready' || options.usesStreamDownloader ? 'Download' : 'Load qualities',
    disabled: false,
    selectorsDisabled: false,
    cancelAction: false,
    busy: false,
  };
}
