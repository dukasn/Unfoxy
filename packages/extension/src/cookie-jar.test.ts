import { describe, expect, it } from 'vitest';
import { serializeCookieJar } from './cookie-jar.js';

describe('serializeCookieJar', () => {
  it('preserves secure, subdomain, HttpOnly, and session cookie attributes', () => {
    expect(serializeCookieJar([
      {
        domain: '.youtube.com', path: '/', name: 'SID', value: 'secret',
        httpOnly: true, secure: true, session: true,
      },
    ])).toBe('# Netscape HTTP Cookie File\n#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tSID\tsecret\n');
  });

  it('skips malformed rows and returns undefined if there are no usable cookies', () => {
    expect(serializeCookieJar([
      {
        domain: '.youtube.com', path: '/', name: 'bad\tname', value: 'value',
        httpOnly: false, secure: true, session: true,
      },
    ])).toBeUndefined();
  });
});
