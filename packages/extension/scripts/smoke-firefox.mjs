import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(scriptDir, '..');
const repoDir = resolve(packageDir, '../..');
const siteURL = process.env.UNFOXY_SMOKE_URL;
const siteMode = Boolean(siteURL);
const downloadSite = process.env.UNFOXY_SMOKE_DOWNLOAD === '1';
const siteCookies = process.env.UNFOXY_SMOKE_COOKIES === '1';
const fetchProbeEnabled = process.env.UNFOXY_SMOKE_FETCH_PROBE === '1';
if (downloadSite && !siteMode) throw new Error('Set UNFOXY_SMOKE_URL before enabling site downloads.');
if (siteCookies && !siteMode) throw new Error('Set UNFOXY_SMOKE_URL before enabling site cookies.');
const temporaryDir = mkdtempSync(join(packageDir, '.smoke-firefox-'));
const extensionDir = join(temporaryDir, 'extension');
const downloadDir = join(temporaryDir, 'downloads');
const fixturePath = join(temporaryDir, 'fixture.mp4');
const rangedFixturePath = join(temporaryDir, 'ranged-fixture.ts');
const rangedPlaylistPath = join(temporaryDir, 'ranged-fixture.m3u8');
const firefoxLauncher = join(temporaryDir, 'firefox-launcher.sh');
let server;
let fixtureServer;
let webExt;

const smokePage = `<!doctype html>
<meta charset="utf-8">
<title>Unfoxy Firefox smoke test</title>
<pre id="result">starting</pre>
<script type="module" src="smoke.js"></script>`;

