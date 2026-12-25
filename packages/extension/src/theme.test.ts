import { describe, expect, it } from 'vitest';
import { detectDarkSurface } from './theme.js';

describe('detectDarkSurface', () => {
  it('detects dark and light popup backgrounds directly', () => {
    expect(detectDarkSurface({ colors: { popup: '#42414d', popup_text: '#fbfbfe' } })).toBe(true);
    expect(detectDarkSurface({ colors: { popup: '#ffffff', popup_text: '#15141a' } })).toBe(false);
  });

  it('ignores transparent icon colors instead of treating them as black', () => {
    expect(
      detectDarkSurface({
        colors: {
          icons: 'rgba(0, 0, 0, 0)',
          toolbar: '#2b2a33',
        },
      }),
    ).toBe(true);

    expect(
      detectDarkSurface({
        colors: {
          icons: '#00000000',
          frame: [28, 27, 34, 1],
        },
      }),
    ).toBe(true);
  });

  it('falls back to toolbar, frame, and theme color_scheme properties', () => {
    expect(detectDarkSurface({ colors: { tab_background_text: 'white' } })).toBe(true);
    expect(detectDarkSurface({ colors: { tab_background_text: 'black' } })).toBe(false);
    expect(detectDarkSurface({ properties: { color_scheme: 'dark' } })).toBe(true);
    expect(detectDarkSurface({ properties: { color_scheme: 'light' } })).toBe(false);
  });
});
