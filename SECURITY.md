# Security Policy

## Supported Versions

Security updates are applied to the latest release on `main`.

| Version | Supported |
| --- | --- |
| Latest release (`main`) | Yes |
| Older snapshots | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities, credential leaks, or privilege-escalation bugs in extension messaging / CSP / `webRequest` handling.

Instead:
1. Open a private **Security Advisory** under the repository's **Security** tab (`https://github.com/dukasn/Unfoxy/security/advisories/new`).
2. Include steps to reproduce, affected version, Firefox version, and expected vs. actual behavior.

## Security Design Notes

- **Local Processing:** Media manifest sniffing, decryption/parsing, and FFmpeg.wasm remuxing execute locally inside the browser; Unfoxy makes no telemetry requests.
- **Strict Asset Integrity:** Bundled WASM runtimes and Python wheels are loaded from local extension URLs only and verified against SHA-256 digests at build time.
- **Least-Privilege Cookies:** Host cookie access is an `optional_permission` requested only when explicitly enabled by the user during extraction.
- **Never Share HAR / Cookie Logs Publicly:** HAR archives and network logs often contain private session cookies and bearer tokens—always sanitize or withhold them from public issues.
