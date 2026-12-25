# @unfoxy/extractor

This package defines the boundary between Unfoxy's UI/download orchestration
and site-specific extraction engines. It is deliberately runtime-neutral so a
browser-only WASM engine can be evaluated without coupling the extension to
Python, yt-dlp, or a particular provider implementation.

The bundled Pyodide/yt-dlp adapter lives in `@unfoxy/extractor-wasm`. The
popup sends requests to the background extraction controller, which resolves
an engine through this package's registry and retains the selected format.
The adapter returns opaque format references and reports progress through this
contract. Firefox Downloads handles the completed output. Ordinary detected
HLS/DASH streams continue through the existing parser and muxer path.

Firefox constraints must be evaluated per provider: page cookies and browser
session access, cross-origin fetching, JavaScript challenges, memory use, WASM
package size, and output codec support can all limit a bundled engine. Mark
support as experimental until real Firefox runs pass. Detect and report DRM,
authentication, and challenge failures explicitly; an engine must not bypass
DRM or access controls. Do not claim broad platform support based only on
yt-dlp's upstream extractor list.

## Intended flow

1. The popup requests formats for the active tab and chosen output (`mp4` or
   `mp3`) over the extension message contract.
2. The background controller resolves a compatible registered engine. The
   user selects from its returned formats in the popup.
3. yt-dlp downloads media and calls bundled FFmpeg to merge or convert it;
   MP3 output uses the MP3 encoder in that FFmpeg build.
4. The background controller passes the completed file to Firefox Downloads,
   so the job is not tied to the popup's lifetime.
5. Ordinary detected HLS/DASH streams continue through the existing parser
   and muxer path.

The browser WASM backend is experimental, requires Firefox 153 or newer for
JSPI, and currently buffers a completed output in memory before saving it.
That can fail for large videos or devices with limited memory. Browser session
cookies are used only after the user chooses the session retry, and are held in
the WASM runtime only through inspection/download. Site-specific failures
remain possible. See `@unfoxy/extractor-wasm` for the installed backend and
runtime asset layout.
