import fs from 'node:fs';
import path from 'node:path';
import { MIN_FREE_BYTES } from './constants.js';
import { sniffImage } from './files.js';
import { convertToPdf } from './office.js';
import { entryToUrl, humanize, wantsPlaylist } from './text.js';
import {
  downloadArgs,
  ensureYtDlp,
  findFfmpeg,
  metaArgs,
  downloadYtDlp,
  parseJson,
  parseProgress,
  playlistArgs,
  runYtDlp,
  streamArgs,
  ytDlpIsStale,
} from './ytdlp.js';
import { findSoffice } from './office.js';

export class Ingest {
  constructor(options) {
    this.library = options.library;
    this.mediaDir = options.mediaDir;
    this.run = options.run || runYtDlp;
    this.ensureBinary = options.ensureBinary || ((onProgress) => ensureYtDlp(options.binDir, onProgress));
    this.ffmpeg = options.ffmpeg === undefined ? findFfmpeg() : options.ffmpeg;
    this.soffice = options.soffice === undefined ? findSoffice() : options.soffice;
    this.fetchImpl = options.fetchImpl || fetch;
    this.onEngine = options.onEngine || (() => {});
    this.jobs = new Map();
    this.binDir = options.binDir || null;
    this.fetchBinary = options.fetchBinary || null;
    this.binary = options.binary || null;
    this.refreshingStreams = false;
    this.refreshController = null;
    this.replacing = false;
    this.engineBrokenUntil = 0;
    this.engineDelay = 2000;
    this.stopping = false;
    this.pumping = false;
    this.again = false;
    this.library.on('removed', (id) => this.abort(id));
    this.library.on('media-drop', (key) => {
      void removeDir(this.mediaDir, key);
    });
    this.library.on('work', () => this.kick());
  }

  start() {
    void this.prepare();
    this.kick();
    this.streamTimer = setInterval(() => { void this.refreshStreams(); }, 10 * 60 * 1000);
    this.streamTimer.unref?.();
    void this.refreshStreams();
  }

  stop() {
    this.stopping = true;
    clearTimeout(this.engineTimer);
    clearInterval(this.streamTimer);
    this.refreshController?.abort();
    for (const job of this.jobs.values()) job.controller.abort();
  }

  async prepare() {
    try {
      const binary = await this.ensure();
      if (binary && ytDlpIsStale(binary)) await this.replaceBinary();
    } catch { /* the clock stays up; a later retry asks again */ }
  }

  async replaceBinary() {
    if (this.replacing || this.stopping) return;
    const fetchBinary = this.fetchBinary || (this.binDir ? (progress) => downloadYtDlp(this.binDir, progress) : null);
    if (!fetchBinary) return;
    this.replacing = true;
    try {
      const next = await fetchBinary();
      if (next && !this.stopping) this.binary = next;
    } catch {
      /* the current engine keeps working */
    } finally {
      this.replacing = false;
    }
  }

  async ensure() {
    if (this.binary) return this.binary;
    if (this.ensuring) return this.ensuring;
    this.onEngine({ status: 'installing', detail: 'Preparing the video engine…' });
    this.ensuring = Promise.resolve()
      .then(() => this.ensureBinary((progress) => {
        this.onEngine({ status: 'installing', detail: `Preparing the video engine · ${Math.round(progress * 100)}%` });
      }))
      .then((binary) => {
        this.binary = binary;
        this.engineDelay = 2000;
        this.onEngine({ status: 'ready', detail: '' });
        return binary;
      })
      .catch((error) => {
        this.onEngine({ status: 'missing', detail: humanize(error.message) });
        this.engineBrokenUntil = Date.now() + this.engineDelay;
        this.engineDelay = Math.min(30_000, this.engineDelay * 2);
        clearTimeout(this.engineTimer);
        this.engineTimer = setTimeout(() => {
          this.engineBrokenUntil = 0;
          this.kick();
        }, this.engineDelay);
        throw error;
      })
      .finally(() => {
        this.ensuring = null;
      });
    return this.ensuring;
  }

