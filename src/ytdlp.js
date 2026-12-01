import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadFormat, STREAM_FORMAT } from './constants.js';

function cookiesArgs(cookies) {
  return cookies && !cookies.startsWith('-') ? ['--cookies', cookies] : [];
}

export function metaArgs(url, cookies) {
  return ['--dump-single-json', '--no-warnings', '--no-playlist', '--skip-download', ...cookiesArgs(cookies), url];
}

const AUDIO_FORMAT = 'ba[ext=m4a]/ba[ext=webm]/ba/b';

export function streamArgs(url, audioOnly, cookies) {
  return ['-g', '--check-formats', '--no-warnings', '--no-playlist', '-f', audioOnly ? AUDIO_FORMAT : STREAM_FORMAT, ...cookiesArgs(cookies), url];
}

export function playlistArgs(url, cookies) {
  return ['--flat-playlist', '--dump-single-json', '--no-warnings', '--yes-playlist', ...cookiesArgs(cookies), url];
}

export function downloadArgs(url, output, { ffmpeg, cookies, audioOnly } = {}) {
  const args = [
    '--no-warnings',
    '--no-playlist',
    '--newline',
    '--continue',
    '--retries',
    '3',
    '--no-mtime',
    '-f',
    audioOnly ? AUDIO_FORMAT : downloadFormat(Boolean(ffmpeg)),
    '-o',
    output,
  ];
  if (!audioOnly) args.push('-S', 'res,vcodec:h264,acodec:aac');
  if (ffmpeg) args.push('--ffmpeg-location', ffmpeg);
  if (ffmpeg && !audioOnly) args.push('--merge-output-format', 'mp4/webm');
  args.push(...cookiesArgs(cookies), url);
  return args;
}

export function parseJson(stdout) {
  const start = stdout.indexOf('{');
  if (start < 0) throw new Error('No details came back.');
  return JSON.parse(stdout.slice(start));
}

export function parseProgress(line) {
  const match = String(line).match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
  if (!match) return null;
  return Math.max(0, Math.min(1, Number(match[1]) / 100));
}

export function runYtDlp(binary, args, { signal, onStdout } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let pending = '';
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    try {
      // Electron's bundled Node runtime lets yt-dlp solve YouTube's player challenges.
      child = spawn(binary, ['--js-runtimes', `node:${process.execPath}`, ...args], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      finish({ code: 1, stdout: '', stderr: error.message });
      return;
    }
    const onAbort = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      pending += text;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      for (const line of lines) onStdout?.(line);
    });
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    child.on('error', (error) => finish({ code: 1, stdout, stderr: error.message }));
    child.on('close', (code) => {
      if (pending.trim()) onStdout?.(pending.trim());
      signal?.removeEventListener('abort', onAbort);
      finish({ code: code ?? 1, stdout, stderr });
    });
  });
}

export function findBinary(names, extras = []) {
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const dirs = [...extras, ...pathDirs];
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function findFfmpeg() {
  const target = `${process.platform}-${process.arch}`;
  const built = fileURLToPath(new URL(`../.hearth-build/ffmpeg/${target}/`, import.meta.url));
  const dirs = [built, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  if (process.resourcesPath) dirs.unshift(path.join(process.resourcesPath, 'ffmpeg'));
  return findBinary([process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'], dirs);
}

function assetName() {
  if (process.platform === 'win32') return 'yt-dlp.exe';
  if (process.platform === 'darwin') return 'yt-dlp_macos';
  if (process.arch === 'arm64') return 'yt-dlp_linux_aarch64';
  if (process.arch === 'arm') return 'yt-dlp_linux_armv7l';
  return 'yt-dlp_linux';
}

export const YTDLP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function ytDlpIsStale(file, now = Date.now()) {
  try {
    const stat = fs.statSync(file);
    return stat.size > 1_000_000 && now - stat.mtimeMs > YTDLP_MAX_AGE_MS;
  } catch {
    return false;
  }
}

function binaryName() {
  return process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
}

export async function ensureYtDlp(binDir, onProgress) {
  if (process.env.HEARTH_YTDLP && fs.existsSync(process.env.HEARTH_YTDLP)) return process.env.HEARTH_YTDLP;
  const dest = path.join(binDir, binaryName());
  if (fs.existsSync(dest) && fs.statSync(dest).size > 1_000_000) return dest;
  const system = findBinary([binaryName()], ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']);
  if (system) return system;
  return downloadYtDlp(binDir, onProgress);
}

export async function downloadYtDlp(binDir, onProgress) {
  const dest = path.join(binDir, binaryName());
  const response = await fetch(`https://github.com/yt-dlp/yt-dlp/releases/latest/download/${assetName()}`, { redirect: 'follow' });
  if (!response.ok) throw new Error(`Couldn't download the video engine (${response.status}).`);
  const total = Number(response.headers.get('content-length')) || 0;
  const reader = response.body?.getReader?.();
  const chunks = [];
  let received = 0;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      received += value.byteLength;
      if (total) onProgress?.(received / total);
    }
  } else {
    chunks.push(Buffer.from(await response.arrayBuffer()));
  }
  const buffer = Buffer.concat(chunks);
  if (buffer.length < 1_000_000 || buffer.subarray(0, 15).toString().includes('<')) {
    throw new Error('The video engine download looked wrong.');
  }
  fs.mkdirSync(binDir, { recursive: true });
  const tmp = `${dest}.tmp`;
  fs.writeFileSync(tmp, buffer);
  if (process.platform !== 'win32') fs.chmodSync(tmp, 0o755);
  fs.rmSync(dest, { force: true });
  fs.renameSync(tmp, dest);
  if (process.platform === 'darwin') {
    await new Promise((resolve) => {
      const child = spawn('xattr', ['-d', 'com.apple.quarantine', dest], { windowsHide: true });
      child.on('error', resolve);
      child.on('close', resolve);
    });
  }
  return dest;
}

export function homeDir() {
  return os.homedir();
}
