type ColorInput = string | number[] | undefined;

function toCssColor(color: ColorInput): string | null {
  if (!color) {
    return null;
  }
  if (Array.isArray(color) && color.length >= 3) {
    const [r, g, b, a] = color;
    if (a !== undefined) {
      return `rgba(${r}, ${g}, ${b}, ${a})`;
    }
    return `rgb(${r}, ${g}, ${b})`;
  }
  return typeof color === 'string' && color.trim().length > 0 ? color.trim() : null;
}

function parseRgb(color: ColorInput): [number, number, number] | null {
  if (!color) {
    return null;
  }

  if (Array.isArray(color) && color.length >= 3) {
    const r = Number(color[0]);
    const g = Number(color[1]);
    const b = Number(color[2]);
    const a = color.length >= 4 ? Number(color[3]) : 1;
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && (!Number.isFinite(a) || a > 0.05)) {
      return [r, g, b];
    }
    return null;
  }

  if (typeof color !== 'string') {
    return null;
  }

  const trimmed = color.trim().toLowerCase();
  if (trimmed === 'transparent') {
    return null;
  }
  if (trimmed === 'white') {
    return [255, 255, 255];
  }
  if (trimmed === 'black') {
    return [0, 0, 0];
  }
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(trimmed);
  if (hexMatch) {
    const hex = hexMatch[1] ?? '';
    if (hex.length === 3) {
      return [
        Number.parseInt((hex[0] ?? '0') + (hex[0] ?? '0'), 16),
        Number.parseInt((hex[1] ?? '0') + (hex[1] ?? '0'), 16),
        Number.parseInt((hex[2] ?? '0') + (hex[2] ?? '0'), 16),
      ];
    }
    if (hex.length === 8 && Number.parseInt(hex.slice(6, 8), 16) / 255 <= 0.05) {
      return null;
    }
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ];
  }

  const rgbMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*(?:\.\d+)?)(%?))?/.exec(
      trimmed,
    );
  if (rgbMatch) {
    if (rgbMatch[4] !== undefined && rgbMatch[4] !== '') {
      const rawAlpha = Number(rgbMatch[4]);
      const alpha = rgbMatch[5] === '%' ? rawAlpha / 100 : rawAlpha;
      if (Number.isFinite(alpha) && alpha <= 0.05) {
        return null;
      }
    }
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }

  return null;
}

function isBrightColor(rgb: [number, number, number]): boolean {
  const [r, g, b] = rgb;
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  return luminance > 0.5;
}

export function detectDarkSurface(theme: browser._manifest.ThemeType | undefined): boolean {
  const colors = theme?.colors;
  if (colors) {
    const popupBg = parseRgb(colors.popup as ColorInput);
    if (popupBg) {
      return !isBrightColor(popupBg);
    }

    const popupFg = parseRgb(colors.popup_text as ColorInput);
    if (popupFg) {
      return isBrightColor(popupFg);
    }

    const toolbarBg = parseRgb((colors.toolbar as ColorInput) ?? (colors.frame as ColorInput));
    if (toolbarBg) {
      return !isBrightColor(toolbarBg);
    }

    const toolbarFg = parseRgb(
      (colors.icons as ColorInput) ??
        (colors.toolbar_text as ColorInput) ??
        (colors.tab_background_text as ColorInput) ??
        (colors.tab_text as ColorInput) ??
        (colors.bookmark_text as ColorInput),
    );
    if (toolbarFg) {
      return isBrightColor(toolbarFg);
    }
  }

  const colorScheme = theme?.properties?.color_scheme;
  if (colorScheme === 'dark') {
    return true;
  }
  if (colorScheme === 'light') {
    return false;
  }

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  return false;
}

/**
 * Applies Firefox's active theme popup/panel tokens to `:root` CSS variables so
 * the extension popup matches the native browser chrome seamlessly.
 */
export async function syncPopupThemeVariables(): Promise<void> {
  if (typeof document === 'undefined') {
    return;
  }

  const apply = (theme?: browser._manifest.ThemeType) => {
    const root = document.documentElement;
    const isDark = detectDarkSurface(theme);
    root.dataset.theme = isDark ? 'dark' : 'light';

    const colors = theme?.colors;
    const popupBg = toCssColor(colors?.popup as ColorInput);
    const popupText = toCssColor(colors?.popup_text as ColorInput);
    const popupBorder = toCssColor(colors?.popup_border as ColorInput);
    const popupHighlight = toCssColor(colors?.popup_highlight as ColorInput);
    const iconAttention = toCssColor(colors?.icons_attention as ColorInput);

    if (popupBg) {
      root.style.setProperty('--panel-bg', popupBg);
    } else {
      root.style.removeProperty('--panel-bg');
    }
    if (popupText) {
      root.style.setProperty('--panel-text', popupText);
    } else {
      root.style.removeProperty('--panel-text');
    }
    if (popupBorder) {
      root.style.setProperty('--panel-separator', popupBorder);
    } else {
      root.style.removeProperty('--panel-separator');
    }
    if (popupHighlight) {
      root.style.setProperty('--row-hover', popupHighlight);
    } else {
      root.style.removeProperty('--row-hover');
    }
    if (iconAttention) {
      root.style.setProperty('--accent', iconAttention);
    } else {
      root.style.removeProperty('--accent');
    }
  };

  try {
    apply(await browser.theme.getCurrent());
  } catch {
    apply(undefined);
  }

  browser.theme?.onUpdated?.addListener((info) => {
    apply(info.theme);
  });
}
