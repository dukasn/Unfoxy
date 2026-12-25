export interface WebRequestHeader {
  name: string;
  value?: string;
  binaryValue?: number[];
}

/** Map browser-generated extension origin headers back to the active page request. */
export function withExtractionRequestHeaders(
  originUrl: string | undefined,
  requestUrl: string,
  headers: readonly WebRequestHeader[],
  extensionBaseUrl: string,
  referer: string | undefined,
): WebRequestHeader[] | undefined {
  if (!referer) return undefined;

  try {
    const extensionUrl = new URL(extensionBaseUrl);
    const target = new URL(requestUrl);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return undefined;

    let extensionInitiated = false;
    if (originUrl) {
      extensionInitiated = isExtensionUrl(new URL(originUrl), extensionUrl);
    }

    const existingReferer = headers.find((header) => header.name.toLowerCase() === 'referer');
    let replaceExtensionReferer = !existingReferer;
    if (existingReferer?.value) {
      const existingUrl = new URL(existingReferer.value);
      replaceExtensionReferer = isExtensionUrl(existingUrl, extensionUrl);
      extensionInitiated ||= replaceExtensionReferer;
    } else if (existingReferer) {
      return undefined;
    }

    const existingOrigin = headers.find((header) => header.name.toLowerCase() === 'origin');
    let replaceExtensionOrigin = false;
    if (existingOrigin?.value) {
      const originUrl = new URL(existingOrigin.value);
      replaceExtensionOrigin = isExtensionUrl(originUrl, extensionUrl);
      extensionInitiated ||= replaceExtensionOrigin;
    }

    if (!extensionInitiated) return undefined;
    if (!replaceExtensionReferer && !replaceExtensionOrigin) return undefined;

    return [
      ...headers.filter((header) => {
        const name = header.name.toLowerCase();
        return !(name === 'referer' && replaceExtensionReferer)
          && !(name === 'origin' && replaceExtensionOrigin);
      }),
      ...(replaceExtensionOrigin ? [{ name: 'Origin', value: new URL(referer).origin }] : []),
      ...(replaceExtensionReferer ? [{ name: 'Referer', value: referer }] : []),
    ];
  } catch {
    return undefined;
  }
}

function isExtensionUrl(value: URL, extensionUrl: URL): boolean {
  return value.protocol === extensionUrl.protocol && value.host === extensionUrl.host;
}
