export type EmptyTabViewKind =
  | 'no-public-page'
  | 'permission-required'
  | 'inspect-page';

export interface EmptyTabViewState {
  kind: EmptyTabViewKind;
  title: string;
  description: string;
}

export function isPublicWebUrl(url: string | undefined): boolean {
  if (!url) return false;
  return /^https?:\/\//i.test(url.trim());
}

/**
 * Classifies what an empty tab (zero sniffed streams and no active extraction)
 * should display instead of showing broken dropdown controls.
 */
export function resolveEmptyTabView(input: {
  tabUrl?: string;
  hasWebsiteAccess: boolean;
}): EmptyTabViewState {
  if (!isPublicWebUrl(input.tabUrl)) {
    return {
      kind: 'no-public-page',
      title: 'No web page open',
      description: 'Open a public website to detect streams or extract video and audio.',
    };
  }

  if (!input.hasWebsiteAccess) {
    return {
      kind: 'permission-required',
      title: 'Website access needed',
      description: 'Allow Unfoxy to inspect pages and detect playable streams.',
    };
  }

  return {
    kind: 'inspect-page',
    title: 'Checking page…',
    description: '',
  };
}
