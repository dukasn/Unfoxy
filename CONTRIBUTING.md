# Contributing to Unfoxy

Thank you for helping improve Unfoxy!

## Development Setup

1. Install [mise](https://mise.jdx.dev/) and bootstrap the pinned toolchain (`node`, `npm`, `evin`, `esh`):
   ```bash
   mise install
   npm ci
   ```
2. Install Git hooks managed by Everyinit (if not already active):
   ```bash
   mise exec -- evin sync
   ```

## Workspace & Architecture Guidelines

- **Runtime boundaries:**
  - Keep `@unfoxy/shared` (`packages/shared`) and `@unfoxy/parser` (`packages/parser`) strictly runtime-free (`ES2023` only — no DOM, Node built-ins, or `browser.*` APIs).
  - Keep Firefox WebExtension APIs inside `@unfoxy/extension` (`packages/extension`).
- **Root-pinned shared devDependencies:** Keep `typescript` and `vitest` declared only in the root [`package.json`](package.json).
- **Bundled extractor assets:** Do not modify wheel or runtime files under [`packages/extractor-wasm/assets`](packages/extractor-wasm/assets) without updating [`SHA256SUMS`](packages/extractor-wasm/assets/SHA256SUMS) and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- **No debug dumps in commits:** Browser capture and trace files (`*.har`, `*.pcap`, `*.pcapng`, `*.netlog`, `*.netlog.json`, `*.cpuprofile`, `*.heapprofile`, `*.heapsnapshot`, `*.keylog`) are blocked by repository policy (`.evin/policy.json`) to prevent accidental leaks of cookies or session tokens.

## Commit & Pull Request Conventions

Commits and PR titles follow Conventional Commits validated by `.evin/policy.json`:

```text
<type>(<scope>): <lowercase summary <= 72 chars>
```

Allowed commit types include `feat`, `fix`, `perf`, `refactor`, `docs`, `build`, `chore`, `ci`, `test`, `style`, and `revert`.

- **Branches:** `<type>/<description>` in lowercase with hyphens (for example `feat/dash-sidx-support` or `fix/hls-key-uri`).
- **PR Titles:** `<type>(<scope>): <description>` (avoid `WIP:` or `draft:` prefixes).

## Pre-PR Verification Checklist

Before opening a pull request, run:

```bash
mise exec -- evin run check
mise exec -- evin run test
mise exec -- evin run package
```

If your change affects live browser sniffing, UI interactions, or WASM workers, also test locally in Firefox:

```bash
mise exec -- npm --workspace=@unfoxy/extension run smoke:firefox
```
