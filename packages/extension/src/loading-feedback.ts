export interface LoadingFeedbackOptions {
  messages: readonly string[];
  hint?: string;
  cancelLabel?: string;
  onCancel?: () => void;
  intervalMs?: number;
  schedule?: (callback: () => void, intervalMs: number) => unknown;
  cancel?: (handle: unknown) => void;
}

export function startMessageRotation(
  messages: readonly string[],
  onChange: (message: string) => void,
  schedule: (callback: () => void, intervalMs: number) => unknown,
  cancel: (handle: unknown) => void,
  intervalMs = 1100,
): () => void {
  if (messages.length < 2) return () => {};
  let index = 0;
  const handle = schedule(() => {
    index = (index + 1) % messages.length;
    onChange(messages[index]!);
  }, intervalMs);
  return () => cancel(handle);
}

/** Mounts the popup's shared loading copy and guarantees its timer is disposed with the UI. */
export function mountLoadingFeedback(anchor: HTMLElement, options: LoadingFeedbackOptions): () => void {
  const copy = document.createElement('div');
  copy.className = 'extract-loading-copy';
  const spinner = document.createElement('span');
  spinner.className = 'extract-loading-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  const message = document.createElement('span');
  message.className = 'extract-loading-message';
  message.textContent = options.messages[0] ?? 'Working…';
  copy.append(spinner, message);
  if (options.hint) {
    const hint = document.createElement('span');
    hint.className = 'extract-loading-tip';
    hint.textContent = options.hint;
    copy.appendChild(hint);
  }
  if (options.onCancel) {
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'acorn-btn acorn-btn-ghost extract-loading-cancel';
    cancelBtn.textContent = options.cancelLabel ?? 'Cancel';
    cancelBtn.addEventListener('click', () => {
      cancelBtn.disabled = true;
      cancelBtn.textContent = 'Cancelling…';
      options.onCancel?.();
    });
    copy.appendChild(cancelBtn);
  }
  anchor.after(copy);

  const schedule = options.schedule ?? ((callback, intervalMs) => setInterval(callback, intervalMs));
  const cancel = options.cancel ?? ((handle) => clearInterval(handle as ReturnType<typeof setInterval>));
  const stopRotation = startMessageRotation(options.messages, (value) => {
    if (copy.isConnected) message.textContent = value;
  }, schedule, cancel, options.intervalMs);
  return () => {
    stopRotation();
    copy.remove();
  };
}
