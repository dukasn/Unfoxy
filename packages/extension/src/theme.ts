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
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
    return null;
  }

  if (typeof color !== 'string') {
    return null;
  }

  const trimmed = color.trim().toLowerCase();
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
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ];
  }

  const rgbMatch = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)/.exec(
    trimmed,
  );
  if (rgbMatch) {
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
    const fg = parseRgb(
      (colors.icons as ColorInput) ??
        (colors.toolbar_text as ColorInput) ??
        (colors.popup_text as ColorInput) ??
        (colors.tab_text as ColorInput) ??
        (colors.bookmark_text as ColorInput),
    );
    if (fg) {
      return isBrightColor(fg);
    }

    const bg = parseRgb(
      (colors.popup as ColorInput) ??
        (colors.toolbar as ColorInput) ??
        (colors.frame as ColorInput),
    );
    if (bg) {
      return !isBrightColor(bg);
    }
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

  browser.theme.onUpdated.addListener((info) => {
    apply(info.theme);
  });
}

async function applyAdaptiveActionIcon(
  theme?: browser._manifest.ThemeType,
  windowId?: number,
): Promise<void> {
  const resolvedTheme = theme ?? (await browser.theme.getCurrent(windowId));
  const useLightStroke = detectDarkSurface(resolvedTheme);
  const iconFile = useLightStroke
    ? 'icons/sym-fox-chevron-light.svg'
    : 'icons/sym-fox-chevron-dark.svg';

  const details: Parameters<typeof browser.action.setIcon>[0] = {
    path: {
      16: iconFile,
      32: iconFile,
    },
  };

  if (windowId !== undefined) {
    details.windowId = windowId;
  }

  await browser.action.setIcon(details);
}

/**
 * Synchronizes the toolbar / Unified Extensions action icon with the active
 * Firefox theme and OS color scheme.
 */
export function initAdaptiveActionIcon(): void {
  void browser.windows
    .getAll({ windowTypes: ['normal'] })
    .then((windows) =>
      Promise.all(
        windows.map((win) =>
          win.id !== undefined ? applyAdaptiveActionIcon(undefined, win.id) : Promise.resolve(),
        ),
      ),
    )
    .catch(() => applyAdaptiveActionIcon());

  browser.windows.onCreated.addListener((win) => {
    if (win.id !== undefined) {
      void applyAdaptiveActionIcon(undefined, win.id);
    }
  });

  browser.theme.onUpdated.addListener((updateInfo) => {
    void applyAdaptiveActionIcon(updateInfo.theme, updateInfo.windowId);
  });

  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', () => {
      void applyAdaptiveActionIcon();
    });
  }
}
