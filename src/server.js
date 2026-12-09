import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { MIN_FREE_BYTES, PORT } from './constants.js';
import { mediaType, resolveInside, sniffImage } from './files.js';
import { Ingest } from './ingest.js';
import { createId, httpError, Library } from './library.js';
import { friendlyHost, joinUrl, lanAddresses, prettyHost } from './network.js';
import { SCENES, presentScene } from './public/scenes.js';
import { kindFromFilename } from './text.js';
import { readUpload } from './upload.js';
import { convertTemperature, currentWeather, geocode, ipPlace, searchPlaces } from './weather.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, 'public');
const sceneDir = path.join(here, 'scenes');
const rootDir = path.join(here, '..');

const STATIC = {
  '/': 'phone.html',
  '/tv': 'tv.html',
  '/base.css': 'base.css',
  '/phone.css': 'phone.css',
  '/phone.js': 'phone.js',
  '/guest': 'guest.html',
  '/guest.js': 'guest.js',
  '/tv.css': 'tv.css',
  '/tv.js': 'tv.js',
  '/net.js': 'net.js',
  '/dom.js': 'dom.js',
  '/format.js': 'format.js',
  '/playback.js': 'playback.js',
  '/scenes.js': 'scenes.js',
  '/slides.js': 'slides.js',
  '/weather-kind.js': 'weather-kind.js',
  '/manifest.webmanifest': 'manifest.webmanifest',
};

