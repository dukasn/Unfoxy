# Changelog
All notable changes to this project will be documented in this file.

## [v0.2.0]

### Bug Fixes

- **extension:** link GitHub repo instead of gecko ID in About UI
- **extension:** use official Mozilla Acorn 16px SVG icons
- **extension:** rely on native theme_icons for dark toolbar icon

### Features

- **extension:** add Nova settings page and preferences

## [v0.1.1]

### Bug Fixes

- **release:** reset unpublished 0.1.1 version state to 0.1.0
- **release:** match workspace version during bump
- **release:** pass AMO secrets through evin env and fix esh sign args
- **extension:** remove bundle import and version lint warnings
- **release:** sign release xpi via amo unlisted channel

### Documentation

- **repo:** add README, contributing, security, and GitHub templates

## [v0.1.0]

### Bug Fixes

- **ci:** pin mise tool assets and upgrade mise-action to v5

### Features

- **extension:** implement background sniffer, blob hook, and Firefox UI
- **extractor:** add extractor boundary and yt-dlp WASM engine
- **muxer:** add FFmpeg WASM, passthrough muxers, and container probe
- **parser:** add HLS/DASH parsers, classifier, and manifest sniffer
- **shared:** define runtime-free stream contracts and constants

### Miscellaneous

- **release:** add Evin release PR and GitHub Release workflows
- **repo:** initialize monorepo tooling, license, and evin policies