const smokeScript = `const resultNode = document.getElementById('result');
const show = (value) => { resultNode.textContent = JSON.stringify(value); };
const fixtureUrl = __FIXTURE_URL__;
const siteMode = __SITE_MODE__;
const downloadSite = __DOWNLOAD_SITE__;
const useBrowserCookies = __USE_BROWSER_COOKIES__;
const fetchProbeEnabled = __FETCH_PROBE_ENABLED__;

const testPreview = async (previewUrl, requestId, tabId) => {
  if (!previewUrl) return { ok: false, reason: 'no-preview-url' };
  const preview = await browser.runtime.sendMessage({ type: 'PREVIEW_START', requestId, tabId });
  if (!preview.ok) return { ok: false, reason: 'preview-session-unavailable' };
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = previewUrl;
  document.body.append(video);
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('timeout')), 15_000);
      video.addEventListener('loadeddata', () => { clearTimeout(timeout); resolve(); }, { once: true });
      video.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('media-error')); }, { once: true });
      void video.play().catch(() => { clearTimeout(timeout); reject(new Error('playback-blocked')); });
    });
    return { ok: true, readyState: video.readyState };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'preview-error' };
  } finally {
    await browser.runtime.sendMessage({ type: 'PREVIEW_STOP', requestId, tabId }).catch(() => {});
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
  }
};

let fetchProbe;
try {
  const deadline = Date.now() + 15_000;
  let fixtureTab;
  while (Date.now() < deadline) {
    fixtureTab = (await browser.tabs.query({})).find((tab) => tab.url === fixtureUrl
      || (siteMode && tab.url && new URL(tab.url).origin === new URL(fixtureUrl).origin));
    if (fixtureTab?.id) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!fixtureTab?.id) throw new Error('local fixture tab did not load');

  if (siteMode && fetchProbeEnabled) {
    try {
      const response = await fetch(fixtureUrl);
      const body = await response.text();
      fetchProbe = {
        status: response.status,
        contentType: response.headers.get('content-type'),
        contentEncoding: response.headers.get('content-encoding'),
        contentLength: response.headers.get('content-length'),
        bodyBytes: new TextEncoder().encode(body).byteLength,
        hasUniversalData: body.includes('__UNIVERSAL_DATA_FOR_REHYDRATION__'),
        hasChallengeCookieMarker: body.includes('wafchallenge') || body.includes('wci'),
      };
    } catch (error) {
      fetchProbe = { error: error instanceof Error ? error.name : 'fetch-error' };
    }
  }

  const downloadOutput = async (output) => {
    const requestId = crypto.randomUUID();
    const inspection = await browser.runtime.sendMessage({
      type: 'EXTRACT_PAGE', requestId, tabId: fixtureTab.id, output, useBrowserCookies,
    });
    if (!inspection.ok) throw new Error(output + ' inspect: ' + inspection.error);
    const previewPlayback = output === 'mp4'
      ? await testPreview(inspection.previewUrl, requestId, fixtureTab.id)
      : undefined;
    const format = output === 'mp3'
      ? inspection.formats[inspection.formats.length - 1]
      : inspection.formats.reduce((lowest, candidate) =>
        !lowest || (candidate.height ?? Number.POSITIVE_INFINITY) < (lowest.height ?? Number.POSITIVE_INFINITY)
          ? candidate
          : lowest,
      undefined);
    if (!format) throw new Error('extractor returned no ' + output + ' format');

    const result = await browser.runtime.sendMessage({
      type: 'DOWNLOAD_EXTRACTED', requestId, tabId: fixtureTab.id,
      output, sourceRef: format.sourceRef,
    });
    if (!result.ok) throw new Error(output + ' download: ' + result.error);

    const downloadDeadline = Date.now() + 60_000;
    let item;
    while (Date.now() < downloadDeadline) {
      item = (await browser.downloads.search({ state: 'complete' }))
        .find((candidate) => candidate.filename.toLowerCase().endsWith('.' + output));
      if (item) break;
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    if (!item) throw new Error('Firefox did not complete the ' + output.toUpperCase() + ' download');
    return {
      title: inspection.title,
      format: format.label,
      filename: item.filename,
      fileSize: item.fileSize,
      previewUrl: inspection.previewUrl,
      previewPlayback,
      usedBrowserCookies: useBrowserCookies,
      fetchProbe,
    };
  };

  const downloadRangedHls = async () => {
    const playlistUrl = new URL('/range/index.m3u8', fixtureUrl).href;
    const fetchedPlaylist = await fetch(playlistUrl);
    if (!fetchedPlaylist.ok) throw new Error('Could not request the local ranged HLS playlist.');
    await fetchedPlaylist.text();

    let stream;
    const detectDeadline = Date.now() + 15_000;
    while (Date.now() < detectDeadline) {
      const list = await browser.runtime.sendMessage({ type: 'GET_STREAMS', tabId: fixtureTab.id });
      stream = list.streams?.find((candidate) => candidate.url === playlistUrl);
      if (stream) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!stream) throw new Error('Unfoxy did not detect the local ranged HLS playlist.');

    let failure;
    const progressTrace = [];
    const onProgress = (message) => {
      if (message.type === 'DOWNLOAD_PROGRESS'
        && message.progress?.streamId === stream.id) {
        progressTrace.push({
          phase: message.progress.phase,
          percent: message.progress.percent,
          completedSegments: message.progress.completedSegments,
          totalSegments: message.progress.totalSegments,
          error: message.progress.error,
        });
        if (message.progress.phase === 'failed') {
          failure = message.progress.error || 'unknown stream download failure';
        }
      }
    };
    browser.runtime.onMessage.addListener(onProgress);
    try {
      const started = await browser.runtime.sendMessage({
        type: 'START_DOWNLOAD',
        streamId: stream.id,
        variantUrl: stream.variants?.[0]?.url ?? stream.url,
        filename: 'Range HLS smoke',
      });
      if (!started.ok) throw new Error('Unfoxy did not start the ranged HLS download.');

      const downloadDeadline = Date.now() + 60_000;
      let item;
      while (Date.now() < downloadDeadline) {
        if (failure) throw new Error('Ranged HLS download failed: ' + failure + '; progress=' + JSON.stringify(progressTrace));
        item = (await browser.downloads.search({ state: 'complete' }))
          .find((candidate) => candidate.filename.toLowerCase().endsWith('range_hls_smoke.mp4'));
        if (item) break;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      if (!item) throw new Error('Firefox did not complete the ranged HLS download.');
      return { filename: item.filename, fileSize: item.fileSize, format: stream.format };
    } finally {
      browser.runtime.onMessage.removeListener(onProgress);
    }
  };

  if (siteMode && !downloadSite) {
    const requestId = crypto.randomUUID();
    const inspection = await browser.runtime.sendMessage({
      type: 'EXTRACT_PAGE', requestId, tabId: fixtureTab.id, output: 'mp4', useBrowserCookies,
    });
    if (!inspection.ok) throw new Error(JSON.stringify({
      errorCode: inspection.errorCode,
      error: inspection.error,
    }));
    const previewPlayback = await testPreview(inspection.previewUrl, requestId, fixtureTab.id);
    await browser.runtime.sendMessage({ type: 'RELEASE_EXTRACTION', requestId });

    const mp3RequestId = crypto.randomUUID();
    const mp3Inspection = await browser.runtime.sendMessage({
      type: 'EXTRACT_PAGE', requestId: mp3RequestId, tabId: fixtureTab.id, output: 'mp3', useBrowserCookies,
    });
    show({
      ok: true,
      title: inspection.title,
      hasThumbnail: Boolean(inspection.thumbnailUrl),
      hasHoverPreview: Boolean(inspection.previewUrl),
      previewPlayback,
      usedBrowserCookies: useBrowserCookies,
      fetchProbe,
      mp4QualityCount: inspection.formats.length,
      mp4Qualities: inspection.formats.map(({ label }) => label),
      mp3Available: mp3Inspection.ok,
      mp3ErrorCode: mp3Inspection.ok ? undefined : mp3Inspection.errorCode,
      mp3Error: mp3Inspection.ok ? undefined : mp3Inspection.error,
      mp3QualityCount: mp3Inspection.ok ? mp3Inspection.formats.length : 0,
      mp3Qualities: mp3Inspection.ok ? mp3Inspection.formats.map(({ label }) => label) : [],
    });
    await browser.runtime.sendMessage({ type: 'RELEASE_EXTRACTION', requestId: mp3RequestId });
  } else if (siteMode) {
    const mp4 = await downloadOutput('mp4');
    let mp3;
    let mp3Error;
    try {
      mp3 = await downloadOutput('mp3');
    } catch (error) {
      mp3Error = error instanceof Error ? error.message : String(error);
    }
    show({
      ok: true,
      title: mp4.title,
      mp4Format: mp4.format,
      mp4Filename: mp4.filename,
      mp4Size: mp4.fileSize,
      previewPlayback: mp4.previewPlayback,
      mp3Format: mp3?.format,
      mp3Filename: mp3?.filename,
      mp3Size: mp3?.fileSize,
      mp3Error,
    });
  } else {
    const mp4 = await downloadOutput('mp4');
    const previewPlayback = mp4.previewPlayback;
    if (!previewPlayback.ok) throw new Error('preview playback failed: ' + previewPlayback.reason);

    const mp3 = await downloadOutput('mp3');
    const rangedHls = await downloadRangedHls();
    show({ ok: true, previewPlayback, mp4, mp3, rangedHls });
  }
} catch (error) {
  show({ ok: false, error: error instanceof Error ? error.message : String(error), fetchProbe });
}`;