export async function startServer(options = {}) {
  const dataDir = options.dataDir;
  const mediaDir = path.join(dataDir, 'media');
  const tmpDir = path.join(dataDir, 'tmp');
  fs.mkdirSync(mediaDir, { recursive: true });
  const library = options.library ?? new Library(path.join(dataDir, 'state.json'));
  const host = options.host ?? {};
  const trustLoopback = options.trustLoopback !== false;
  const fails = new Map();
  const clients = new Map();
  const savedSizes = new Map();
  const photoJobs = new Map();
  let photoQueue = Promise.resolve();
  let closing = false;
  let guestInvite = null;
  let localName = null;
  let engine = { status: library ? 'ready' : 'ready', detail: '' };
  let broadcast = () => {};
  const ingest = options.ingest ?? new Ingest({
    library,
    mediaDir,
    binDir: path.join(dataDir, 'bin'),
    onEngine: (next) => {
      engine = next;
      broadcast();
    },
  });

  function decorate(item) {
    const key = item.mediaKey;
    let size = null;
    if (item.sourceUrl && item.kind !== 'html' && item.download === 'done' && item.fileName) {
      const saved = savedSizes.get(key);
      if (saved?.name === item.fileName) size = saved.size;
      else {
        const file = resolveInside(mediaDir, key, item.fileName);
        try {
          size = file ? fs.statSync(file, { throwIfNoEntry: false })?.size ?? null : null;
        } catch { /* A missing or inaccessible copy has no known size. */ }
        if (size !== null) savedSizes.set(key, { name: item.fileName, size });
      }
    }
    return {
      ...item,
      ...(size === null ? {} : { fileSize: size }),
      fileUrl: item.fileName ? `/media/${key}/${item.fileName}` : null,
      ...(host.makePhotoThumbnail && item.kind === 'image' && item.fileName
        ? { photoThumbUrl: `/photo-thumb/${key}/${item.fileName}` } : {}),
      pageUrl: item.kind === 'html' ? (item.fileName ? `/pages/${key}/` : (item.sourceUrl || null)) : null,
      thumbUrl: item.thumbName ? `/media/${key}/${item.thumbName}` : null,
    };
  }

  function photoThumbnail(file) {
    if (!host.makePhotoThumbnail || closing) return file;
    const target = path.join(path.dirname(file), 'phone-thumb.jpg');
    const temporary = path.join(path.dirname(file), 'phone-thumb.tmp.jpg');
    const existing = photoJobs.get(target);
    if (existing) return existing;
    const render = photoQueue.then(async () => {
      try {
        if (closing || !fs.existsSync(file)) return file;
        const saved = fs.statSync(target, { throwIfNoEntry: false });
        if (saved && saved.mtimeMs >= fs.statSync(file).mtimeMs) return target;
        await host.makePhotoThumbnail(file, temporary);
        fs.renameSync(temporary, target);
        return target;
      } catch {
        return file;
      } finally {
        await fs.promises.rm(temporary, { force: true }).catch(() => {});
        photoJobs.delete(target);
      }
    });
    photoJobs.set(target, render);
    photoQueue = render;
    return render;
  }

  function listedPort() {
    return server.address()?.port || options.port || PORT;
  }

  function currentJoin() {
    const addresses = (options.addresses || lanAddresses)();
    return joinUrl(listedPort(), library.code, addresses[0] || null);
  }

  function canUseGuestInvite(req) {
    const token = bearer(req);
    return Boolean(guestInvite && guestInvite.expiresAt > Date.now() && /^[A-Za-z0-9_-]{32}$/.test(token) &&
      timingSafeEqual(Buffer.from(token), Buffer.from(guestInvite.token)));
  }

  function publicState() {
    const addresses = (options.addresses || lanAddresses)();
    const described = library.describe();
    return {
      ...described,
      items: described.items.map(decorate),
      screensavers: described.screensavers.map(decorate),
      uploads: described.uploads.map(decorate),
      downloads: described.downloads.map(decorate),
      schedule: described.schedule.map((slot) => ({ ...slot, item: slot.item ? decorate(slot.item) : null })),
      playlists: described.playlists.map((playlist) => ({ ...playlist, items: playlist.items.map(decorate) })),
      hostName: prettyHost(),
      addresses,
      joinUrl: joinUrl(listedPort(), described.code, addresses[0] || null),
      friendlyAddress: localName ? `${localName}:${listedPort()}` : null,
      engine: {
        ...engine,
        office: Boolean(ingest.soffice),
        ffmpeg: Boolean(ingest.ffmpeg),
      },
      fullscreen: host.isFullScreen?.() ?? false,
      diskLow: diskLow(),
      scenes: SCENES.map(presentScene),
    };
  }

  function diskLow() {
    const free = options.diskFree ? options.diskFree() : freeBytes(mediaDir);
    return Number.isFinite(free) && free < MIN_FREE_BYTES;
  }

  function eventFrame(name, data) {
    return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  function writeEvent(name, data) {
    const payload = eventFrame(name, data);
    for (const [client, request] of clients) {
      if (!allowed(request)) {
        clients.delete(client);
        client.end();
        continue;
      }
      try {
        client.write(payload);
      } catch {
        clients.delete(client);
      }
    }
  }

  broadcast = () => writeEvent('state', publicState());

  function progressBody() {
    const data = {
      position: library.position,
      duration: library.duration,
      slideIndex: library.slideIndex,
      playNonce: library.playNonce,
      nowPlayingId: library.nowPlayingId,
    };
    if (!library.downloading) return data;
    const downloads = [];
    for (const item of library.allItems()) {
      if (item.download === 'downloading') downloads.push({ id: item.id, progress: item.progress || 0 });
    }
    if (downloads.length) data.downloads = downloads;
    else library.downloading = false;
    return data;
  }

  library.on('change', broadcast);
  library.on('progress', () => writeEvent('progress', progressBody()));
  const forgetSavedSize = (key) => savedSizes.delete(key);
  library.on('media-drop', forgetSavedSize);
  const syncBlackout = (active) => host.setBlackout?.(active);
  library.on('blackout', syncBlackout);

  async function refreshWeather() {
    if (options.weather === false) return;
    try {
      let place = library.place;
      if (!place) {
        const found = await ipPlace(options.weatherFetch);
        if (found && !library.place) {
          library.setPlace(found);
        }
        place = library.place;
      }
      if (!place) return;
      const units = library.units;
      const weather = await currentWeather(place, units, options.weatherFetch);
      if (!weather || place !== library.place) return;
      if (units !== library.units) {
        weather.temp = convertTemperature(weather.temp, library.units);
      }
      const previous = library.weather;
      if (previous && Math.round(previous.temp) === Math.round(weather.temp) && previous.label === weather.label && Date.now() - (previous.at || 0) < 10 * 60 * 1000) return;
      library.setWeather(weather);
    } catch { /* the clock does not need the forecast */ }
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent || res.writableEnded) return;
      const status = error.status || 500;
      sendJson(res, status, { error: status === 500 ? 'Something went wrong.' : error.message });
    });
  });

  async function handle(req, res) {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = decodeURIComponent(url.pathname);
    if (req.method === 'GET' && (pathname === '/tv' || pathname === '/tv/') && !isLoopback(req)) {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }
    if (req.method === 'GET' && STATIC[pathname]) {
      return sendFile(res, path.join(publicDir, STATIC[pathname]), typeFor(STATIC[pathname]));
    }
    if (req.method === 'GET' && pathname === '/icon.svg') {
      return sendFile(res, path.join(rootDir, 'assets', 'icon.svg'), 'image/svg+xml');
    }
    if (req.method === 'GET' && (pathname === '/vendor/pdf.min.mjs' || pathname === '/vendor/pdf.worker.min.mjs')) {
      const file = vendorFile(path.basename(pathname));
      if (!file) return sendJson(res, 404, { error: 'Missing PDF viewer.' });
      return sendFile(res, file, 'text/javascript; charset=utf-8');
    }
    if (req.method === 'GET' && pathname === '/api/qr.svg') {
      if (!allowed(req)) return sendJson(res, 401, { error: 'Enter the code on the screen.' });
      const svg = await QRCode.toString(publicState().joinUrl, {
        type: 'svg',
        margin: 0,
        errorCorrectionLevel: 'M',
        color: { dark: '#1d1d1f', light: '#00000000' },
      });
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
      res.end(svg);
      return;
    }
    if (req.method === 'GET' && pathname === '/api/state') {
      if (!allowed(req)) return sendJson(res, 401, { error: 'Enter the code on the screen.' });
      return sendJson(res, 200, publicState());
    }
    if (req.method === 'GET' && pathname === '/api/events') {
      if (!allowed(req)) return sendJson(res, 401, { error: 'Enter the code on the screen.' });
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(eventFrame('state', publicState()));
      clients.set(res, req);
      const ping = setInterval(() => res.write(eventFrame('heartbeat', null)), 15000);
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(res);
      });
      return;
    }
    const photo = pathname.match(/^\/photo-thumb\/([\w-]+)\/(media\.[a-z0-9]+)$/i);
    if (req.method === 'GET' && photo) {
      if (!allowed(req)) return sendJson(res, 401, { error: 'Enter the code on the screen.' });
      const source = resolveInside(mediaDir, photo[1], photo[2]);
      if (!source || !mediaType(source).startsWith('image/') || !fs.existsSync(source)) {
        return sendJson(res, 404, { error: 'Missing picture.' });
      }
      const file = await photoThumbnail(source);
      if (res.destroyed) return;
      if (!fs.existsSync(file)) return sendJson(res, 404, { error: 'Missing picture.' });
      return sendRange(req, res, file, mediaType(file));
    }
    const media = pathname.match(/^\/media\/([\w-]+)\/([\w.-]+)$/);
    if (req.method === 'GET' && media) {
      if (!allowed(req)) return sendJson(res, 401, { error: 'Enter the code on the screen.' });
      const file = resolveInside(mediaDir, media[1], media[2]);
      if (!file || !fs.existsSync(file)) return sendJson(res, 404, { error: 'Missing file.' });
      return sendRange(req, res, file, mediaType(file));
    }
    const scene = resolveScene(pathname);
    if (req.method === 'GET' && scene) {
      return sendFile(res, scene, scene.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'text/html; charset=utf-8');
    }
    const page = pathname.match(/^\/pages\/([\w-]+)\/?$/);
    if (req.method === 'GET' && page) {
      const file = resolveInside(mediaDir, page[1], 'page.html');
      if (!file || !fs.existsSync(file)) return sendJson(res, 404, { error: 'Missing page.' });
      return sendFile(res, file, 'text/html; charset=utf-8');
    }
    if (req.method === 'POST' && pathname === '/api/pair') {
      const body = await readJson(req);
      const ip = req.socket.remoteAddress || 'unknown';
      const attempt = fails.get(ip) || { count: 0, until: 0 };
      if (attempt.until > Date.now()) return sendJson(res, 429, { error: 'Too many tries. Wait a minute.' });
      const token = library.pair(String(body.code || ''));
      if (!token) {
        attempt.count += 1;
        if (attempt.count >= 8) {
          attempt.until = Date.now() + (options.lockoutMs ?? 60_000);
          attempt.count = 0;
        }
        fails.set(ip, attempt);
        return sendJson(res, 401, { error: "That code isn't right." });
      }
      fails.delete(ip);
      return sendJson(res, 200, { token });
    }
    if ((req.method === 'GET' && pathname === '/api/guest') ||
        (req.method === 'POST' && pathname === '/api/guest/queue')) {
      if (!canUseGuestInvite(req)) return sendJson(res, 401, { error: 'This invitation has ended. Ask for a new Guest QR.' });
      if (req.method === 'GET') return sendJson(res, 200, { hostName: prettyHost() });
      const { url: guestLink } = await readJson(req);
      if (!canUseGuestInvite(req)) return sendJson(res, 401, { error: 'This invitation has ended. Ask for a new Guest QR.' });
      const source = typeof guestLink === 'string' && URL.canParse(guestLink) ? new URL(guestLink) : null;
      if (!source || !['http:', 'https:'].includes(source.protocol) || source.username || source.password) {
        return sendJson(res, 400, { error: 'Paste a valid web link.' });
      }
      const result = library.addLink({ url: source.href, guestQueued: true });
      return sendJson(res, 200, { duplicate: result.duplicate });
    }
    if (!allowed(req)) return sendJson(res, 401, { error: 'Enter the code on the screen.' });
    if (req.method === 'POST' && pathname === '/api/guest/invite') {
      if (!guestInvite || guestInvite.expiresAt <= Date.now()) {
        guestInvite = { token: randomBytes(24).toString('base64url'), expiresAt: Date.now() + 60 * 60_000 };
      }
      const invite = guestInvite;
      const target = new URL(currentJoin());
      const hostname = urlForHost(req.headers.host);
      if (hostname === localName || (options.addresses || lanAddresses)().includes(hostname)) target.hostname = hostname;
      target.pathname = '/guest';
      target.search = '';
      target.hash = invite.token;
      const qr = await QRCode.toDataURL(target.href, { width: 320, margin: 4, errorCorrectionLevel: 'M' });
      if (invite !== guestInvite) throw httpError('The guest invitation ended. Try again.', 409);
      return sendJson(res, 200, { qr, url: target.href, expiresAt: invite.expiresAt });
    }
    if (req.method === 'POST' && pathname === '/api/guest/end') {
      guestInvite = null;
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/session/reset') {
      const hostName = urlForHost(req.headers.host);
      if (!trustLoopback || !isLoopback(req) || !['127.0.0.1', 'localhost', '[::1]'].includes(hostName)) {
        return sendJson(res, 403, { error: 'Reset pairing from the Hearth screen.' });
      }
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
        return sendJson(res, 415, { error: 'Expected a JSON request.' });
      }
      fails.clear();
      guestInvite = null;
      library.resetPairing();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/queue') {
      const body = await readJson(req);
      const result = library.addLink({
        playlistId: body.playlistId || null,
        url: body.url,
        kind: body.kind || 'auto',
        playlist: Boolean(body.playlist),
        screensaver: body.screensaver === true,
      });
      return sendJson(res, 200, { duplicate: result.duplicate, id: result.item.id, title: result.item.title });
    }
    if (req.method === 'POST' && pathname === '/api/library/link') {
      const body = await readJson(req);
      const result = library.addLibraryLink({
        url: body.url, playlist: Boolean(body.playlist), downloadOnly: body.downloadOnly === true,
      });
      return sendJson(res, 200, { duplicate: result.duplicate, id: result.item.id, title: result.item.title });
    }
    if (req.method === 'POST' && pathname === '/api/queue/next') {
      const result = library.queueNext((await readJson(req)).id);
      return sendJson(res, 200, { duplicate: result.duplicate, id: result.item.id });
    }
    if (req.method === 'POST' && pathname === '/api/queue/playlist-next') {
      const result = library.queuePlaylistNext((await readJson(req)).playlistId);
      return sendJson(res, 200, { count: result.count });
    }
    if (req.method === 'POST' && pathname === '/api/screensaver') {
      const body = await readJson(req);
      library.setSaverPick(body.playlistId || null, body.pick ?? null);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/upload') {
      const uploaded = await receiveUpload(req);
      return sendJson(res, 200, { id: uploaded.id, title: uploaded.title });
    }
    if (req.method === 'POST' && pathname === '/api/play') {
      const body = await readJson(req);
      if (library.find(body.id)?.list.id !== library.screenId) library.takeManualControl();
      library.play(body.id, { requested: true });
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/items/remove') {
      library.remove((await readJson(req)).id);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/scenes/use') {
      const body = await readJson(req);
      const result = library.addBuiltin(body.id, body.playlistId);
      return sendJson(res, 200, { id: result.item.id, duplicate: result.duplicate });
    }
    if (req.method === 'POST' && pathname === '/api/library/add') {
      const body = await readJson(req);
      const result = library.addLibraryItem(body.id, body.playlistId || null, body.screensaver === true);
      return sendJson(res, 200, { id: result.item.id, duplicate: result.duplicate });
    }
    if (req.method === 'POST' && pathname === '/api/items/next') {
      library.bringNext((await readJson(req)).id);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/items/move') {
      const body = await readJson(req);
      library.move(body.id, Number(body.dir) || 0);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/items/retry') {
      library.retry((await readJson(req)).id);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/downloads/cancel') {
      library.cancelDownload((await readJson(req)).id);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/downloads/retry') {
      library.retryDownload((await readJson(req)).id);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/items/patch') {
      const body = await readJson(req);
      library.patchItem(body.id, body);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/queue/clear') {
      library.clearQueue();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/playlists') {
      const playlist = library.createPlaylist((await readJson(req)).name);
      return sendJson(res, 200, { id: playlist.id, name: playlist.name });
    }
    if (req.method === 'POST' && pathname === '/api/playlists/rename') {
      const body = await readJson(req);
      library.renamePlaylist(body.id, body.name);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/playlists/delete') {
      library.deletePlaylist((await readJson(req)).id);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/playlists/save') {
      const playlist = library.saveQueueAs((await readJson(req)).name);
      return sendJson(res, 200, { id: playlist.id });
    }
    if (req.method === 'POST' && pathname === '/api/screen') {
      const body = await readJson(req);
      library.takeManualControl();
      if (body.playlistId) library.runPlaylist(body.playlistId);
      else library.showQueue();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/queue/playlist') {
      library.appendQueuePlaylist((await readJson(req)).playlistId);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/queue/entry') {
      const { id, action, targetId, placement, token } = await readJson(req);
      if (action === 'remove-with-undo') return sendJson(res, 200, library.removeQueueEntryWithUndo(id));
      if (action === 'remove') library.removeQueueGroup(id);
      else if (action === 'undo') library.undoQueueRemoval(token);
      else if (action === 'up' || action === 'down') library.moveQueueEntry(id, action === 'up' ? -1 : 1);
      else if (action === 'place') library.placeQueueEntry(id, targetId, placement);
      else throw httpError('Unknown queue action.', 400);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/schedule') {
      library.saveSchedule(await readJson(req));
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/schedule/remove') {
      library.removeSchedule((await readJson(req)).id);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/transport') {
      const body = await readJson(req);
      library.transport(body.action, body);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/presenter') {
      const body = await readJson(req);
      library.present(body.action, body);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/places/search') {
      const body = await readJson(req);
      const query = typeof body.query === 'string' ? body.query.trim().slice(0, 100) : '';
      try {
        const places = await searchPlaces(query, options.weatherFetch);
        return sendJson(res, 200, { places });
      } catch {
        throw httpError('City search is unavailable. Try again.', 502);
      }
    }
    if (req.method === 'POST' && pathname === '/api/quiet-hours/wake') {
      library.wakeFromBlackout();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/settings') {
      const body = await readJson(req);
      const before = library.openAtLogin;
      const previousUnits = library.units;
      library.setSettings(body);
      if ('place' in body) {
        library.setPlace(body.place);
        void refreshWeather();
      } else if (typeof body.placeName === 'string') {
        const name = body.placeName.trim();
        if (!name) library.setPlace(null);
        else {
          const place = await geocode(name, options.weatherFetch);
          if (!place) throw httpError("Couldn't find that place.", 400);
          library.setPlace(place);
        }
        void refreshWeather();
      } else if (library.units !== previousUnits) void refreshWeather();
      if (library.openAtLogin !== before || typeof body.openAtLogin === 'boolean') host.setOpenAtLogin?.(library.openAtLogin);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/engine/reinstall') {
      await ingest.reinstall?.();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/session/forget') {
      const token = bearer(req);
      if (token) library.revoke(token);
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/window') {
      host.setFullScreen?.(Boolean((await readJson(req)).fullscreen));
      broadcast();
      return sendJson(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/quit') {
      await readJson(req);
      res.setHeader('Connection', 'close');
      res.once('finish', () => host.quit?.());
      return sendJson(res, 200, { ok: true });
    }
    sendJson(res, 404, { error: 'Not found.' });
  }

  function allowed(req) {
    if (trustLoopback && isLoopback(req)) return true;
    const query = new URL(req.url || '/', 'http://localhost').searchParams.get('token') || '';
    return library.hasToken(bearer(req) || query);
  }

  async function receiveUpload(req) {
    const { fields, file } = await readUpload(req, tmpDir);
    if (!file) throw httpError('Choose a file.', 400);
    const kind = kindFromFilename(file.filename);
    if (!kind) {
      fs.rmSync(file.dest, { force: true });
      throw httpError("Use a video, picture, HTML page, PDF, or PowerPoint file.", 400);
    }
    const id = createId();
    const dir = path.join(mediaDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const ext = path.extname(file.filename).toLowerCase();
    let fileName = null;
    let sourceFile = null;
    let status = 'ready';
    let download = 'done';
    if (kind === 'slides' && ext !== '.pdf') {
      sourceFile = `source${ext || '.pptx'}`;
      fs.renameSync(file.dest, path.join(dir, sourceFile));
      status = 'queued';
      download = 'pending';
    } else if (kind === 'slides') {
      fileName = 'deck.pdf';
      fs.renameSync(file.dest, path.join(dir, fileName));
    } else if (kind === 'html') {
      fileName = 'page.html';
      fs.renameSync(file.dest, path.join(dir, fileName));
    } else if (kind === 'image') {
      const sniffed = sniffImage(fs.readFileSync(file.dest));
      if (!sniffed) {
        fs.rmSync(file.dest, { force: true });
        throw httpError("That picture isn't one Hearth can show.", 400);
      }
      fileName = `media.${sniffed[0].split('.').pop()}`;
      fs.renameSync(file.dest, path.join(dir, fileName));
    } else {
      fileName = `media${ext || '.mp4'}`;
      if (!/^(media)\.[a-z0-9]{1,8}$/i.test(fileName)) fileName = 'media.mp4';
      fs.renameSync(file.dest, path.join(dir, fileName));
    }
    const title = path.basename(file.filename, ext) || 'Untitled';
    try {
      return library.addUpload(fields.playlistId || null, {
        id,
        mediaKey: id,
        kind,
        title,
        fileName,
        sourceFile,
        status,
        download,
        hold: kind === 'html',
        screensaver: fields.screensaver === 'true',
      }, fields.libraryOnly === 'true');
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    }
  }

  if (!options.ingest) ingest.start();
  const weatherTimer = setInterval(() => { void refreshWeather(); }, 15 * 60 * 1000);
  weatherTimer.unref?.();
  void refreshWeather();
  const flexible = options.flexible !== false && options.port == null;
  const bound = await listen(server, options.port ?? PORT, flexible);
  library.expireQueueRemovals();
  library.tickSchedule();
  const scheduleTimer = setInterval(() => {
    library.expireQueueRemovals();
    library.tickSchedule();
  }, 1000);
  scheduleTimer.unref?.();
  let resolvingName = false;
  async function refreshLocalName() {
    if (resolvingName) return;
    resolvingName = true;
    try {
      const name = await friendlyHost((options.addresses || lanAddresses)());
      if (name !== localName) {
        localName = name;
        broadcast();
      }
    } finally {
      resolvingName = false;
    }
  }
  void refreshLocalName();
  const nameTimer = setInterval(() => { void refreshLocalName(); }, 30000);
  nameTimer.unref?.();
  let lastJoin = currentJoin();
  const addressTimer = setInterval(() => {
    const next = currentJoin();
    if (next !== lastJoin) {
      lastJoin = next;
      broadcast();
      void refreshLocalName();
    }
  }, 5000);
  addressTimer.unref?.();

  async function close() {
    closing = true;
    clearInterval(weatherTimer);
    clearInterval(addressTimer);
    clearInterval(nameTimer);
    clearInterval(scheduleTimer);
    ingest.stop?.();
    await library.flush();
    for (const client of clients.keys()) client.end();
    clients.clear();
    library.removeAllListeners('change');
    library.removeAllListeners('progress');
    library.off('blackout', syncBlackout);
    library.off('media-drop', forgetSavedSize);
    await new Promise((resolve) => {
      // A phone or video player may still be reading a long response.
      // Give replies time to finish, then disconnect any remaining clients.
      const deadline = setTimeout(() => server.closeAllConnections(), 750);
      server.close(() => {
        clearTimeout(deadline);
        resolve();
      });
    });
  }

  return { server, library, ingest, port: bound, close, publicState, broadcast };
}

