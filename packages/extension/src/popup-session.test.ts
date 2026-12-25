import { describe, expect, it, vi } from 'vitest';
import { PopupSession } from './popup-session.js';

describe('PopupSession', () => {
  it('loads after opening and renders the current tab response', async () => {
    const events: string[] = [];
    const session = new PopupSession({
      open: async (tabId) => { events.push(`open:${tabId}`); },
      load: async (tabId) => { events.push(`load:${tabId}`); return []; },
      close: (tabId) => { events.push(`close:${tabId}`); },
      render: () => { events.push('render'); },
      reportError: vi.fn(),
    });
    await session.refresh(4);
    expect(events).toEqual(['open:4', 'load:4', 'render']);
  });

  it('does not render a late response after close', async () => {
    let completeLoad!: (streams: never[]) => void;
    const render = vi.fn();
    const close = vi.fn();
    const session = new PopupSession({
      open: async () => {},
      load: () => new Promise((resolve) => { completeLoad = resolve; }),
      close,
      render,
      reportError: vi.fn(),
    });
    const pending = session.refresh(8);
    await Promise.resolve();
    session.close();
    completeLoad([]);
    await pending;
    expect(render).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(8);
  });
});
