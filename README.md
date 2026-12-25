<p align="center">
  <img src="assets/logo-acorn-minimal.svg" alt="Unfoxy logo" width="72" height="72" />
</p>

<h1 align="center">Unfoxy</h1>

<p align="center">
  Firefox-first Manifest V3 media stream downloader &amp; remuxer built with TypeScript, WebAssembly, and Mozilla Acorn styling.
</p>

<p align="center">
  <a href="https://github.com/dukasn/Unfoxy/actions/workflows/ci.yml"><img src="https://github.com/dukasn/Unfoxy/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Firefox-%3E%3D%20142.0-FF7139?logo=firefox&logoColor=white" alt="Firefox >= 142.0" />
</p>

---

## Overview

Unfoxy detects and consolidates video/audio streams directly inside Firefox without sending browsing data to external servers:

- **Direct & Segmented Streams:** Captures direct media responses (`mp4`, `webm`, etc.), HLS playlists (`.m3u8`), and DASH manifests (`.mpd`) using `browser.webRequest` and `filterResponseData`.
- **Blob / MSE Manifest Hooking:** Intercepts dynamically generated manifests created via `Blob` / MediaSource Extensions in page context and correlates child qualities with parent streams.
- **In-Browser Remuxing:** Losslessly merges separate video and audio tracks client-side using `@ffmpeg/ffmpeg` (`ffmpeg.wasm`) with no remote server processing.
- **Experimental Fallback Extraction:** Bundles a local Pyodide + `yt-dlp-wasm` worker for sites that obscure stream formats or require extractor inspection (with optional cookie access when explicitly granted by the user).
- **Firefox-Native UI:** Uses Acorn light/dark tokens, theme-aware toolbar icons (`theme_icons` + `browser.theme`), consolidated quality pickers, and live hover previews.

> [!NOTE]
> Unfoxy currently targets **Desktop Firefox `>= 142.0`**. Firefox for Android is not supported yet.

---

## Installation

### From GitHub Releases
1. Download the signed `.xpi` archive from the [Releases](https://github.com/dukasn/Unfoxy/releases) page.
2. Open it in Firefox (or drag it into `about:addons`) and confirm the permission prompt.

### Temporary Developer Load
1. Build the extension locally (see [Development](#development)).
2. Open `about:debugging#/runtime/this-firefox` in Firefox.
3. Click **Load Temporary Add-on...** and select `packages/extension/dist/manifest.json` (or `packages/extension/web-ext-artifacts/unfoxy-*.zip`).

---

## Workspace Architecture

Unfoxy is structured as an **npm workspaces + TypeScript project-references** monorepo separating pure runtime-free logic from WebAssembly workers and Firefox extension APIs:

| Package | Path | Responsibility |
| --- | --- | --- |
| `@unfoxy/shared` | [`packages/shared`](packages/shared) | Runtime-free (`ES2023`) types, `ExtensionMessage` contracts, and MIME/extension constants |
| `@unfoxy/parser` | [`packages/parser`](packages/parser) | Pure TypeScript HLS (`.m3u8`) and DASH (`.mpd`) parsers, URL resolution, and variant consolidation |
| `@unfoxy/extractor` | [`packages/extractor`](packages/extractor) | Provider-agnostic extractor interfaces, error taxonomy, and registry |
| `@unfoxy/extractor-wasm` | [`packages/extractor-wasm`](packages/extractor-wasm) | Pyodide + `yt-dlp-wasm` worker adapter and bundled checksum-verified wheels |
| `@unfoxy/muxer` | [`packages/muxer`](packages/muxer) | Media muxing abstraction (`MediaMuxer`) with `ffmpeg-wasm` and `passthrough` backends |
| `@unfoxy/extension` | [`packages/extension`](packages/extension) | Firefox MV3 manifest, `webRequest` sniffer, blob hook, Acorn popup UI, and `esbuild` bundler |

---

## Development

Tooling (`node`, `npm`, `evin`, and `esh`) is pinned in [`mise.toml`](mise.toml) and orchestrated via [Everyinit](https://everyinit.dev) (`.evin/`).

### Prerequisites
- [mise](https://mise.jdx.dev/) (installs Node `22.23.3`, npm `10.9.9`, `evin`, and `esh`)
- Firefox Desktop (`>= 142.0`) for live reload / smoke tests

### Setup & Common Tasks

```bash
mise install
npm ci
```

| Command | Description |
| --- | --- |
| `mise exec -- evin run check` | Incrementally type-check (`tsc -b`), build dev extension bundle, and run `web-ext lint` |
| `mise exec -- evin run test` | Run Vitest unit suites across all workspace packages |
| `mise exec -- evin run build` | Type-check all workspaces and bundle `packages/extension/dist/` |
| `mise exec -- evin run package` | Run full checks, tests, production build (`--prod`), and verify `.zip`/`.xpi` archives |
| `mise exec -- evin run dev` | Watch-rebuild `dist/` and launch Firefox with `web-ext run` live reload |
| `mise exec -- npm --workspace=@unfoxy/extension run smoke:firefox` | Run the end-to-end Firefox extension smoke test against local media fixtures |

---

## Permissions & Privacy

Unfoxy operates **100% locally in your browser** and collects zero telemetry (`data_collection_permissions.required: ["none"]`):

- `<all_urls>`, `webRequest`, `webRequestBlocking`, `webRequestFilterResponse`: Required to inspect active tab media headers and capture `.m3u8`/`.mpd` manifest responses locally without re-requesting single-use URLs.
- `scripting`: Injects the lightweight `Blob`/MSE manifest hook on HTTP(S) pages and resolves page metadata/thumbnails when opening the popup.
- `downloads`: Saves the selected or remuxed media file to your Firefox Downloads folder.
- `tabs`, `storage`, `theme`: Tracks per-tab detected streams, caches extraction UI state, and adapts colors/icons to your Firefox theme.
- `cookies` *(optional)*: Requested only when you opt in to authenticated extraction for a protected page.

---

## Build Verification & AMO Reviewer Notes

- **Offline Bundled WASM & Wheels:** All runtime binaries (`@ffmpeg/core`, `@project516/ffmpeg-wasm-core-jspi`, Pyodide `314.0.8`, and bundled PyPI wheels in [`packages/extractor-wasm/assets`](packages/extractor-wasm/assets)) ship inside the extension archive and are verified against [`SHA256SUMS`](packages/extractor-wasm/assets/SHA256SUMS) during [`packages/extension/scripts/build.mjs`](packages/extension/scripts/build.mjs). External CDN fallback URLs are patched out during build so runtime assets load exclusively from the extension package.
- **Content Security Policy:** `content_security_policy.extension_pages` sets `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'self';` solely to allow local WebAssembly compilation (`ffmpeg.wasm` and Pyodide) and worker execution without enabling `unsafe-eval` or remote scripts.
- **Reproducing Production Archives:**
  ```bash
  mise install
  npm ci
  mise exec -- evin run package
  ```
  Outputs are written to `packages/extension/web-ext-artifacts/`.

---

## License & Third-Party Notices

Unfoxy's original source code is licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 Eduardo M. Santos`).

Bundled runtime dependencies (including `@project516/yt-dlp-wasm`, `@project516/ffmpeg-wasm-core-jspi`, Pyodide, and bundled Python wheels) carry their own open-source licenses—including **AGPL-3.0-or-later**, **GPL-2.0-or-later**, and **MPL-2.0**. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and [`THIRD_PARTY_LICENSES/`](THIRD_PARTY_LICENSES) for full attribution and obligations when redistributing packaged builds.
