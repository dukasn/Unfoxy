# Bundled Python wheels

These wheels are included so the browser runtime installs its pinned Python
dependencies from the extension package rather than PyPI or a CDN.

- `pyodide/` files come from the Pyodide 314.0.8 package repository at
  `https://cdn.jsdelivr.net/pyodide/v314.0.8/full/` and match the package list
  pinned by yt-dlp-wasm 0.9.1.
- `pypi/` files are the exact versions pinned by yt-dlp-wasm 0.9.1's
  `src/pins.json`, downloaded as universal Python wheels from PyPI.

`SHA256SUMS` records the expected hashes. The extension build checks every
wheel before it packages the runtime. Review `THIRD_PARTY_NOTICES.md` for
licenses and update these files and hashes together with dependency upgrades.