function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function makeFirefoxLauncher(port) {
  if (process.platform === 'win32') {
    throw new Error('The Firefox smoke runner currently supports Linux and macOS.');
  }
  const hostFirefox = process.env.UNFOXY_FIREFOX_HOST === '1';
  const prefix = hostFirefox
    ? 'exec flatpak-spawn --host env MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 firefox'
    : `exec env MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 ${shellQuote(process.env.FIREFOX_BIN || 'firefox')}`;
  writeFileSync(
    firefoxLauncher,
    `#!/bin/sh\n${prefix} --headless --remote-debugging-port=${port} "$@"\n`,
    { mode: 0o755 },
  );
}

function runFfmpeg(args, purpose = 'process media with FFmpeg') {
  const hostFfmpeg = process.env.UNFOXY_FFMPEG_HOST === '1';
  const command = hostFfmpeg ? 'flatpak-spawn' : (process.env.FFMPEG_BIN || 'ffmpeg');
  const commandArgs = hostFfmpeg ? ['--host', 'ffmpeg', ...args] : args;
  const result = spawnSync(command, commandArgs, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`Could not ${purpose}.\n${result.stderr || result.error || ''}`);
  }
}

function inspectStreamTypes(filename) {
  const path = filename.startsWith('file:')
    ? fileURLToPath(filename)
    : isAbsolute(filename) ? filename : resolve(filename);
  const hostFfmpeg = process.env.UNFOXY_FFMPEG_HOST === '1';
  const command = hostFfmpeg ? 'flatpak-spawn' : (process.env.FFPROBE_BIN || 'ffprobe');
  const args = hostFfmpeg
    ? ['--host', 'ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', path]
    : ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', path];
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`Could not inspect downloaded MP4 streams.\n${result.stderr || result.error || ''}`);
  }
  return result.stdout.trim().split(/\r?\n/).filter(Boolean);
}

