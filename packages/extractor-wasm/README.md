# @unfoxy/extractor-wasm

This Firefox browser adapter implements the `@unfoxy/extractor` contract with
`@project516/yt-dlp-wasm`. The popup sends extraction requests to a background
controller through typed extension messages. The controller selects an engine
from the runtime-neutral registry, retains the format selection, and saves the
result through Firefox Downloads. yt-dlp's Python/WASM runtime runs in its own
module worker, so closing the popup does not terminate an active download.

The extension build bundles Pyodide, the yt-dlp wheel, the JSPI FFmpeg core,
Pyodide's required package wheels, and yt-dlp's pinned PyPI wheels. The build
patches the pinned upstream dependency installer to use those local wheels.
Network requests for the selected page and its media go directly from the
extension worker to the relevant site using the extension's host permissions.
Unfoxy does not configure a relay or proxy. Runtime dependencies are not
fetched from a CDN or package index. If an extraction needs the active browser
session, the popup offers a retry that requests the optional `cookies`
permission and reads cookies only for the current page URL. The Netscape jar is
passed to yt-dlp in memory and the cookie-backed worker is terminated when the
inspection is released, fails, or finishes downloading.

While inspection or downloading is active, the background request-header hook
sets the source page's origin as `Referer` for yt-dlp worker requests when the
browser supplied no referrer or only the extension's own worker URL. It leaves
site-supplied referrers intact and continues applying captured CDN headers.
The temporary source origin is cleared when the operation ends.

This backend uses WebAssembly JSPI, available in Firefox 153 and newer. The
extension still installs on Firefox 128 and newer; older versions keep the
traditional stream downloader and receive a clear message when they try the
site extractor. This backend is experimental: extraction support varies by
site and yt-dlp returns the completed file in memory. The extension stages
those bytes in Firefox's Origin Private File System when available before
handing a file-backed Blob URL to Downloads, avoiding a second full-size Blob
copy. The extractor's initial in-memory result remains, so very
long/high-resolution downloads may still exceed available memory. It reports
errors from the underlying extractor without attempting to bypass DRM or site
access controls.

Extraction failures cross the extension boundary with a stable category and a
retry hint. Authentication, challenge, DRM, missing-format, unsupported-site,
and network failures remain distinct so the popup can explain limitations
without exposing extractor internals. Site inspection is bounded to 90 seconds
and extraction downloads to 30 minutes; a timeout cancels the WASM worker and
returns a retryable network failure instead of leaving the popup waiting.

The popup's Cancel action interrupts the active extractor worker, discards its
retained format metadata, and prevents a partial result from reaching Firefox
Downloads. The engine can create a fresh worker on the next inspection, so a
cancel does not require reloading the extension. Once Firefox has accepted the
completed file, manage that download through Firefox's Downloads UI.
The Pyodide worker is also terminated after a download succeeds or fails, or
when the popup closes, which releases its runtime memory. It remains available
while the user is choosing a format so inspection and download can share the
extracted page data. Changing output clears format references but keeps a
cookie-free page-info result for up to two minutes, avoiding a second site
inspection when switching between MP4 and MP3. Cookie-backed page data is never
cached, and its runtime is terminated when the inspection is released.

Inspection is scoped to the requested output: MP3 choices need an audio track,
and MP4 choices need a video track. Quality labels show yt-dlp's source size as
an estimate because merging and transcoding can change the final size. Hover
previews use the smallest progressive MP4/WebM rendition available; adaptive
HLS/DASH formats keep the static thumbnail instead of trying to play a manifest
directly in the popup. Duplicate video entries are collapsed by resolution,
frame rate, and dynamic range, preferring an MP4 source when equivalent choices
are exposed by multiple provider clients. Quality choices are sorted highest
first; MP4 defaults to the highest listed option at or below 1080p to limit the
memory needed by the browser conversion path, while MP3 defaults to the highest
available output bitrate. MP3 choices that encode to the same output bitrate
are collapsed to one source, preferring the higher reported input bitrate.

For MP3, each quality label shows both the selected source bitrate (when the
site reports it) and the MP3 output bitrate. The encoder uses the nearest
standard MP3 bitrate at or above the source rate, capped at 320 kbps; unknown
source rates default to 192 kbps.

MP4 sources are copied into the output container without re-encoding. Other
video containers are converted to MP4 by the bundled FFmpeg build.

The packed extension is about 30 MB with both the current stream muxer and the
yt-dlp FFmpeg runtime. The runtime includes AGPL- and GPL-licensed components;
see the repository's `THIRD_PARTY_NOTICES.md` before distributing builds.

The assets under `assets/` are pinned to the package versions in
`package-lock.json`. Update them together with yt-dlp-wasm, Pyodide, and its
package pins, then review the build's dependency-install patch and licenses.

For an end-to-end local-browser check, run
`npm run smoke:firefox --workspace=@unfoxy/extension`. It requires Firefox and
FFmpeg. In the Silverblue development toolbox, use
`UNFOXY_FIREFOX_HOST=1 UNFOXY_FFMPEG_HOST=1` to launch the host tools through
`flatpak-spawn`. The smoke runner builds a temporary extension copy, downloads
a generated local fixture as MP4 and MP3 through Firefox, verifies the MP4 bytes,
plays the returned preview URL, decodes the MP3, and removes its temporary
files when it exits. It also downloads a single-file HLS fixture whose media
segments are expressed as byte ranges, verifies that Firefox requested each
range, and checks that the resulting MP4 contains both audio and video.

To inspect a live yt-dlp-supported page in Firefox, set `UNFOXY_SMOKE_URL` and
run `npm run smoke:site --workspace=@unfoxy/extension`. This reports the title,
thumbnail/hover-preview availability, and output formats without downloading.
To exercise MP4 and MP3 downloads too, also set
`UNFOXY_SMOKE_DOWNLOAD=1`. These live checks use the same Firefox and FFmpeg
host-tool flags as the local smoke test; download mode verifies that the MP4 has
audio and video streams and that the MP3 has one decodable MP3 audio stream.
Set `UNFOXY_SMOKE_COOKIES=1` to grant
the temporary test extension cookie access and pass the target page's cookies
to yt-dlp. This uses the smoke runner's temporary Firefox profile; it does not
read cookies from the developer's everyday browser profile. For diagnosing a
site response without saving its body, `UNFOXY_SMOKE_FETCH_PROBE=1` reports
HTTP status, content headers, byte count, and a small set of known page markers.
