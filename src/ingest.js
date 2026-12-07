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
    this.thumbnails = new Map();
    this.removedMedia = new Set();
    this.binDir = options.binDir || null;
    this.fetchBinary = options.fetchBinary || null;
    this.binary = options.binary || null;
    this.refreshingStreams = false;
    this.refreshController = null;
    this.replacing = false;
    this.engineBrokenUntil = 0;
    this.engineDelay = 2000;
    this.stopping = false;
    this.library.on('removed', (id) => this.abort(id));
    this.library.on('media-drop', (key) => {
      this.thumbnails.delete(key);
      if ([...this.jobs.values()].some(({ item }) => item.mediaKey === key)) this.removedMedia.add(key);
      else void removeDir(this.mediaDir, key);
    });
    this.library.on('download-canceled', (key) => this.cancelDownload(key));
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
    if (this.stopping) return;
    if (Date.now() >= this.engineBrokenUntil) {
      if (!this.jobs.has('prepare')) {
        const saving = this.jobs.get('save')?.item;
        const item = this.library.nextWork((entry) => entry.mediaKey !== saving?.mediaKey && needsVideoPreparation(entry));
        if (item) this.startJob('prepare', item, (signal) => this.prepareVideo(item, signal));
      }
      if (!this.jobs.has('save')) {
        const preparing = this.jobs.get('prepare')?.item;
        const item = this.library.nextWork((entry) => entry.mediaKey !== preparing?.mediaKey && needsSaving(entry));
        if (item) this.startJob('save', item, (signal) => this.saveItem(item, signal));
      }
    }
    if (!this.jobs.has('thumbnail') && this.thumbnails.size) {
      const [key, { item, url }] = this.thumbnails.entries().next().value;
      this.thumbnails.delete(key);
      this.startJob('thumbnail', item, async (signal) => {
        const thumbName = await this.saveThumb(item, url, signal);
        if (thumbName && !signal.aborted) this.library.update(item.id, { thumbName });
      });
    }
  }

  abort(id) {
    for (const job of this.jobs.values()) {
      if (job.item.id === id) job.controller.abort();
    }
  }

  cancelDownload(key) {
    const job = this.jobs.get('save');
    if (job?.item.mediaKey !== key) return;
    job.canceled = true;
    job.controller.abort();
  }

  startJob(lane, item, run) {
    const controller = new AbortController();
    const job = { item, controller, canceled: false };
    this.jobs.set(lane, job);
    void this.runJob(lane, job, run);
  }

  async runJob(lane, job, run) {
    const { item, controller: { signal } } = job;
    try {
      await run(signal);
    } catch (error) {
      if (this.stopping || signal.aborted) return;
      if (lane !== 'thumbnail') await this.handleFailure(lane, item, error);
    } finally {
      if (job.canceled && item.kind === 'video') clearPartialVideo(this.mediaDir, item);
      this.jobs.delete(lane);
      if (this.removedMedia.has(item.mediaKey) &&
          ![...this.jobs.values()].some(({ item: entry }) => entry.mediaKey === item.mediaKey)) {
        this.removedMedia.delete(item.mediaKey);
        void removeDir(this.mediaDir, item.mediaKey);
      }
      this.kick();
    }
  }

  async handleFailure(lane, item, error) {
    const detail = humanize(error.message || error);
    if (lane === 'save' && item.kind === 'video') {
      this.library.update(item.id, {
        status: item.streamUrl ? 'ready' : 'failed',
        download: 'failed',
        progress: 0,
        error: item.streamUrl ? null : detail,
        downloadError: detail,
      });
      return;
    }
    const attempts = (item.attempts || 0) + 1;
    const canceled = item.download === 'canceled';
    if (attempts < 2) {
      this.library.update(item.id, { attempts, status: 'queued', download: canceled ? 'canceled' : 'pending', error: null });
      await sleep(1000);
      return;
    }
    this.library.update(item.id, { attempts, status: 'failed', download: canceled ? 'canceled' : 'failed', error: detail });
  }

  cookies() {
    const file = this.library.cookies;
    return file && !file.startsWith('-') && fs.existsSync(file) ? file : undefined;
  }

  async prepareVideo(item, signal) {
    const binary = await this.binaryOrNull();
    if (!binary || signal.aborted) return;
    const cookies = this.cookies();
    if (item.forcePlaylist || wantsPlaylist(item.sourceUrl)) {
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
    this.library.update(item.id, { status: 'resolving', error: null });
    const meta = await this.run(binary, metaArgs(item.sourceUrl, cookies), { signal });
    if (signal.aborted) return;
    if (meta.code !== 0) throw new Error(meta.stderr || 'That link did not open.');
    const data = parseJson(meta.stdout);
    const audioOnly = !data.vcodec || data.vcodec === 'none';
    const direct = await this.run(binary, streamArgs(item.sourceUrl, audioOnly, cookies), { signal });
    if (signal.aborted) return;
    const streamUrl = direct.code === 0
      ? direct.stdout.split('\n').map((line) => line.trim()).find((line) => line.startsWith('http')) || null
      : null;
    this.library.update(item.id, {
      status: 'ready',
      title: data.title || item.title,
      author: data.artist || data.uploader || data.channel || '',
      duration: Number(data.duration) || null,
      audioOnly,
      streamUrl,
      streamAt: streamUrl ? Date.now() : null,
      error: null,
    });
    if (data.thumbnail && !item.thumbName) this.thumbnails.set(item.mediaKey, { item, url: data.thumbnail });
  }

  async saveItem(item, signal) {
    if (item.kind === 'video') {
      const binary = await this.binaryOrNull();
      if (!binary || signal.aborted) return;
      this.library.update(item.id, { download: 'downloading' });
      await this.downloadVideo(item, binary, signal, this.cookies());
      return;
    }
    if (item.sourceUrl) this.library.update(item.id, { download: 'downloading' });
    if (item.kind === 'image') await this.fetchImage(item, signal);
    else if (item.kind === 'slides') await this.slides(item, signal);
  }

  async downloadVideo(item, binary, signal, cookies) {
    const dir = itemDir(this.mediaDir, item);
    const free = freeBytes(dir);
    if (free < MIN_FREE_BYTES) {
      throw new Error('Not enough free space to save this video.');
    }
    const output = path.join(dir, 'media.%(ext)s');
    const result = await this.run(binary, downloadArgs(item.sourceUrl, output, { ffmpeg: this.ffmpeg, cookies, audioOnly: item.audioOnly }), {
      signal,
      onStdout: (line) => {
        if (signal.aborted) return;
        const progress = parseProgress(line);
        if (progress != null) this.library.setProgress(item.id, progress);
      },
    });
    if (signal.aborted) return;
    if (result.code !== 0) throw new Error(result.stderr || 'The download stopped.');
    const fileName = fs.readdirSync(dir).find((name) => /^media\.[a-z0-9]+$/i.test(name) && !name.endsWith('.part'));
    if (!fileName) throw new Error('The file never arrived.');
    this.library.update(item.id, { download: 'done', progress: 1, fileName, status: 'ready', error: null, downloadError: null });
  }

  async fetchImage(item, signal) {
    if (item.download === 'done' && item.fileName) {
      this.library.update(item.id, { status: 'ready', error: null });
      return;
    }
    const response = await this.fetchImpl(item.sourceUrl, { signal });
    if (!response.ok) throw new Error(`The picture didn't download (${response.status}).`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (signal.aborted) return;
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
      if (signal.aborted) return;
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

  async saveThumb(item, url, signal) {
    try {
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
      const response = await this.fetchImpl(url, { signal: timeout });
      if (!response.ok) return null;
      const buffer = Buffer.from(await response.arrayBuffer());
      if (timeout.aborted || !this.library.find(item.id)) return null;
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
    if (!item || [...this.jobs.values()].some(({ item: entry }) => entry.mediaKey === item.mediaKey)) return;
    this.refreshingStreams = true;
    const controller = new AbortController();
    this.refreshController = controller;
    try {
      const binary = await this.binaryOrNull();
      if (!binary || this.stopping || controller.signal.aborted) return;
      const direct = await this.run(binary, streamArgs(item.sourceUrl, item.audioOnly, this.cookies()), { signal: controller.signal });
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

function needsVideoPreparation(item) {
  return item.kind === 'video' && Boolean(item.sourceUrl) &&
    (item.status === 'queued' || item.status === 'resolving');
}

function needsSaving(item) {
  if (item.status === 'failed' || !['pending', 'downloading'].includes(item.download)) return false;
  if (item.kind === 'video') return Boolean(item.sourceUrl) && item.status === 'ready';
  return item.kind === 'image' || item.kind === 'slides';
}

function clearPartialVideo(mediaDir, item) {
  if (!/^[\w-]+$/.test(item.mediaKey)) return;
  const dir = path.join(mediaDir, item.mediaKey);
  try {
    for (const entry of fs.readdirSync(dir)) {
      if (entry.startsWith('media.') && entry !== item.fileName) fs.rmSync(path.join(dir, entry), { force: true });
    }
  } catch { /* A partial copy can be cleaned up when the media is removed. */ }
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