function inspectCodecNames(filename) {
  const path = filename.startsWith('file:')
    ? fileURLToPath(filename)
    : isAbsolute(filename) ? filename : resolve(filename);
  const hostFfmpeg = process.env.UNFOXY_FFMPEG_HOST === '1';
  const command = hostFfmpeg ? 'flatpak-spawn' : (process.env.FFPROBE_BIN || 'ffprobe');
  const args = hostFfmpeg
    ? ['--host', 'ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', path]
    : ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', path];
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`Could not inspect downloaded media codecs.\n${result.stderr || result.error || ''}`);
  }
  return result.stdout.trim().split(/\r?\n/).filter(Boolean);
}

async function createFixtureServer(rangedPath, playlistPath) {
  const html = Buffer.from('<!doctype html><title>Unfoxy local smoke</title><video controls src="/fixture.mp4"></video><script>let tries=0;const timer=setInterval(()=>{fetch("/range/index.m3u8").catch(()=>{});if(++tries>=10)clearInterval(timer);},500);</script>');
  const fixtureReferers = [];
  const fixtureRequestUserAgents = [];
  const rangeRequests = [];
  server = createServer((request, response) => {
    if (request.url === '/fixture.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': html.length });
      if (request.method === 'HEAD') response.end();
      else response.end(html);
      return;
    }
    if (request.url === '/fixture.mp4') {
      fixtureReferers.push(request.headers.referer ?? null);
      fixtureRequestUserAgents.push(request.headers['user-agent'] ?? '');
      const size = statSync(fixturePath).size;
      response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': size, 'accept-ranges': 'bytes' });
      if (request.method === 'HEAD') response.end();
      else response.end(readFileSync(fixturePath));
      return;
    }
    if (request.url === '/range/index.m3u8') {
      const playlist = readFileSync(playlistPath);
      response.writeHead(200, {
        'content-type': 'application/vnd.apple.mpegurl',
        'content-length': playlist.length,
      });
      if (request.method === 'HEAD') response.end();
      else response.end(playlist);
      return;
    }
    if (request.url === '/range/combined.ts') {
      const bytes = readFileSync(rangedPath);
      const match = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? '');
      if (match) {
        const start = Number(match[1]);
        const end = Number(match[2]);
        rangeRequests.push({ start, end });
        if (start <= end && end < bytes.length) {
          const chunk = bytes.subarray(start, end + 1);
          response.writeHead(206, {
            'content-type': 'video/mp2t',
            'content-range': `bytes ${start}-${end}/${bytes.length}`,
            'content-length': chunk.length,
            'accept-ranges': 'bytes',
          });
          response.end(chunk);
        } else {
          response.writeHead(416, { 'content-range': `bytes */${bytes.length}` }).end();
        }
      } else {
        response.writeHead(200, {
          'content-type': 'video/mp2t', 'content-length': bytes.length, 'accept-ranges': 'bytes',
        });
        response.end(bytes);
      }
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { url: `${origin}/fixture.html`, origin, fixtureReferers, fixtureRequestUserAgents, rangeRequests };
}

function createRangedHlsFixture() {
  const segmentPattern = join(temporaryDir, 'hls-segment-%03d.ts');
  runFfmpeg([
    '-y', '-i', fixturePath, '-c', 'copy', '-f', 'segment', '-segment_time', '1',
    '-reset_timestamps', '1', '-segment_format', 'mpegts', segmentPattern,
  ], 'create the ranged HLS fixture');
  const segmentPaths = readdirSync(temporaryDir)
    .filter((name) => /^hls-segment-\d+\.ts$/.test(name))
    .sort()
    .map((name) => join(temporaryDir, name));
  if (segmentPaths.length < 2) throw new Error('FFmpeg did not create enough HLS segments for the range test.');

  const offsets = [];
  const chunks = [];
  let offset = 0;
  for (const path of segmentPaths) {
    const chunk = readFileSync(path);
    offsets.push({ offset, length: chunk.length });
    chunks.push(chunk);
    offset += chunk.length;
  }
  writeFileSync(rangedFixturePath, Buffer.concat(chunks));
  const playlist = [
    '#EXTM3U', '#EXT-X-VERSION:4', '#EXT-X-TARGETDURATION:3', '#EXT-X-MEDIA-SEQUENCE:0',
    ...offsets.flatMap(({ offset: start, length }) => [
      '#EXTINF:1.000,', `#EXT-X-BYTERANGE:${length}@${start}`, 'combined.ts',
    ]),
    '#EXT-X-ENDLIST', '',
  ].join('\n');
  writeFileSync(rangedPlaylistPath, playlist, 'utf8');
}

