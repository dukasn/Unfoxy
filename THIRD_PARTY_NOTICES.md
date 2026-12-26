# Third-party runtime notices

The experimental bundled site extractor includes these runtime components:

- `@project516/yt-dlp-wasm` 0.9.1: AGPL-3.0-or-later and Unlicense. The
  package contains the yt-dlp Python wheel; upstream yt-dlp code retains its
  Unlicense notice.
- `@project516/ffmpeg-wasm-core-jspi` 0.20.0: AGPL-3.0-or-later.
- Pyodide 314.0.8: MPL-2.0.
- Bundled Pyodide packages: micropip (MPL-2.0), certifi (MPL-2.0), Brotli
  (MIT), and PyCryptodome (BSD and public domain).
- Bundled Python wheels: Mutagen (GPL-2.0-or-later), websockets
  (BSD-3-Clause), and yt-dlp-ejs (Unlicense, MIT, and ISC).
- Extension UI icons: Mozilla Acorn Icons (`FirefoxUX/acorn-icons`, MPL-2.0).

The extension package copies the relevant license files alongside its bundled
runtime assets; wheel files retain their own metadata and license files.
Unfoxy's own source code is licensed under the MIT License (see `LICENSE`).
Because this experimental extractor backend bundles AGPL- and GPL-licensed
components, review those third-party license obligations when distributing
packages that include it.
