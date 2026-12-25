import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const distDir = resolve(pkgDir, 'dist');

const watcher = spawn(process.execPath, [resolve(pkgDir, 'scripts/build.mjs'), '--watch'], {
  stdio: 'inherit',
});

const webExt = spawn('npx', ['web-ext', 'run', '--source-dir', distDir], {
  cwd: pkgDir,
  stdio: 'inherit',
});

function shutdown(signal) {
  watcher.kill(signal);
  webExt.kill(signal);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

webExt.on('exit', (code) => {
  watcher.kill('SIGTERM');
  process.exit(code ?? 0);
});