  reinstall() {
    this.binary = null;
    this.engineBrokenUntil = 0;
    return this.prepare().then(() => this.kick());
  }

  kick() {
    void this.pump();
  }

  abort(id) {
    this.jobs.get(id)?.controller.abort();
  }

  async pump() {
    if (this.stopping) return;
    if (this.pumping) {
      this.again = true;
      return;
    }
    this.pumping = true;
    try {
      do {
        this.again = false;
        if (Date.now() < this.engineBrokenUntil) break;
        const item = this.library.nextWork();
        if (!item || this.jobs.has(item.id)) break;
        await this.process(item);
      } while (!this.stopping && (this.again || this.library.nextWork()));
    } finally {
      this.pumping = false;
      if (this.again && !this.stopping) this.kick();
    }
  }

  async process(item) {
    const controller = new AbortController();
    let done;
    const job = {
      controller,
      done: new Promise((resolve) => {
        done = resolve;
      }),
    };
    this.jobs.set(item.id, job);
    try {
      await this.runItem(item, controller.signal);
    } finally {
      this.jobs.delete(item.id);
      done();
    }
  }

  async runItem(item, signal) {
    try {
      if (item.kind === 'video') await this.video(item, signal);
      else if (item.kind === 'image') await this.fetchImage(item, signal);
      else if (item.kind === 'slides') await this.slides(item, signal);
    } catch (error) {
      if (this.stopping || signal.aborted) return;
      const attempts = (item.attempts || 0) + 1;
      if (attempts < 2) {
        this.library.update(item.id, { attempts, status: 'queued', download: 'pending', error: null });
        await sleep(1000);
        return;
      }
      this.library.update(item.id, {
        status: 'failed',
        download: 'failed',
        attempts,
        error: humanize(error.message || error),
      });
    }
  }

  async video(item, signal) {
    const binary = await this.binaryOrNull();
    if (!binary) return;
    const cookiePath = this.library.cookies;
    const cookies = cookiePath && !cookiePath.startsWith('-') && fs.existsSync(cookiePath) ? cookiePath : undefined;
    if ((item.forcePlaylist || wantsPlaylist(item.sourceUrl)) && (item.status === 'queued' || item.status === 'resolving')) {
      const listed = await this.run(binary, playlistArgs(item.sourceUrl, cookies), { signal });
      if (signal.aborted) return;
      if (listed.code !== 0) throw new Error(listed.stderr || 'The playlist did not open.');
      const data = parseJson(listed.stdout);
      const specs = (data.entries || []).map((entry) => {
        const sourceUrl = entryToUrl(entry, item.sourceUrl);
        return sourceUrl ? { sourceUrl, title: entry.title } : null;
      }).filter(Boolean);
      if (specs.length) {
        this.library.replaceWithMany(item.id, specs);
        return;
      }
    }
    if (item.status === 'queued' || item.status === 'resolving' || (!item.streamUrl && item.download !== 'done')) {
      this.library.update(item.id, { status: 'resolving', error: null });
      const meta = await this.run(binary, metaArgs(item.sourceUrl, cookies), { signal });
      if (signal.aborted) return;
      if (meta.code !== 0) throw new Error(meta.stderr || 'That link did not open.');
      const data = parseJson(meta.stdout);
      const audioOnly = !data.vcodec || data.vcodec === 'none';
      let streamUrl = null;
      const direct = await this.run(binary, streamArgs(item.sourceUrl, audioOnly, cookies), { signal });
      if (direct.code === 0) {
        streamUrl = direct.stdout.split('\n').map((line) => line.trim()).find((line) => line.startsWith('http')) || null;
      }
      const patch = {
        status: 'ready',
        title: data.title || item.title,
        author: data.artist || data.uploader || data.channel || '',
        duration: Number(data.duration) || null,
        audioOnly,
        streamUrl,
        streamAt: streamUrl ? Date.now() : null,
        error: null,
      };
      if (data.thumbnail) {
        const thumbName = await this.saveThumb(item, data.thumbnail);
        if (thumbName) patch.thumbName = thumbName;
      }
      this.library.update(item.id, patch);
    }
    if (item.download === 'done' && item.fileName) return;
    await this.downloadVideo(item, binary, signal, cookies);
  }

