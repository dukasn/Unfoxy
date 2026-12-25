import {
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(pkgDir, '../..');
const assetsDir = resolve(repoRoot, 'assets');
const distDir = resolve(pkgDir, 'dist');
const distIconsDir = resolve(distDir, 'icons');
const distFfmpegDir = resolve(distDir, 'ffmpeg');
const distExtractorRuntimeDir = resolve(distDir, 'runtime');
const extractorAssetsDir = resolve(repoRoot, 'packages/extractor-wasm/assets');
const publicDir = resolve(pkgDir, 'public');
const isWatch = process.argv.includes('--watch');
const isProd = process.argv.includes('--prod');

if (isWatch && isProd) {
  throw new Error('Cannot combine --watch and --prod build modes.');
}

const muxerRequire = createRequire(resolve(repoRoot, 'packages/muxer/package.json'));
const ffmpegWorkerPath = muxerRequire.resolve('@ffmpeg/ffmpeg/worker');
const ffmpegCoreEsmDir = resolve(dirname(muxerRequire.resolve('@ffmpeg/core')), '../esm');
const extractorRequire = createRequire(resolve(repoRoot, 'packages/extractor-wasm/package.json'));
const ytDlpPackageDir = resolve(dirname(extractorRequire.resolve('@project516/yt-dlp-wasm')), '..');
const pyodidePackageDir = dirname(extractorRequire.resolve('pyodide'));
const ytDlpFfmpegDir = resolve(
  dirname(extractorRequire.resolve('@project516/ffmpeg-wasm-core-jspi')),
  '../..',
);
const bundledPyPiWheels = [
  'mutagen-1.48.1-py3-none-any.whl',
  'websockets-17.4-py3-none-any.whl',
  'yt_dlp_ejs-0.9.0-py3-none-any.whl',
];

const checksumLines = readFileSync(resolve(extractorAssetsDir, 'SHA256SUMS'), 'utf8')
  .split(/\r?\n/)
  .filter(Boolean);
for (const line of checksumLines) {
  const [expected, relativePath] = line.trim().split(/\s+/, 2);
  if (!expected || !relativePath) throw new Error(`Invalid bundled asset checksum line: ${line}`);
  const assetPath = resolve(extractorAssetsDir, relativePath);
  if (!existsSync(assetPath)) throw new Error(`Missing bundled extractor asset: ${relativePath}`);
  const actual = createHash('sha256').update(readFileSync(assetPath)).digest('hex');
  if (actual !== expected) throw new Error(`Bundled extractor asset hash mismatch: ${relativePath}`);
}

for (const wheel of bundledPyPiWheels) {
  if (!checksumLines.some((line) => line.endsWith(`  pypi/${wheel}`))) {
    throw new Error(`Missing checksum entry for bundled yt-dlp dependency wheel: ${wheel}`);
  }
}

function copyStaticAssets() {
  mkdirSync(distDir, { recursive: true });
  cpSync(publicDir, distDir, { recursive: true });

  mkdirSync(distIconsDir, { recursive: true });
  cpSync(
    resolve(assetsDir, 'logo-acorn-minimal.svg'),
    resolve(distIconsDir, 'logo-acorn-minimal.svg'),
  );

  const symbolicSvg = readFileSync(resolve(assetsDir, 'sym-fox-chevron.svg'), 'utf8');
  const adaptiveSvg = symbolicSvg.replace(
    '>',
    '>\n  <style>svg { color: #15141A; } @media (prefers-color-scheme: dark) { svg { color: #FBFBFE; } }</style>',
  );

  writeFileSync(resolve(distIconsDir, 'sym-fox-chevron.svg'), adaptiveSvg, 'utf8');
  writeFileSync(
    resolve(distIconsDir, 'sym-fox-chevron-light.svg'),
    symbolicSvg.replaceAll('stroke="currentColor"', 'stroke="#FBFBFE"'),
    'utf8',
  );
  writeFileSync(
    resolve(distIconsDir, 'sym-fox-chevron-dark.svg'),
    symbolicSvg.replaceAll('stroke="currentColor"', 'stroke="#15141A"'),
    'utf8',
  );

  mkdirSync(distFfmpegDir, { recursive: true });
  cpSync(
    resolve(ffmpegCoreEsmDir, 'ffmpeg-core.js'),
    resolve(distFfmpegDir, 'ffmpeg-core.js'),
  );
  cpSync(
    resolve(ffmpegCoreEsmDir, 'ffmpeg-core.wasm'),
    resolve(distFfmpegDir, 'ffmpeg-core.wasm'),
  );

  const runtimePyodideDir = resolve(distExtractorRuntimeDir, 'pyodide');
  const runtimeFfmpegDir = resolve(distExtractorRuntimeDir, 'ffmpeg');
  mkdirSync(runtimePyodideDir, { recursive: true });
  mkdirSync(runtimeFfmpegDir, { recursive: true });

  for (const asset of [
    'pyodide.mjs',
    'pyodide.asm.mjs',
    'pyodide.asm.wasm',
    'pyodide-lock.json',
    'python_stdlib.zip',
  ]) {
    copyFileSync(resolve(pyodidePackageDir, asset), resolve(runtimePyodideDir, asset));
  }
  cpSync(resolve(extractorAssetsDir, 'pyodide'), runtimePyodideDir, { recursive: true });
  copyFileSync(
    resolve(extractorAssetsDir, 'SHA256SUMS'),
    resolve(distExtractorRuntimeDir, 'SHA256SUMS'),
  );
  cpSync(resolve(extractorAssetsDir, 'pypi'), resolve(distExtractorRuntimeDir, 'pypi'), {
    recursive: true,
  });
  copyFileSync(
    resolve(ytDlpFfmpegDir, 'dist/esm/ffmpeg-core.js'),
    resolve(runtimeFfmpegDir, 'ffmpeg-core.js'),
  );
  copyFileSync(
    resolve(ytDlpFfmpegDir, 'dist/esm/ffmpeg-core.wasm'),
    resolve(runtimeFfmpegDir, 'ffmpeg-core.wasm'),
  );
  const wheelManifest = JSON.parse(
    readFileSync(resolve(ytDlpPackageDir, 'dist/wheel.json'), 'utf8'),
  );
  copyFileSync(
    resolve(ytDlpPackageDir, 'dist', wheelManifest.wheel),
    resolve(distExtractorRuntimeDir, wheelManifest.wheel),
  );
  copyFileSync(
    resolve(ytDlpPackageDir, 'dist/wheel.json'),
    resolve(distExtractorRuntimeDir, 'wheel.json'),
  );
  cpSync(resolve(ytDlpPackageDir, 'src'), distDir, { recursive: true });
  const workerPath = resolve(distDir, 'worker.mjs');
  const workerSource = readFileSync(workerPath, 'utf8');
  const pyodideCdnFallback = 'const PYODIDE_INDEX_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;';
  const pyodideDynamicImport = '  const indexURL = pyodideIndexURL.endsWith(\'/\') ? pyodideIndexURL : `${pyodideIndexURL}/`;\n  const { loadPyodide } = await import(`${indexURL}pyodide.mjs`);';
  const wheelLoad = '  const wheel = wheelURL ?? await defaultWheelURL();';
  const bundledWheelLoad = [
    '  let wheel = wheelURL ?? await defaultWheelURL();',
    "  if (!/^(?:https?:|emfs:)/.test(wheel)) {",
    '    const response = await fetch(wheel);',
    "    if (!response.ok) throw new Error(`Could not load bundled yt-dlp wheel (${response.status}).`);",
    '    const wheelName = new URL(wheel).pathname.split(\'/\').pop();',
    "    if (!wheelName || !wheelName.endsWith('.whl')) throw new Error('The bundled yt-dlp wheel URL is invalid.');",
    '    const wheelPath = `/tmp/${wheelName}`;',
    '    py.FS.writeFile(wheelPath, new Uint8Array(await response.arrayBuffer()));',
    '    wheel = `emfs:${wheelPath}`;',
    '  }',
  ].join('\n');
  if (!workerSource.includes(pyodideCdnFallback) || !workerSource.includes(pyodideDynamicImport)) {
    throw new Error('Unexpected yt-dlp-wasm Pyodide loader; review the pinned upstream change.');
  }
  if (!workerSource.includes(wheelLoad)) {
    throw new Error('Unexpected yt-dlp-wasm wheel initialization; review the pinned upstream change.');
  }
  const patchedWorkerSource = workerSource
    .replace(pyodideCdnFallback, "const PYODIDE_INDEX_URL = new URL('./runtime/pyodide/', import.meta.url).href;")
    .replace(
      pyodideDynamicImport,
      [
        "  const indexURL = pyodideIndexURL.endsWith('/') ? pyodideIndexURL : `${pyodideIndexURL}/`;",
        '  if (indexURL !== PYODIDE_INDEX_URL) {',
        '    throw new Error(`Unexpected external Pyodide runtime URL: ${indexURL}`);',
        '  }',
        "  const { loadPyodide } = await import('./runtime/pyodide/pyodide.mjs');",
      ].join('\n'),
    )
    .replace(wheelLoad, bundledWheelLoad);
  writeFileSync(workerPath, patchedWorkerSource, 'utf8');
  const browserHostPath = resolve(distDir, 'host-browser.mjs');
  const browserHostSource = readFileSync(browserHostPath, 'utf8');
  const ffmpegCdnFallback = 'const CORE_URL = `https://cdn.jsdelivr.net/npm/@project516/ffmpeg-wasm-core-jspi@${FFMPEG_CORE_VERSION}/dist/esm`;';
  const ffmpegDynamicImport = [
    '      const [{ default: createFFmpegCore }, module] = await Promise.all([',
    '        import(`${coreUrl}/ffmpeg-core.js`),',
    '        WebAssembly.compileStreaming(fetch(`${coreUrl}/ffmpeg-core.wasm`)),',
    '      ]);',
  ].join('\n');
  const hostReturn = '  return { run_js: runJs, run_ffmpeg: createFfmpegRunner({ FS, createCore }) };';
  const browserFetchBridge = [
    '  const fetchRequest = async (url, init, timeoutMs) => {',
    '    const controller = new AbortController();',
    "    const timer = setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), timeoutMs);",
    '    try {',
    '      let request;',
    '      try { request = new Request(url, { ...init, signal: controller.signal }); }',
    '      catch (error) { error.invalidRequest = true; throw error; }',
    '      const response = await globalThis.fetch(request);',
    "      const headers = Array.from(response.headers).filter(([name]) => !['content-encoding', 'content-length'].includes(name.toLowerCase()));",
    '      return { status: response.status, reason: response.statusText, url: response.url, headers, reader: response.body?.getReader(), controller };',
    '    } finally { clearTimeout(timer); }',
    '  };',
    '  const readFetch = async (reader, controller, timeoutMs) => {',
    "    const timer = setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), timeoutMs);",
    '    try { const { done, value } = await reader.read(); return done ? undefined : value; }',
    '    finally { clearTimeout(timer); }',
    '  };',
    '  const cancelFetch = (reader) => { reader.cancel().catch(() => {}); };',
    '  return { run_js: runJs, run_ffmpeg: createFfmpegRunner({ FS, createCore }), fetch_request: fetchRequest, read_fetch: readFetch, cancel_fetch: cancelFetch, user_agent: navigator.userAgent };',
  ].join('\n');
  if (!browserHostSource.includes(ffmpegCdnFallback) || !browserHostSource.includes(ffmpegDynamicImport)) {
    throw new Error('Unexpected yt-dlp-wasm FFmpeg loader; review the pinned upstream change.');
  }
  if (!browserHostSource.includes(hostReturn)) {
    throw new Error('Unexpected yt-dlp-wasm browser host adapter; review the pinned upstream change.');
  }
  const patchedBrowserHostSource = browserHostSource
    .replace(ffmpegCdnFallback, "const CORE_URL = new URL('./runtime/ffmpeg', import.meta.url).href;")
    .replace(
      ffmpegDynamicImport,
      [
        '      if (coreUrl !== CORE_URL) {',
        '        throw new Error(`Unexpected external FFmpeg runtime URL: ${coreUrl}`);',
        '      }',
        '      const [{ default: createFFmpegCore }, module] = await Promise.all([',
        "        import('./runtime/ffmpeg/ffmpeg-core.js'),",
        "        WebAssembly.compileStreaming(fetch(new URL('./runtime/ffmpeg/ffmpeg-core.wasm', import.meta.url))),",
        '      ]);',
      ].join('\n'),
    )
    .replace(hostReturn, browserFetchBridge);
  writeFileSync(browserHostPath, patchedBrowserHostSource, 'utf8');

  const pythonApiPath = resolve(distDir, 'python-api.mjs');
  const pythonApiSource = readFileSync(pythonApiPath, 'utf8');
  const ytDlpImport = 'import yt_dlp\n';
  const browserFetchShim = [
    'import pyodide.code as _pyodide_code',
    'import yt_dlp_host as _yt_dlp_host',
    '_original_run_js = _pyodide_code.run_js',
    'class _BrowserFetchBridge:',
    '    isNode = False',
    '    fetch = staticmethod(_yt_dlp_host.fetch_request)',
    '    read = staticmethod(_yt_dlp_host.read_fetch)',
    '    cancel = staticmethod(_yt_dlp_host.cancel_fetch)',
    'def _extension_run_js(source, *args, **kwargs):',
    "    if 'async fetch(url, init, timeout)' in source:",
    '        return _BrowserFetchBridge()',
    '    return _original_run_js(source, *args, **kwargs)',
    '_pyodide_code.run_js = _extension_run_js',
    ytDlpImport,
    'from yt_dlp.utils.networking import std_headers as _yt_dlp_std_headers',
    "_yt_dlp_std_headers['User-Agent'] = _yt_dlp_host.user_agent",
    'from yt_dlp.globals import supported_js_runtimes as _supported_js_runtimes',
    'from yt_dlp.utils._jsruntime import JsRuntimeInfo as _JsRuntimeInfo',
    'class _BrowserJsRuntime:',
    '    def __init__(self, path=None):',
    '        self.info = _JsRuntimeInfo(name="host", path="browser", version="1.0.0", version_tuple=(1, 0, 0))',
    "_supported_js_runtimes.value['host'] = _BrowserJsRuntime",
    '_original_ytdl_init = yt_dlp.YoutubeDL.__init__',
    'def _extension_ytdl_init(self, params=None, *args, **kwargs):',
    "    params = dict(params or {})",
    "    params.setdefault('js_runtimes', {'host': {}})",
    '    return _original_ytdl_init(self, params, *args, **kwargs)',
    'yt_dlp.YoutubeDL.__init__ = _extension_ytdl_init',
    '',
  ].join('\n');
  if (!pythonApiSource.includes(ytDlpImport)) {
    throw new Error('Unexpected yt-dlp-wasm Python API entry point; review the pinned upstream change.');
  }
  writeFileSync(pythonApiPath, pythonApiSource.replace(ytDlpImport, browserFetchShim), 'utf8');

  const dependenciesPath = resolve(distDir, 'dependencies.mjs');
  const dependenciesSource = readFileSync(dependenciesPath, 'utf8');
  const pinsImport = "import pins from './pins.json' with { type: 'json' };";
  if (!dependenciesSource.includes(pinsImport)) {
    throw new Error('Unexpected yt-dlp-wasm pins import; review the pinned upstream change.');
  }
  const pins = JSON.parse(readFileSync(resolve(distDir, 'pins.json'), 'utf8'));
  const inlinePins = `const pins = ${JSON.stringify(pins)};`;
  const dependenciesWithInlinePins = dependenciesSource.replace(pinsImport, inlinePins);
  const pypiInstallCall = 'return await micropip.install([...pins.pypi, ...pypi]);';
  if (!dependenciesWithInlinePins.includes(pypiInstallCall)) {
    throw new Error('Unexpected yt-dlp-wasm dependency installer; review the pinned upstream change.');
  }
  const localPypiInstall = [
    "const wheelDirectory = '/tmp/unfoxy-pypi';",
    'py.FS.mkdirTree(wheelDirectory);',
    'const bundledWheels = await Promise.all([',
    ...bundledPyPiWheels.map((wheel) => `  '${wheel}',`),
    '].map(async (name) => {',
    '  const response = await fetch(new URL(`./runtime/pypi/${name}`, import.meta.url));',
    "  if (!response.ok) throw new Error(`Could not load bundled Python wheel ${name} (${response.status}).`);",
    '  const path = `${wheelDirectory}/${name}`;',
    '  py.FS.writeFile(path, new Uint8Array(await response.arrayBuffer()));',
    '  return `emfs:${path}`;',
    '}));',
    'return await micropip.install([...bundledWheels, ...pypi]);',
  ].join('\n');
  writeFileSync(
    dependenciesPath,
    dependenciesWithInlinePins.replace(pypiInstallCall, localPypiInstall),
    'utf8',
  );
  copyFileSync(
    resolve(ytDlpPackageDir, 'LICENSE'),
    resolve(distExtractorRuntimeDir, 'yt-dlp-wasm-LICENSE'),
  );
  copyFileSync(
    resolve(ytDlpPackageDir, 'LICENSE.upstream'),
    resolve(distExtractorRuntimeDir, 'yt-dlp-LICENSE'),
  );
  copyFileSync(
    resolve(ytDlpFfmpegDir, 'LICENSE'),
    resolve(distExtractorRuntimeDir, 'ffmpeg-wasm-LICENSE'),
  );
  copyFileSync(
    resolve(repoRoot, 'THIRD_PARTY_LICENSES/PYODIDE-MPL-2.0.txt'),
    resolve(distExtractorRuntimeDir, 'pyodide-MPL-2.0-LICENSE.txt'),
  );
  copyFileSync(
    resolve(repoRoot, 'THIRD_PARTY_NOTICES.md'),
    resolve(distExtractorRuntimeDir, 'THIRD_PARTY_NOTICES.md'),
  );
  copyFileSync(resolve(repoRoot, 'LICENSE'), resolve(distDir, 'LICENSE'));
  copyFileSync(resolve(repoRoot, 'THIRD_PARTY_NOTICES.md'), resolve(distDir, 'THIRD_PARTY_NOTICES.md'));
  copyFileSync(
    resolve(repoRoot, 'THIRD_PARTY_LICENSES/PYODIDE-MPL-2.0.txt'),
    resolve(distDir, 'PYODIDE-MPL-2.0-LICENSE.txt'),
  );
}

if (!isWatch) {
  rmSync(distDir, { recursive: true, force: true });
}
copyStaticAssets();

/** @type {import('esbuild').BuildOptions} */
const buildOptions = {
  entryPoints: {
    background: resolve(pkgDir, 'src/background.ts'),
    popup: resolve(pkgDir, 'src/popup.ts'),
    settings: resolve(pkgDir, 'src/settings.ts'),
    'ffmpeg/worker': ffmpegWorkerPath,
  },
  outdir: distDir,
  bundle: true,
  external: ['./ffmpeg-core.js'],
  format: 'esm',
  target: 'firefox142',
  minify: isProd,
  sourcemap: !isProd,
  logLevel: 'info',
  plugins: [
    {
      name: 'ffmpeg-local-core-loader',
      setup(build) {
        build.onLoad(
          { filter: /[\\/]@ffmpeg[\\/]ffmpeg[\\/]dist[\\/]esm[\\/]const\.js$/ },
          async ({ path }) => {
            const source = readFileSync(path, 'utf8');
            const cdnCoreUrl =
              'export const CORE_URL = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/umd/ffmpeg-core.js`;';
            if (!source.includes(cdnCoreUrl)) {
              throw new Error('Unexpected @ffmpeg/ffmpeg const.js CORE_URL; review the pinned upstream change.');
            }
            return {
              contents: source.replace(
                cdnCoreUrl,
                "export const CORE_URL = new URL('./ffmpeg-core.js', import.meta.url).href;",
              ),
              loader: 'js',
              resolveDir: dirname(path),
            };
          },
        );
        build.onLoad(
          { filter: /[\\/]@ffmpeg[\\/]ffmpeg[\\/]dist[\\/]esm[\\/]worker\.js$/ },
          async ({ path }) => {
            const source = readFileSync(path, 'utf8');
            const dynamicLoadBlock = [
              '    try {',
              '        if (!_coreURL)',
              '            _coreURL = CORE_URL;',
              '        // when web worker type is `classic`.',
              '        importScripts(_coreURL);',
              '    }',
              '    catch {',
              '        if (!_coreURL || _coreURL === CORE_URL)',
              "            _coreURL = CORE_URL.replace('/umd/', '/esm/');",
              '        // when web worker type is `module`.',
              '        self.createFFmpegCore = (await import(',
              '        /* @vite-ignore */ _coreURL)).default;',
              '        if (!self.createFFmpegCore) {',
              '            throw ERROR_IMPORT_FAILURE;',
              '        }',
              '    }',
            ].join('\n');
            const staticLocalLoadBlock = [
              '    if (!_coreURL) {',
              '        _coreURL = CORE_URL;',
              '    }',
              '    if (_coreURL !== CORE_URL) {',
              '        throw new Error(`Unexpected external FFmpeg core URL: ${_coreURL}`);',
              '    }',
              '    self.createFFmpegCore = (await import("./ffmpeg-core.js")).default;',
              '    if (!self.createFFmpegCore) {',
              '        throw ERROR_IMPORT_FAILURE;',
              '    }',
            ].join('\n');
            if (!source.includes(dynamicLoadBlock)) {
              throw new Error('Unexpected @ffmpeg/ffmpeg worker loader; review the pinned upstream change.');
            }
            return {
              contents: source.replace(dynamicLoadBlock, staticLocalLoadBlock),
              loader: 'js',
              resolveDir: dirname(path),
            };
          },
        );
      },
    },
    {
      name: 'yt-dlp-worker-error-details',
      setup(build) {
        build.onLoad(
          { filter: /[\\/]@project516[\\/]yt-dlp-wasm[\\/]src[\\/]browser\.mjs$/ },
          async ({ path }) => {
            const source = readFileSync(path, 'utf8');
            const generic =
              "worker.onerror = (event) => terminate(new Error(`The yt-dlp worker failed: ${event.message || 'could not start'}`));";
            const detailed = [
              'worker.onerror = (event) => {',
              '    const detail = [event.message, event.filename, event.lineno, event.colno, event.error?.name, event.error?.message, event.error?.stack].filter(Boolean).join(\' | \');',
              "    terminate(new Error(`The yt-dlp worker failed: ${detail || 'could not start'}`));",
              '  };',
            ].join('\n');
            if (!source.includes(generic)) {
              throw new Error('Unexpected yt-dlp browser worker error handler; review the pinned upstream change.');
            }
            return {
              contents: source.replace(generic, detailed),
              loader: 'js',
              resolveDir: dirname(path),
            };
          },
        );
      },
    },
  ],
};

/** @type {import('esbuild').BuildOptions} */
const contentScriptBuildOptions = {
  entryPoints: {
    'blob-manifest-hook': resolve(pkgDir, 'src/blob-manifest-hook.ts'),
    'blob-manifest-relay': resolve(pkgDir, 'src/blob-manifest-relay.ts'),
  },
  outdir: distDir,
  bundle: true,
  format: 'iife',
  target: 'firefox142',
  minify: isProd,
  sourcemap: !isProd,
  logLevel: 'info',
};

if (isWatch) {
  const [ctx, contentCtx] = await Promise.all([
    esbuild.context(buildOptions),
    esbuild.context(contentScriptBuildOptions),
  ]);
  await Promise.all([ctx.watch(), contentCtx.watch()]);
  console.log('[unfoxy] Watching extension sources...');
} else {
  await Promise.all([esbuild.build(buildOptions), esbuild.build(contentScriptBuildOptions)]);
}