async function findFreePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForRemoteAgent(port, launcher, getLauncherOutput) {
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    if (launcher.exitCode !== null || launcher.signalCode !== null) {
      const output = getLauncherOutput().trim().slice(-4_000);
      throw new Error(`web-ext exited before Firefox remote agent started${output ? `:\n${output}` : '.'}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (response.ok) return;
    } catch {
      // Firefox has not started the remote agent yet.
    }
    await delay(250);
  }
  throw new Error('Firefox remote agent did not start');
}

async function runBiDiSmoke(port) {
  if (typeof WebSocket !== 'function') throw new Error('Node.js WebSocket support is required (Node 22 or newer).');
  const socket = new WebSocket(`ws://127.0.0.1:${port}/session`);
  const pending = new Map();
  let nextId = 1;
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data));
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.type === 'error') reject(new Error(`${message.error}: ${message.message}`));
    else resolve(message.result);
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });

  const command = (method, params = {}) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  };

  try {
    await command('session.new', { capabilities: {} });
    const deadline = Date.now() + 150_000;
    let result;
    while (Date.now() < deadline) {
      const tree = await command('browsingContext.getTree', { maxDepth: 10 });
      const contexts = [];
      const visit = (items) => items.forEach((item) => {
        contexts.push(item);
        if (item.children) visit(item.children);
      });
      visit(tree.contexts);
      const smoke = contexts.find(({ url }) => url.startsWith('moz-extension:') && url.endsWith('/smoke.html'));
      if (smoke) {
        const evaluation = await command('script.evaluate', {
          expression: 'document.getElementById("result")?.textContent ?? "starting"',
          target: { context: smoke.context },
          awaitPromise: true,
          resultOwnership: 'none',
        });
        const text = evaluation.result?.value;
        if (text && text !== 'starting') {
          result = JSON.parse(text);
          break;
        }
      }
      await delay(500);
    }
    if (!result) throw new Error('Firefox extraction smoke timed out');
    return result;
  } finally {
    try {
      await command('session.end');
    } catch {
      // The browser may have shut down while the smoke test was failing.
    }
    socket.close();
  }
}