  async downloadVideo(item, binary, signal, cookies) {
    const dir = itemDir(this.mediaDir, item);
    const free = freeBytes(dir);
    if (free < MIN_FREE_BYTES) {
      if (item.streamUrl) {
        this.library.update(item.id, {
          download: 'skipped',
          error: 'Not enough free space to keep a copy. It will play from the network.',
        });
        return;
      }
      throw new Error('Not enough free space to save this video.');
    }
    const output = path.join(dir, 'media.%(ext)s');
    const result = await this.run(binary, downloadArgs(item.sourceUrl, output, { ffmpeg: this.ffmpeg, cookies, audioOnly: item.audioOnly }), {
      signal,
      onStdout: (line) => {
        const progress = parseProgress(line);
        if (progress != null) this.library.setProgress(item.id, progress);
      },
    });
    if (signal.aborted) return;
    if (result.code !== 0) {
      const detail = result.stderr || 'The download stopped.';
      // A failed copy must not take a video off the TV when it is already playing from the network.
      if (item.streamUrl) {
        this.library.update(item.id, { status: 'ready', download: 'skipped', progress: 0, error: null });
        return;
      }
      throw new Error(detail);
    }
    const fileName = fs.readdirSync(dir).find((name) => /^media\.[a-z0-9]+$/i.test(name) && !name.endsWith('.part'));
    if (!fileName) throw new Error('The file never arrived.');
    this.library.update(item.id, { download: 'done', progress: 1, fileName, status: 'ready', error: null });
  }

  async fetchImage(item, signal) {
    if (item.download === 'done' && item.fileName) {
      this.library.update(item.id, { status: 'ready', error: null });
      return;
    }
    const response = await this.fetchImpl(item.sourceUrl, { signal });
    if (!response.ok) throw new Error(`The picture didn't download (${response.status}).`);
    const buffer = Buffer.from(await response.arrayBuffer());
    const sniffed = sniffImage(buffer);
    if (!sniffed) throw new Error("That file isn't a picture Hearth can show.");
    const ext = sniffed[0].split('.').pop();
    const fileName = `media.${ext}`;
    fs.writeFileSync(path.join(itemDir(this.mediaDir, item), fileName), buffer);
    this.library.update(item.id, { status: 'ready', download: 'done', progress: 1, fileName, error: null });
  }

  async slides(item, signal) {
    const dir = itemDir(this.mediaDir, item);
    const readyPdf = path.join(dir, 'deck.pdf');
    if (item.fileName === 'deck.pdf' && fs.existsSync(readyPdf)) {
      this.library.update(item.id, { status: 'ready', download: 'done', progress: 1, error: null });
      return;
    }
    let input = item.sourceFile ? path.join(dir, item.sourceFile) : null;
    if ((!input || !fs.existsSync(input)) && item.sourceUrl) {
      const response = await this.fetchImpl(item.sourceUrl, { signal });
      if (!response.ok) throw new Error(`The deck didn't download (${response.status}).`);
      const buffer = Buffer.from(await response.arrayBuffer());
      const ext = extensionFrom(item.sourceUrl, response.headers.get('content-type'));
      if (ext === '.pdf') {
        fs.writeFileSync(readyPdf, buffer);
        this.library.update(item.id, { status: 'ready', download: 'done', progress: 1, fileName: 'deck.pdf', error: null });
        return;
      }
      input = path.join(dir, `source${ext}`);
      fs.writeFileSync(input, buffer);
      this.library.update(item.id, { sourceFile: path.basename(input) });
    }
    if (!input || !fs.existsSync(input)) throw new Error('The deck is missing.');
    if (input.toLowerCase().endsWith('.pdf')) {
      if (path.resolve(input) !== path.resolve(readyPdf)) fs.copyFileSync(input, readyPdf);
      this.library.update(item.id, { status: 'ready', download: 'done', progress: 1, fileName: 'deck.pdf', error: null });
      return;
    }
    if (!this.soffice) throw new Error('PowerPoint needs LibreOffice on this computer. PDF works without it.');
    const converted = await convertToPdf(this.soffice, input, dir);
    if (signal.aborted) return;
    if (!converted.ok) throw new Error(converted.error);
    if (path.resolve(converted.pdf) !== path.resolve(readyPdf)) {
      fs.copyFileSync(converted.pdf, readyPdf);
      fs.rmSync(converted.pdf, { force: true });
    }
    this.library.update(item.id, { status: 'ready', download: 'done', progress: 1, fileName: 'deck.pdf', error: null });
  }

