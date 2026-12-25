interface ParsedUri {
  scheme: string;
  authority: string;
  path: string;
  query: string;
}

const URI_REGEX = /^([^:/?#]+):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(?:#.*)?$/;

function splitUri(uri: string): ParsedUri | null {
  const match = URI_REGEX.exec(uri);
  if (!match) {
    return null;
  }
  return {
    scheme: match[1] ?? '',
    authority: match[2] ?? '',
    path: match[3] || '/',
    query: match[4] ?? '',
  };
}

function normalizePath(path: string): string {
  const isAbsolute = path.startsWith('/');
  const trailingSlash = path.endsWith('/') && path.length > 1;
  const segments = path.split('/');
  const resolved: string[] = [];

  for (const segment of segments) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      resolved.pop();
    } else {
      resolved.push(segment);
    }
  }

  const joined = `${isAbsolute ? '/' : ''}${resolved.join('/')}`;
  if (trailingSlash && !joined.endsWith('/')) {
    return `${joined}/`;
  }
  return joined || (isAbsolute ? '/' : '');
}

/**
 * Resolves a possibly-relative URI against a base URL using RFC 3986 rules
 * without depending on DOM or Node `url` globals.
 */
export function resolveUrl(baseUrl: string, target: string): string {
  const trimmed = target.trim();
  if (!trimmed) {
    return baseUrl;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return trimmed;
  }

  const base = splitUri(baseUrl);
  if (!base) {
    return trimmed;
  }

  if (trimmed.startsWith('//')) {
    return `${base.scheme}:${trimmed}`;
  }

  const hashIndex = trimmed.indexOf('#');
  const withoutHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const queryIndex = withoutHash.indexOf('?');
  const pathPart = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const queryPart = queryIndex >= 0 ? withoutHash.slice(queryIndex) : '';

  if (pathPart === '') {
    return `${base.scheme}://${base.authority}${base.path}${queryPart || base.query}`;
  }

  if (pathPart.startsWith('/')) {
    return `${base.scheme}://${base.authority}${normalizePath(pathPart)}${queryPart}`;
  }

  const lastSlash = base.path.lastIndexOf('/');
  const baseDir = lastSlash >= 0 ? base.path.slice(0, lastSlash + 1) : '/';
  const mergedPath = normalizePath(`${baseDir}${pathPart}`);
  return `${base.scheme}://${base.authority}${mergedPath}${queryPart}`;
}