function vendorFile(name) {
  const root = path.join(rootDir, 'node_modules', 'pdfjs-dist');
  const aliases = {
    'pdf.min.mjs': ['pdf.min.mjs', 'pdf.mjs'],
    'pdf.worker.min.mjs': ['pdf.worker.min.mjs', 'pdf.worker.mjs'],
  };
  const names = aliases[name] || [name];
  const folders = ['build', path.join('legacy', 'build'), 'dist'];
  for (const folder of folders) {
    for (const fileName of names) {
      const candidate = path.join(root, folder, fileName);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function bearer(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : '';
}

function isLoopback(req) {
  const ip = req.socket.remoteAddress || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function urlForHost(host) {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return '';
  }
}

function listen(server, start, flexible) {
  return new Promise((resolve, reject) => {
    const tryPort = (port, hops) => {
      const onError = (error) => {
        server.removeListener('error', onError);
        if (error.code === 'EADDRINUSE' && flexible && hops < 20) tryPort(port + 1, hops + 1);
        else reject(error);
      };
      server.once('error', onError);
      server.listen(port, '0.0.0.0', () => {
        server.removeListener('error', onError);
        resolve(server.address().port);
      });
    };
    tryPort(start, 0);
  });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 100_000) {
        reject(httpError('That request is too large.', 413));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(httpError('Bad request.', 400));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

function sendFile(res, file, type) {
  if (!fs.existsSync(file)) {
    sendJson(res, 404, { error: 'Missing file.' });
    return;
  }
  const stat = fs.statSync(file);
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(file).pipe(res);
}

function sendRange(req, res, file, type) {
  const stat = fs.statSync(file);
  const range = req.headers.range;
  if (!range) {
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600',
    });
    pipeline(fs.createReadStream(file), res, () => {});
    return;
  }
  const [startText, endText] = range.replace(/bytes=/, '').split('-');
  let start = Number.parseInt(startText, 10);
  let end = endText ? Number.parseInt(endText, 10) : stat.size - 1;
  if (!Number.isFinite(start) || start < 0 || start >= stat.size) {
    res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
    res.end();
    return;
  }
  end = Math.min(end, stat.size - 1);
  res.writeHead(206, {
    'Content-Type': type,
    'Content-Range': `bytes ${start}-${end}/${stat.size}`,
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
  });
  pipeline(fs.createReadStream(file, { start, end }), res, () => {});
}

function resolveScene(pathname) {
  if (!pathname.startsWith('/scenes/')) return null;
  const relative = pathname.slice('/scenes/'.length);
  if (!relative || relative.endsWith('/')) return null;
  const root = path.resolve(sceneDir);
  const file = path.resolve(root, relative);
  if (file !== root && !file.startsWith(`${root}${path.sep}`)) return null;
  if (!/^[\w.-]+$/.test(path.basename(file)) || !/\.(?:html|js)$/i.test(file)) return null;
  if (!fs.existsSync(file)) return null;
  return file;
}

function freeBytes(dir) {
  try {
    const stat = fs.statfsSync(dir);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

function typeFor(name) {
  if (name.endsWith('.html')) return 'text/html; charset=utf-8';
  if (name.endsWith('.css')) return 'text/css; charset=utf-8';
  if (name.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (name.endsWith('.webmanifest')) return 'application/manifest+json';
  return 'application/octet-stream';
}