  async saveThumb(item, url) {
    try {
      const response = await this.fetchImpl(url);
      if (!response.ok) return null;
      const buffer = Buffer.from(await response.arrayBuffer());
      const sniffed = sniffImage(buffer);
      if (!sniffed) return null;
      fs.writeFileSync(path.join(itemDir(this.mediaDir, item), sniffed[0]), buffer);
      return sniffed[0];
    } catch {
      return null;
    }
  }

  async binaryOrNull() {
    try {
      return await this.ensure();
    } catch {
      return null;
    }
  }

  async refreshStreams(now = Date.now()) {
    if (this.stopping || this.refreshingStreams) return;
    const item = nextStreamRefresh(this.library.allItems(), this.library.nowPlayingId, now);
    if (!item || this.jobs.has(item.id)) return;
    this.refreshingStreams = true;
    const controller = new AbortController();
    this.refreshController = controller;
    try {
      const binary = await this.binaryOrNull();
      if (!binary || this.stopping || controller.signal.aborted) return;
      const cookiePath = this.library.cookies;
      const cookies = cookiePath && !cookiePath.startsWith('-') && fs.existsSync(cookiePath) ? cookiePath : undefined;
      const direct = await this.run(binary, streamArgs(item.sourceUrl, item.audioOnly, cookies), { signal: controller.signal });
      if (this.stopping || controller.signal.aborted || direct.code !== 0) return;
      const streamUrl = String(direct.stdout || '').split('\n').map((line) => line.trim()).find((line) => line.startsWith('http'));
      if (!streamUrl) return;
      const current = this.library.find(item.id)?.item;
      if (!current?.streamUrl) return;
      this.library.update(item.id, { streamUrl, streamAt: now });
    } catch {
      /* keep the address that is already playing */
    } finally {
      this.refreshingStreams = false;
      if (this.refreshController === controller) this.refreshController = null;
    }
  }
}

export const STREAM_REFRESH_MS = 3 * 60 * 60 * 1000;

export function nextStreamRefresh(items, nowPlayingId, now = Date.now()) {
  const due = items.filter((item) => item
    && item.kind === 'video'
    && item.sourceUrl
    && item.streamUrl
    && item.streamAt
    && now - item.streamAt >= STREAM_REFRESH_MS
    && item.download !== 'downloading');
  due.sort((a, b) => Number(b.id === nowPlayingId) - Number(a.id === nowPlayingId));
  return due[0] || null;
}

function itemDir(mediaDir, item) {
  const key = item.mediaKey || item.id;
  if (!/^[\w-]+$/.test(key)) throw new Error('Bad item.');
  const dir = path.join(mediaDir, key);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function extensionFrom(url, contentType) {
  try {
    const ext = path.extname(new URL(url).pathname).toLowerCase();
    if (ext === '.pdf' || ext === '.ppt' || ext === '.pptx' || ext === '.odp') return ext;
  } catch { /* a link without a path still has a type */ }
  if ((contentType || '').includes('pdf')) return '.pdf';
  return '.pptx';
}

function freeBytes(dir) {
  try {
    const stat = fs.statfsSync(dir);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

async function removeDir(mediaDir, key) {
  if (!/^[\w-]+$/.test(key)) return;
  const dir = path.join(mediaDir, key);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await fs.promises.rm(dir, { recursive: true, force: true });
      return;
    } catch {
      await sleep(300 * (attempt + 1));
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