try {
  mkdirSync(downloadDir, { recursive: true });
  if (!siteMode) {
    runFfmpeg([
      '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=12',
      '-f', 'lavfi', '-i', 'sine=frequency=1000:sample_rate=44100',
      '-t', '3', '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency',
      '-pix_fmt', 'yuv420p', '-g', '12', '-c:a', 'aac', '-shortest', fixturePath,
    ]);
    createRangedHlsFixture();
  }

  const build = spawnSync(process.execPath, [join(scriptDir, 'build.mjs')], { cwd: packageDir, stdio: 'inherit' });
  if (build.status !== 0) throw new Error('Extension build failed');
  cpSync(join(packageDir, 'dist'), extensionDir, { recursive: true });
  if (siteCookies) {
    const manifestPath = join(extensionDir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.permissions.push('cookies');
    manifest.optional_permissions = (manifest.optional_permissions || []).filter((permission) => permission !== 'cookies');
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  }

  if (!siteMode) fixtureServer = await createFixtureServer(rangedFixturePath, rangedPlaylistPath);
  const startUrl = siteURL || fixtureServer.url;
  const port = await findFreePort();
  makeFirefoxLauncher(port);
  writeFileSync(join(extensionDir, 'smoke.html'), smokePage);
  const siteScript = smokeScript
    .replace('__FIXTURE_URL__', JSON.stringify(startUrl))
    .replace('__SITE_MODE__', JSON.stringify(siteMode))
    .replace('__DOWNLOAD_SITE__', JSON.stringify(downloadSite))
    .replace('__USE_BROWSER_COOKIES__', JSON.stringify(siteCookies))
    .replace('__FETCH_PROBE_ENABLED__', JSON.stringify(fetchProbeEnabled));
  writeFileSync(join(extensionDir, 'smoke.js'), siteScript);

  const backgroundPath = join(extensionDir, 'background.js');
  let background = readFileSync(backgroundPath, 'utf8');
  const extractedDownloadMarker = 'filename: `${safeFilename(inspection.title || file.name)}.${output}`';
  const extractedDownloadStart = background.indexOf(extractedDownloadMarker);
  const extractedTail = extractedDownloadStart >= 0 ? background.slice(extractedDownloadStart) : '';
  const extractedSaveAsMatch = /saveAs:\s*[^,}\n]+/.exec(extractedTail);
  if (extractedDownloadStart < 0 || !extractedSaveAsMatch) {
    throw new Error('Could not locate the extractor download call in the built background bundle');
  }
  const saveAsIndex = extractedDownloadStart + extractedSaveAsMatch.index;
  background = `${background.slice(0, saveAsIndex)}saveAs: false${background.slice(saveAsIndex + extractedSaveAsMatch[0].length)}`;
  const hlsDownloadMarker = 'url: downloadResource.url';
  const hlsDownloadStart = background.lastIndexOf(hlsDownloadMarker);
  const hlsTail = hlsDownloadStart >= 0 ? background.slice(hlsDownloadStart) : '';
  const hlsSaveAsMatch = /saveAs:\s*[^,}\n]+/.exec(hlsTail);
  if (hlsDownloadStart < 0 || !hlsSaveAsMatch) {
    throw new Error('Could not locate the HLS download call in the built background bundle');
  }
  const hlsSaveAsIndex = hlsDownloadStart + hlsSaveAsMatch.index;
  background = `${background.slice(0, hlsSaveAsIndex)}saveAs: false${background.slice(hlsSaveAsIndex + hlsSaveAsMatch[0].length)}`;
  const hlsCallEnd = background.indexOf('});', hlsDownloadStart);
  if (hlsCallEnd < 0 || /saveAs:\s*true/.test(background.slice(hlsDownloadStart, hlsCallEnd))) {
    throw new Error('The HLS smoke download must not open a Save As dialog');
  }
  background += '\nvoid browser.tabs.create({url:browser.runtime.getURL("smoke.html")});\n';
  writeFileSync(backgroundPath, background);

  const webExtCli = join(repoDir, 'node_modules', 'web-ext', 'bin', 'web-ext.js');
  if (!existsSync(webExtCli)) throw new Error('web-ext is missing; install the workspace dependencies first');
  webExt = spawn(process.execPath, [
    webExtCli, 'run', '--source-dir', extensionDir,
    '--firefox', firefoxLauncher,
    '--start-url', startUrl,
    '--no-reload',
    '--pref', 'browser.download.folderList=2',
    '--pref', `browser.download.dir=${downloadDir}`,
    '--pref', 'browser.download.useDownloadDir=true',
  ], { cwd: packageDir, stdio: ['ignore', 'pipe', 'pipe'] });
  let processOutput = '';
  webExt.stdout.on('data', (chunk) => { processOutput += chunk; process.stdout.write(chunk); });
  webExt.stderr.on('data', (chunk) => { processOutput += chunk; process.stderr.write(chunk); });
  webExt.once('exit', (code) => {
    if (code !== 0) processOutput += `\nweb-ext exited with ${code}`;
  });

  await waitForRemoteAgent(port, webExt, () => processOutput);
  const result = await runBiDiSmoke(port);
  if (!result.ok) {
    if (fetchProbeEnabled) {
      console.log(JSON.stringify({ errorCode: result.errorCode, fetchProbe: result.fetchProbe }, null, 2));
    }
    throw new Error(result.error || 'Firefox smoke failed.');
  }
  if (siteMode) {
    if (downloadSite && result.mp4Filename) {
      if (!result.mp3Filename) {
        throw new Error(`Live site MP3 download failed: ${result.mp3Error || 'no file was created'}`);
      }
      result.mp4Streams = inspectStreamTypes(result.mp4Filename);
      const mp3Codecs = inspectCodecNames(result.mp3Filename);
      if (!result.mp4Streams.includes('video') || !result.mp4Streams.includes('audio')) {
        throw new Error(`Downloaded MP4 is missing audio or video: ${JSON.stringify(result.mp4Streams)}`);
      }
      if (mp3Codecs.length !== 1 || mp3Codecs[0] !== 'mp3') {
        throw new Error(`Downloaded MP3 does not contain exactly one MP3 audio stream: ${JSON.stringify(mp3Codecs)}`);
      }
      const mp3Path = result.mp3Filename.startsWith('file:')
        ? fileURLToPath(result.mp3Filename)
        : isAbsolute(result.mp3Filename) ? result.mp3Filename : resolve(result.mp3Filename);
      runFfmpeg(['-v', 'error', '-i', mp3Path, '-f', 'null', '-'], 'decode the downloaded site MP3');
      result.mp3Codecs = mp3Codecs;
    }
    console.log(JSON.stringify(result, null, 2));
  } else {
    if (!fixtureServer?.fixtureReferers.includes(`${fixtureServer.origin}/`)) {
      throw new Error(`yt-dlp worker did not send the active page origin as Referer: ${JSON.stringify(fixtureServer.fixtureReferers)}`);
    }
    const pageOriginRequests = fixtureServer.fixtureReferers
      .filter((referer) => referer === `${fixtureServer.origin}/`).length;
    if (pageOriginRequests < 2) {
      throw new Error(`The extraction and hover preview did not both use the active page origin as Referer: ${JSON.stringify(fixtureServer.fixtureReferers)}`);
    }
    if (!fixtureServer.fixtureRequestUserAgents.some((value) => /Firefox\//.test(value))) {
      throw new Error(`yt-dlp worker did not use the active browser User-Agent: ${JSON.stringify(fixtureServer.fixtureRequestUserAgents)}`);
    }
    if (fixtureServer.fixtureRequestUserAgents.some((value) => /Chrome\//.test(value))) {
      throw new Error(`yt-dlp worker sent its synthetic Chrome User-Agent: ${JSON.stringify(fixtureServer.fixtureRequestUserAgents)}`);
    }
    const expected = readFileSync(fixturePath);
    const mp4Path = result.mp4.filename.startsWith('file:')
      ? fileURLToPath(result.mp4.filename)
      : isAbsolute(result.mp4.filename) ? result.mp4.filename : resolve(result.mp4.filename);
    const mp3Path = result.mp3.filename.startsWith('file:')
      ? fileURLToPath(result.mp3.filename)
      : isAbsolute(result.mp3.filename) ? result.mp3.filename : resolve(result.mp3.filename);
    const rangedHlsPath = result.rangedHls.filename.startsWith('file:')
      ? fileURLToPath(result.rangedHls.filename)
      : isAbsolute(result.rangedHls.filename) ? result.rangedHls.filename : resolve(result.rangedHls.filename);
    const actual = readFileSync(mp4Path);
    const mp3 = readFileSync(mp3Path);
    if (!expected.equals(actual)) throw new Error('Firefox download does not match the local MP4 fixture');
    if (mp3.length < 4 || (!mp3.subarray(0, 3).equals(Buffer.from('ID3')) && !(mp3[0] === 0xff && (mp3[1] & 0xe0) === 0xe0))) {
      throw new Error('Firefox download is not a valid MP3 stream');
    }
    runFfmpeg(['-v', 'error', '-i', mp3Path, '-f', 'null', '-'], 'decode the downloaded MP3');
    const rangedStreams = inspectStreamTypes(rangedHlsPath);
    if (!rangedStreams.includes('video') || !rangedStreams.includes('audio')) {
      throw new Error(`Ranged HLS MP4 is missing expected media streams: ${JSON.stringify(rangedStreams)}`);
    }
    if ((fixtureServer?.rangeRequests.length ?? 0) < 2) {
      throw new Error(`The ranged HLS downloader did not request individual byte ranges: ${JSON.stringify(fixtureServer?.rangeRequests)}`);
    }

    console.log(JSON.stringify({
      ok: true,
      title: result.mp4.title,
      previewReadyState: result.previewReadyState,
      fixtureReferers: fixtureServer.fixtureReferers,
      mp4Format: result.mp4.format,
      mp4Name: basename(mp4Path),
      verifiedMp4Bytes: actual.length,
      mp3Format: result.mp3.format,
      mp3Name: basename(mp3Path),
      verifiedMp3Bytes: mp3.length,
      rangedHlsFormat: result.rangedHls.format,
      rangedHlsBytes: statSync(rangedHlsPath).size,
      rangedHlsRequests: fixtureServer.rangeRequests,
    }, null, 2));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  if (webExt && webExt.exitCode === null) {
    webExt.kill('SIGINT');
    await new Promise((resolve) => webExt.once('exit', resolve));
  }
  server?.close();
  rmSync(temporaryDir, { recursive: true, force: true });
}
