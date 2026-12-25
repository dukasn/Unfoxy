export interface CookieRecord {
  domain: string;
  path: string;
  name: string;
  value: string;
  httpOnly: boolean;
  secure: boolean;
  session: boolean;
  expirationDate?: number;
}

/** Convert browser cookies to yt-dlp's in-memory Netscape cookie format. */
export function serializeCookieJar(cookies: readonly CookieRecord[]): string | undefined {
  const lines = cookies.flatMap((cookie) => {
    const fields = [cookie.domain, cookie.path, cookie.name, cookie.value];
    if (fields.some((field) => /[\t\r\n]/.test(field))) return [];
    const domain = cookie.httpOnly ? `#HttpOnly_${cookie.domain}` : cookie.domain;
    const includeSubdomains = cookie.domain.startsWith('.') ? 'TRUE' : 'FALSE';
    const secure = cookie.secure ? 'TRUE' : 'FALSE';
    const expiration = cookie.session ? '0' : String(Math.floor(cookie.expirationDate ?? 0));
    return [`${domain}\t${includeSubdomains}\t${cookie.path}\t${secure}\t${expiration}\t${cookie.name}\t${cookie.value}`];
  });
  return lines.length ? `# Netscape HTTP Cookie File\n${lines.join('\n')}\n` : undefined;
}
