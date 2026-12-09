import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { MAX_ITEMS, MAX_LISTS, MAX_PLAYLIST } from './constants.js';
import { SCENE_SECONDS, sceneById, sceneUrl } from './public/scenes.js';
import { canonicalUrl, classifyUrl, isAudioFilename, placeholderTitle } from './text.js';
import { convertTemperature } from './weather.js';
import { overlaps, scheduleMinute, scheduleOccurrence } from './schedule.js';

const STREAM_TTL = 4 * 60 * 60 * 1000;
const GLOBAL_SCREENSAVERS = 'global-screensavers';
const UPLOADS = 'uploads';
const DOWNLOADS = 'downloads';
const QUEUE_UNDO_MS = 10_000;

function copyMedia(item, screensaver = false) {
  return blankItem({ ...item, id: createId(), mediaKey: item.mediaKey, screensaver,
    guestQueued: false, queueGroupId: null, queuePlaylistId: null, queuePlaylistName: null, addedAt: Date.now() });
}

function collectMedia(items, include) {
  const unique = new Map();
  for (const item of items) {
    if (include(item) && !unique.has(item.mediaKey)) unique.set(item.mediaKey, copyMedia(item));
  }
  return [...unique.values()];
}

function isDownload(item) {
  return item.kind === 'video' && item.sourceUrl && item.download === 'done' && item.fileName;
}

export function createId() {
  return crypto.randomBytes(6).toString('base64url');
}

export function createCode() {
  return String(crypto.randomInt(0, 10000)).padStart(4, '0');
}

export function isPlayable(item) {
  if (!item || item.status === 'failed') return false;
  if (item.kind === 'html') return item.status === 'ready';
  if (item.kind === 'image' || item.kind === 'slides') return item.download === 'done' && Boolean(item.fileName);
  return Boolean((item.download === 'done' && item.fileName) || item.streamUrl);
}

function cleanName(name) {
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
}

function canQueue(item) {
  return !item.screensaver && item.status !== 'failed';
}

function validSeconds(value, max) {
  return Number.isFinite(value) && value >= 1 && value <= max;
}

function validSlideNumber(value) {
  return Number.isInteger(value) && value >= 1 && value <= 10000;
}

export function blankItem(fields = {}) {
  const id = fields.id || createId();
  const kind = fields.kind || 'video';
  return {
    id,
    mediaKey: fields.mediaKey || id,
    kind,
    sourceUrl: fields.sourceUrl || '',
    title: fields.title || 'Untitled',
    customTitle: Boolean(fields.customTitle),
    author: fields.author || '',
    duration: fields.duration ?? null,
    pageSeconds: Number(fields.pageSeconds) || (kind === 'slides' ? 8 : kind === 'image' ? 12 : 30),
    playSeconds: kind === 'video' && validSeconds(fields.playSeconds, 86400) ? fields.playSeconds : null,
    slideSeconds: kind === 'slides' ? Object.fromEntries(
      Object.entries(fields.slideSeconds || {}).filter(([page, seconds]) => validSlideNumber(Number(page)) && validSeconds(seconds, 3600)),
    ) : null,
    hold: kind === 'html' ? fields.hold !== false : Boolean(fields.hold),
    forcePlaylist: Boolean(fields.forcePlaylist),
    status: fields.status || 'queued',
    download: fields.download || 'pending',
    progress: Number(fields.progress) || 0,
    error: fields.error || null,
    downloadError: fields.downloadError || null,
    fileName: fields.fileName || null,
    sourceFile: fields.sourceFile || null,
    thumbName: fields.thumbName || null,
    audioOnly: kind === 'video' && (Boolean(fields.audioOnly) || isAudioFilename(fields.fileName)),
    playAsAudio: kind === 'video' && Boolean(fields.playAsAudio),
    repeat: kind === 'video' && Boolean(fields.repeat),
    queueGroupId: fields.queueGroupId || null,
    queuePlaylistId: fields.queuePlaylistId || null,
    queuePlaylistName: fields.queuePlaylistName || null,
    guestQueued: Boolean(fields.guestQueued),
    screensaver: Boolean(fields.screensaver),
    streamUrl: fields.streamUrl || null,
    streamAt: fields.streamAt || null,
    attempts: Number(fields.attempts) || 0,
    addedAt: fields.addedAt || Date.now(),
  };
}

export class Library extends EventEmitter {
  constructor(file) {
    super();
    this.file = file;
    this.playlists = [];
    this.items = [];
    this.queueRemovals = [];
    this.screensavers = [];
    this.uploads = [];
    this.downloads = [];
    this.schedule = [];
    this.scheduleWindow = null;
    this.scheduleOwnsPlayback = false;
    this.quietHours = null;
    this.quietHoursOverride = null;
    this.blackoutActive = false;
    this.tokens = [];
    this.code = createCode();
    this.loop = true;
    this.openAtLogin = true;
    this.volume = 0.7;
    this.units = 'c';
    this.cookies = '';
    this.wifiName = '';
    this.place = null;
    this.weather = null;
    this.saverPick = null;
    this.screenId = null;
    this.nowPlayingId = null;
    this.requestedPlayId = null;
    this.paused = true;
    this.holdClock = true;
    this.showClock = false;
    this.position = 0;
    this.duration = 0;
    this.slideIndex = 0;
    this.slideCount = 0;
    this.slideCountFor = null;
    this.slideAutoAdvance = true;
    this.slideRevision = 0;
    this.seekNonce = 0;
    this.seekTo = 0;
    this.playNonce = 0;
    this.seekedAt = 0;
    this.persistedAt = 0;
    this.downloading = false;
    this.dirty = false;
    this.persisting = null;
    this.load();
  }

  load() {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        try {
          fs.copyFileSync(this.file, `${this.file}.bak`);
        } catch { /* keep going with a fresh room */ }
      }
    }
    if (!raw || typeof raw !== 'object') {
      this.changed();
      return;
    }
    if (/^\d{4}$/.test(raw.code)) this.code = raw.code;
    this.loop = raw.loop !== false;
    this.openAtLogin = raw.openAtLogin !== false;
    this.volume = clampVolume(raw.volume);
    this.units = raw.units === 'f' ? 'f' : 'c';
    this.cookies = typeof raw.cookies === 'string' ? raw.cookies : '';
    this.wifiName = typeof raw.wifiName === 'string' ? raw.wifiName : '';
    this.place = validPlace(raw.place);
    this.weather = validWeather(raw.weather);
    this.saverPick = revivePick(raw.saverPick);
    this.screenId = typeof raw.screenId === 'string' ? raw.screenId : null;
    this.nowPlayingId = typeof raw.nowPlayingId === 'string' ? raw.nowPlayingId : null;
    this.paused = raw.paused !== false;
    this.holdClock = typeof raw.holdClock === 'boolean' ? raw.holdClock : !this.nowPlayingId;
    this.showClock = raw.showClock === true;
    this.position = Number(raw.position) || 0;
    this.duration = Number(raw.duration) || 0;
    this.slideIndex = Number(raw.slideIndex) || 0;
    this.slideAutoAdvance = raw.slideAutoAdvance !== false;
    this.playNonce = Number(raw.playNonce) || 0;
    this.seekNonce = Number(raw.seekNonce) || 0;
    this.items = reviveList(raw.items);
    this.queueRemovals = (Array.isArray(raw.queueRemovals) ? raw.queueRemovals : [])
      .filter((removal) => removal && typeof removal.token === 'string' &&
        Number.isFinite(removal.expiresAt) && Number.isInteger(removal.index) && removal.index >= 0)
      .map((removal) => ({ ...removal, items: reviveList(removal.items) }))
      .filter(({ items }) => items.length);
    this.screensavers = reviveList(raw.screensavers).map((item) => ({ ...item, screensaver: true }));
    this.playlists = Array.isArray(raw.playlists) ? raw.playlists.slice(0, MAX_LISTS).map(revivePlaylist).filter(Boolean) : [];
    const existing = this.allItems();
    this.uploads = Array.isArray(raw.uploads) ? reviveList(raw.uploads, Infinity)
      : collectMedia(existing, (item) => !item.sourceUrl && (item.fileName || item.sourceFile));
    this.downloads = Array.isArray(raw.downloads) ? reviveList(raw.downloads, Infinity) : collectMedia(existing, isDownload);
    this.schedule = Array.isArray(raw.schedule) ? raw.schedule.slice(0, MAX_ITEMS).filter((slot) =>
      slot && typeof slot.id === 'string' && scheduleMinute(slot.start) !== null &&
      scheduleMinute(slot.end) !== null && slot.start !== slot.end)
      .map((slot) => ({ ...slot, item: reviveItem(slot.item) })) : [];
    this.scheduleWindow = typeof raw.scheduleWindow === 'string' ? raw.scheduleWindow : null;
    this.scheduleOwnsPlayback = Boolean(raw.scheduleOwnsPlayback);
    this.quietHours = validQuietHours(raw.quietHours);
    this.quietHoursOverride = this.quietHours && typeof raw.quietHoursOverride === 'string' ? raw.quietHoursOverride : null;
    this.tokens = Array.isArray(raw.tokens) ? raw.tokens.filter((entry) => entry && typeof entry.token === 'string').slice(-24) : [];
    if (this.screenId && !this.playlists.some(({ id }) => id === this.screenId) &&
      !this.schedule.some(({ id, item }) => item && id === this.screenId)) this.screenId = null;
    if (this.nowPlayingId && !this.find(this.nowPlayingId)) this.nowPlayingId = null;
    if (!Array.isArray(raw.uploads) || !Array.isArray(raw.downloads)) this.persist();
  }

  toJSON() {
    return {
      version: 1,
      code: this.code,
      loop: this.loop,
      openAtLogin: this.openAtLogin,
      volume: this.volume,
      units: this.units,
      cookies: this.cookies,
      wifiName: this.wifiName,
      place: this.place,
      weather: this.weather,
      saverPick: this.saverPick,
      screenId: this.screenId,
      nowPlayingId: this.nowPlayingId,
      paused: this.paused,
      holdClock: this.holdClock,
      showClock: this.showClock,
      position: this.position,
      duration: this.duration,
      slideIndex: this.slideIndex,
      slideAutoAdvance: this.slideAutoAdvance,
      playNonce: this.playNonce,
      seekNonce: this.seekNonce,
      items: this.items,
      queueRemovals: this.queueRemovals,
      screensavers: this.screensavers,
      uploads: this.uploads,
      downloads: this.downloads,
      schedule: this.schedule,
      scheduleWindow: this.scheduleWindow,
      scheduleOwnsPlayback: this.scheduleOwnsPlayback,
      quietHours: this.quietHours,
      quietHoursOverride: this.quietHoursOverride,
      playlists: this.playlists,
      tokens: this.tokens,
    };
  }

  queuePersist() {
    this.dirty = true;
    this.persistedAt = Date.now();
    if (this.persisting) return;
    this.persisting = this.drain();
  }

  async drain() {
    try {
      await new Promise((resolve) => setImmediate(resolve));
      while (this.dirty) {
        this.dirty = false;
        try {
          const payload = JSON.stringify(this.toJSON());
          const dir = path.dirname(this.file);
          const tmp = `${this.file}.tmp`;
          await fs.promises.mkdir(dir, { recursive: true });
          await fs.promises.writeFile(tmp, payload);
          await fs.promises.rename(tmp, this.file);
          try {
            await fs.promises.chmod(this.file, 0o600);
          } catch { /* Windows */ }
        } catch (error) {
          console.error('Hearth could not save the room.', error);
          this.dirty = false;
          this.persistedAt = 0;
          break;
        }
      }
    } finally {
      this.persisting = null;
      if (this.dirty) this.queuePersist();
    }
  }

  flush() {
    return this.settle();
  }

  async settle() {
    while (this.dirty || this.persisting) {
      if (!this.persisting) this.queuePersist();
      const pending = this.persisting;
      if (!pending) return;
      await pending;
    }
  }

  persist() {
    this.queuePersist();
    return this.flush();
  }

  changed() {
    this.emit('change');
    this.queuePersist();
  }

  touch() {
    // Playhead and download percent. Playback changes go through changed().
    this.emit('progress');
    if (Date.now() - this.persistedAt > 8000) this.queuePersist();
  }

  lists() {
    return [
      { id: null, items: this.items },
      { id: GLOBAL_SCREENSAVERS, items: this.screensavers },
      { id: UPLOADS, items: this.uploads },
      { id: DOWNLOADS, items: this.downloads },
      ...this.playlists.map((playlist) => ({ id: playlist.id, items: playlist.items })),
      ...this.schedule.filter(({ item }) => item).map(({ id, item }) => ({ id, items: [item] })),
    ];
  }

  find(id) {
    for (const list of this.lists()) {
      const index = list.items.findIndex((item) => item.id === id);
      if (index >= 0) return { list, index, item: list.items[index] };
    }
    return null;
  }

  activeList() {
    if (!this.screenId) return this.items;
    const slot = this.schedule.find(({ id }) => id === this.screenId);
    if (slot?.item) return [slot.item];
    return this.playlists.find((playlist) => playlist.id === this.screenId)?.items || this.items;
  }

  playbackLoop() {
    const slotId = this.scheduleOwnsPlayback ? this.scheduleWindow?.split(':')[0] : null;
    return this.schedule.find(({ id }) => id === slotId)?.loop ?? this.loop;
  }

  saveSchedule({ id, start, end, loop, playlistId, itemId }, now = new Date()) {
    const previous = id ? this.schedule.find((entry) => entry.id === id) : null;
    if (id && !previous) throw httpError('That time slot is gone.', 404);
    if (!previous && this.schedule.length >= MAX_ITEMS) throw httpError('The schedule is full.', 400);
    if (scheduleMinute(start) === null || scheduleMinute(end) === null || start === end) {
      throw httpError('Choose different start and end times.', 400);
    }
    if (this.schedule.some((entry) => entry !== previous && overlaps(entry, { start, end }))) {
      throw httpError('This time slot overlaps another slot.', 400);
    }
    const playlist = this.playlists.find((entry) => entry.id === playlistId);
    const item = playlist ? null : this.find(itemId)?.item;
    if (playlist ? !playlist.items.some(canQueue) : !isPlayable(item)) throw httpError('Choose a playlist or a playable item.', 400);
    const slot = { id: previous?.id || createId(), start, end, loop: Boolean(loop), playlistId: playlist?.id || null,
      item: item ? (previous?.item === item ? item : copyMedia(item)) : null };
    if (previous) this.schedule[this.schedule.indexOf(previous)] = slot;
    else this.schedule.push(slot);
    this.schedule.sort((a, b) => a.start.localeCompare(b.start));
    if (previous && this.scheduleWindow?.startsWith(`${previous.id}:`)) this.scheduleWindow = null;
    this.tickSchedule(now);
    this.changed();
    if (previous?.item && !this.mediaInUse(previous.item.mediaKey)) this.emit('media-drop', previous.item.mediaKey);
  }

  removeSchedule(id, now = new Date()) {
    const slot = this.schedule.find((entry) => entry.id === id);
    if (!slot) return;
    this.schedule = this.schedule.filter((entry) => entry !== slot);
    this.tickSchedule(now);
    if (this.screenId === id) {
      this.screenId = null;
      this.nowPlayingId = null;
      this.holdClock = true;
      this.paused = true;
    }
    this.changed();
    if (slot.item && !this.mediaInUse(slot.item.mediaKey)) this.emit('media-drop', slot.item.mediaKey);
  }

  takeManualControl() {
    this.scheduleOwnsPlayback = false;
  }

  quietHoursOccurrence(now) {
    return this.quietHours && scheduleOccurrence([{ id: 'quiet-hours', ...this.quietHours }], now);
  }

  wakeFromBlackout(now = new Date()) {
    const occurrence = this.quietHoursOccurrence(now);
    if (!occurrence || this.quietHoursOverride === occurrence.key) return;
    this.quietHoursOverride = occurrence.key;
    this.tickSchedule(now);
    this.queuePersist();
  }

  tickSchedule(now = new Date()) {
    const quiet = this.quietHoursOccurrence(now);
    const blackout = Boolean(quiet && quiet.key !== this.quietHoursOverride);
    const wasBlackout = this.blackoutActive;
    this.blackoutActive = blackout;
    if (blackout !== wasBlackout) this.emit('blackout', blackout);
    if (blackout) {
      if (!wasBlackout) this.changed();
      return;
    }
    const occurrence = scheduleOccurrence(this.schedule, now);
    const key = occurrence?.key || null;
    if (key === this.scheduleWindow && (key || !this.scheduleOwnsPlayback) &&
        !(wasBlackout && occurrence && !this.scheduleOwnsPlayback)) {
      if (wasBlackout) this.changed();
      return;
    }
    const owned = this.scheduleOwnsPlayback;
    this.scheduleWindow = key;
    this.scheduleOwnsPlayback = Boolean(occurrence);
    const slot = occurrence?.slot;
    if (slot?.item || this.playlists.some(({ id }) => id === slot?.playlistId)) {
      this.nowPlayingId = null;
      if (slot.item) this.play(slot.item.id);
      else this.runPlaylist(slot.playlistId);
    } else {
      if (owned) {
        this.screenId = null;
        this.nowPlayingId = null;
        this.paused = true;
        this.holdClock = true;
      }
      this.changed();
    }
  }

  allItems() {
    return this.lists().flatMap((list) => list.items);
  }

  mediaInUse(mediaKey) {
    const matches = (item) => (item.mediaKey || item.id) === mediaKey;
    return this.allItems().some(matches) || this.queueRemovals.some(({ items }) => items.some(matches));
  }

  nextWork(accepts) {
    const current = this.find(this.nowPlayingId)?.item;
    if (current && accepts(current)) return current;
    return this.activeList().find(accepts) || this.allItems().find(accepts) || null;
  }

  pushItem(playlistId, item) {
    if (playlistId === UPLOADS || playlistId === DOWNLOADS) throw httpError('Choose a playback destination.', 400);
    const list = playlistId === GLOBAL_SCREENSAVERS ? this.screensavers
      : playlistId ? this.playlists.find(({ id }) => id === playlistId)?.items : this.items;
    if (!list) {
      throw httpError('That playlist is gone.', 404);
    }
    if (list.length >= MAX_ITEMS) throw httpError('That list is full. Remove something first.', 400);
    item.screensaver = playlistId === GLOBAL_SCREENSAVERS || Boolean(playlistId && item.screensaver);
    if (item.screensaver && item.audioOnly) throw httpError('Choose a video or another item with a picture.', 400);
    const existing = list.find((entry) => !entry.queueGroupId && entry.screensaver === item.screensaver &&
      (entry.mediaKey === item.mediaKey || (item.sourceUrl && entry.sourceUrl === item.sourceUrl)));
    const showNow = !item.guestQueued && !item.screensaver && playlistId === this.screenId;
    if (existing) {
      if (showNow) this.play(existing.id);
      return { item: existing, duplicate: true };
    }
    list.push(item);
    if (showNow) {
      this.holdClock = false;
      if (!this.nowPlayingId) {
        this.nowPlayingId = item.id;
        this.paused = false;
      }
    }
    this.changed();
    this.emit('work');
    if (showNow) this.notePlayable(item.id);
    return { item, duplicate: false };
  }

  addLink({ playlistId = null, url, kind = 'auto', title, playlist = false, screensaver = false, guestQueued = false } = {}) {
    const sourceUrl = canonicalUrl(url);
    if (!sourceUrl) throw httpError('Paste a link first.', 400);
    const decided = kind === 'video' || kind === 'html' || kind === 'image' || kind === 'slides' ? kind : classifyUrl(sourceUrl);
    const item = blankItem({
      kind: decided,
      sourceUrl,
      title: cleanName(title) || placeholderTitle(sourceUrl),
      status: decided === 'html' ? 'ready' : 'queued',
      download: decided === 'html' ? 'skipped' : 'pending',
      hold: decided === 'html',
      screensaver,
      guestQueued,
    });
    item.forcePlaylist = Boolean(playlist);
    const result = this.pushItem(playlistId, item);
    if (!result.duplicate) result.item.forcePlaylist = Boolean(playlist);
    return result;
  }

  addLibraryLink({ url, playlist = false, downloadOnly = false } = {}) {
    const sourceUrl = canonicalUrl(url);
    if (!sourceUrl) throw httpError('Paste a link first.', 400);
    const existing = this.downloads.find((entry) => entry.sourceUrl === sourceUrl);
    const shared = this.allItems().find((entry) => entry.sourceUrl === sourceUrl);
    const decided = shared?.kind || classifyUrl(sourceUrl);
    if (downloadOnly && decided === 'html') throw httpError('Choose a video, audio, picture, or deck link to save.', 400);
    if (existing) return { item: existing, duplicate: true };
    const item = blankItem({
      kind: decided,
      mediaKey: shared?.mediaKey,
      sourceUrl,
      title: shared?.title || placeholderTitle(sourceUrl),
      author: shared?.author || '',
      status: shared?.status || (decided === 'html' ? 'ready' : 'queued'),
      download: shared?.download || (decided === 'html' ? 'skipped' : 'pending'),
      progress: shared?.progress,
      error: shared?.error,
      downloadError: shared?.downloadError,
      fileName: shared?.fileName || null,
      thumbName: shared?.thumbName || null,
      streamUrl: shared?.streamUrl,
      streamAt: shared?.streamAt,
      duration: shared?.duration ?? null,
      audioOnly: Boolean(shared?.audioOnly),
      hold: decided === 'html',
      forcePlaylist: Boolean(playlist),
      screensaver: false,
    });
    this.downloads.push(item);
    this.changed();
    this.emit('work');
    return { item, duplicate: false };
  }

  addReady(playlistId, fields) {
    const item = blankItem({ ...fields, status: fields.status || 'ready' });
    return this.pushItem(playlistId, item);
  }

  addUpload(playlistId, fields, libraryOnly = false) {
    const item = blankItem(fields);
    const upload = libraryOnly ? item : copyMedia(item);
    upload.screensaver = false;
    this.uploads.push(upload);
    if (libraryOnly) {
      this.changed();
      this.emit('work');
      return upload;
    }
    try {
      return this.pushItem(playlistId, item).item;
    } catch (error) {
      this.uploads.pop();
      throw error;
    }
  }

  addLibraryItem(id, playlistId, screensaver) {
    const item = [...this.uploads, ...this.downloads, ...this.screensavers,
      ...this.playlists.flatMap(({ items }) => items)].find((entry) => entry.id === id);
    if (!item || !isPlayable(item)) throw httpError('That library item is unavailable.', 400);
    return this.pushItem(playlistId, copyMedia(item, screensaver));
  }

  addBuiltin(sceneId, playlistId) {
    const scene = sceneById(sceneId);
    if (!scene) throw httpError('That scene is gone.', 404);
    if (playlistId !== GLOBAL_SCREENSAVERS && !this.playlists.some((entry) => entry.id === playlistId)) {
      throw httpError('Choose a screensaver list.', 400);
    }
    const item = blankItem({
      kind: 'html',
      mediaKey: `scene-${scene.id}`,
      sourceUrl: sceneUrl(scene),
      title: scene.title,
      status: 'ready',
      download: 'skipped',
      hold: false,
      pageSeconds: SCENE_SECONDS,
      screensaver: true,
    });
    return this.pushItem(playlistId, item);
  }

  setSaverPick(playlistId, pick) {
    const value = cleanPick(pick);
    if (pick != null && pick !== '' && !value) throw httpError('Choose a screensaver.', 400);
    if (value?.startsWith('scene:') && !sceneById(value.slice(6))) throw httpError('That scene is gone.', 404);
    const global = !playlistId || playlistId === GLOBAL_SCREENSAVERS;
    if (!global && !this.playlists.some((entry) => entry.id === playlistId)) {
      throw httpError('That playlist is gone.', 404);
    }
    if (value?.startsWith('item:')) {
      const id = value.slice(5);
      const list = global ? this.screensavers : this.playlists.find((entry) => entry.id === playlistId).items;
      const item = list.find((entry) => entry.id === id && entry.screensaver);
      if (!item) throw httpError('That screensaver is gone.', 404);
    }
    if (global) this.saverPick = value;
    else this.playlists.find((entry) => entry.id === playlistId).saverPick = value;
    this.changed();
  }

  forgetSaverItem(id) {
    const token = `item:${id}`;
    if (this.saverPick === token) this.saverPick = null;
    for (const playlist of this.playlists) {
      if (playlist.saverPick === token) playlist.saverPick = null;
    }
  }

  queueNext(id) {
    const found = this.find(id);
    if (!found) throw httpError('That one is gone.', 404);
    if (found.item.screensaver || found.item.status === 'failed') throw httpError('Choose something to play.', 400);
    if (found.list.id === null) {
      this.bringNext(id);
      return { item: found.item, duplicate: true };
    }
    const mediaKey = found.item.mediaKey || found.item.id;
    const queued = this.items.find((entry) => (entry.mediaKey || entry.id) === mediaKey);
    if (queued) {
      this.bringNext(queued.id);
      return { item: queued, duplicate: true };
    }
    const copy = copyMedia(found.item, false);
    this.insertAtNext(this.items, [copy]);
    this.changed();
    this.emit('work');
    return { item: copy, duplicate: false };
  }

  queuePlaylistNext(playlistId) {
    const playlist = this.playlists.find(({ id }) => id === playlistId);
    if (!playlist) throw httpError('That playlist is gone.', 404);
    const items = playlist.items.filter(canQueue);
    if (!items.length) throw httpError('That playlist has no playback items.', 400);
    const group = createId();
    const copies = items.map((item) => ({
      ...copyMedia(item),
      queueGroupId: group,
      queuePlaylistId: playlist.id,
      queuePlaylistName: playlist.name,
      repeat: false,
    }));
    this.insertAtNext(this.items, copies);
    this.changed();
    this.emit('work');
    return { count: copies.length };
  }

  insertAtNext(list, entries) {
    if (list.length + entries.length > MAX_ITEMS) throw httpError('There isn’t enough space in the queue for this.', 400);
    const currentIndex = list.findIndex((entry) => entry.id === this.nowPlayingId);
    let at = 0;
    if (currentIndex >= 0) {
      const group = list[currentIndex].queueGroupId;
      at = currentIndex + 1;
      if (group) {
        while (at < list.length && list[at].queueGroupId === group) at += 1;
      }
    }
    list.splice(at, 0, ...entries);
  }

  createPlaylist(name) {
    if (this.playlists.length >= MAX_LISTS) throw httpError('There are already enough playlists.', 400);
    const playlist = { id: createId(), name: cleanName(name) || 'Untitled', createdAt: Date.now(), items: [] };
    this.playlists.push(playlist);
    this.changed();
    return playlist;
  }

  renamePlaylist(id, name) {
    const playlist = this.playlists.find((entry) => entry.id === id);
    if (!playlist) throw httpError('That playlist is gone.', 404);
    playlist.name = cleanName(name) || playlist.name;
    this.changed();
    return playlist;
  }

  deletePlaylist(id) {
    const playlist = this.playlists.find((entry) => entry.id === id);
    if (!playlist) return;
    const keys = playlist.items.map((item) => item.mediaKey || item.id);
    this.playlists = this.playlists.filter((entry) => entry.id !== id);
    if (this.screenId === id) {
      this.screenId = null;
      this.nowPlayingId = null;
      this.paused = true;
      this.holdClock = true;
    }
    this.changed();
    for (const key of keys) this.emit('media-drop', key);
  }

  saveQueueAs(name) {
    if (!this.items.length) throw httpError('The queue is empty.', 400);
    if (this.items.length > MAX_PLAYLIST) throw httpError('A playlist can hold 40 items.', 400);
    const playlist = this.createPlaylist(name);
    playlist.items = this.items.map((item) => copyMedia(item));
    this.changed();
    return playlist;
  }

  queueEntries() {
    const entries = [];
    for (const item of this.items) {
      const previous = entries.at(-1);
      if (item.queueGroupId && previous?.[0].queueGroupId === item.queueGroupId) previous.push(item);
      else entries.push([item]);
    }
    return entries;
  }

  appendQueuePlaylist(playlistId) {
    const playlist = this.playlists.find(({ id }) => id === playlistId);
    if (!playlist) throw httpError('That playlist is gone.', 404);
    const items = playlist.items.filter(canQueue);
    if (!items.length) throw httpError('That playlist has no playback items.', 400);
    if (this.items.length + items.length > MAX_ITEMS) throw httpError('There isn’t enough space in the queue for this playlist.', 400);
    const group = createId();
    this.items.push(...items.map((item) => ({
      ...copyMedia(item), queueGroupId: group, queuePlaylistId: playlist.id, queuePlaylistName: playlist.name, repeat: false,
    })));
    if (!this.screenId && !this.nowPlayingId) this.showQueue();
    else this.changed();
    this.emit('work');
  }

  moveQueueEntry(id, direction) {
    const entries = this.queueEntries();
    const index = entries.findIndex((entry) => entry.some((item) => item.id === id));
    const target = index + direction;
    if (index < 0 || target < 0 || target >= entries.length) return;
    [entries[index], entries[target]] = [entries[target], entries[index]];
    this.items = entries.flat();
    this.changed();
  }

  placeQueueEntry(id, targetId, placement) {
    if (placement !== 'before' && placement !== 'after') throw httpError('Unknown queue placement.', 400);
    const entries = this.queueEntries();
    const source = entries.findIndex((entry) => entry[0].id === id);
    const target = entries.find((entry) => entry[0].id === targetId);
    if (source < 0 || !target) throw httpError('The queue changed. Try moving the item again.', 409);
    if (entries[source] === target) return;
    const [entry] = entries.splice(source, 1);
    const index = entries.indexOf(target) + (placement === 'after' ? 1 : 0);
    if (source === index) return;
    entries.splice(index, 0, entry);
    this.items = entries.flat();
    this.changed();
  }

  removeQueueGroup(id) {
    const group = this.items.find((item) => item.id === id)?.queueGroupId;
    if (!group) return;
    const items = this.items.filter((item) => item.queueGroupId === group);
    const current = items.find((item) => item.id === this.nowPlayingId);
    for (const item of items) if (item !== current) this.remove(item.id);
    if (current) this.remove(current.id);
  }

  removeQueueEntryWithUndo(id, now = Date.now()) {
    this.expireQueueRemovals(now);
    const entries = this.queueEntries();
    const index = entries.findIndex((entry) => entry[0].id === id);
    if (index < 0) throw httpError('This entry is no longer in the queue.', 404);
    const items = entries[index];
    const token = createId();
    this.queueRemovals.push({
      token, index, items, expiresAt: now + QUEUE_UNDO_MS,
      before: entries[index - 1]?.at(-1).id,
      after: entries[index + 1]?.[0].id,
    });
    const current = items.find((item) => item.id === this.nowPlayingId);
    for (const item of items) if (item !== current) this.remove(item.id);
    if (current) this.remove(current.id);
    return { token, undoMs: QUEUE_UNDO_MS };
  }

  undoQueueRemoval(token, now = Date.now()) {
    this.expireQueueRemovals(now);
    const index = this.queueRemovals.findIndex((entry) => entry.token === token);
    if (index < 0) throw httpError('The undo window has ended.', 409);
    const removal = this.queueRemovals[index];
    if (this.items.length + removal.items.length > MAX_ITEMS) throw httpError('The queue is full.', 409);
    const entries = this.queueEntries();
    const after = entries.findIndex((entry) => entry.some((item) => item.id === removal.after));
    const before = entries.findIndex((entry) => entry.some((item) => item.id === removal.before));
    const destination = after >= 0 ? after : (before >= 0 ? before + 1 : Math.min(removal.index, entries.length));
    entries.splice(destination, 0, removal.items);
    this.items = entries.flat();
    this.queueRemovals.splice(index, 1);
    this.changed();
    this.emit('work');
  }

  expireQueueRemovals(now = Date.now()) {
    const expired = this.queueRemovals.filter(({ expiresAt }) => expiresAt <= now);
    if (!expired.length) return;
    this.queueRemovals = this.queueRemovals.filter(({ expiresAt }) => expiresAt > now);
    const keys = new Set(expired.flatMap(({ items }) => items.map(({ mediaKey }) => mediaKey)));
    for (const key of keys) if (!this.mediaInUse(key)) this.emit('media-drop', key);
    this.queuePersist();
  }

  runPlaylist(id) {
    const playlist = this.playlists.find((entry) => entry.id === id);
    if (!playlist) throw httpError('That playlist is gone.', 404);
    const first = playlist.items.find(canQueue);
    if (first) {
      this.play(first.id);
      return;
    }
    this.screenId = id;
    this.nowPlayingId = null;
    this.holdClock = false;
    this.paused = true;
    this.changed();
  }

  replaceWithMany(id, specs) {
    const found = this.find(id);
    if (!found) return [];
    const limit = found.item.guestQueued ? Math.min(MAX_PLAYLIST, MAX_ITEMS - found.list.items.length + 1) : MAX_PLAYLIST;
    const created = specs.slice(0, limit).map((spec) => blankItem({
      kind: 'video',
      sourceUrl: spec.sourceUrl,
      title: spec.title || placeholderTitle(spec.sourceUrl),
      status: 'queued',
      download: found.item.download === 'canceled' ? 'canceled' : 'pending',
      screensaver: found.item.screensaver,
      guestQueued: found.item.guestQueued,
      queueGroupId: found.item.queueGroupId,
      queuePlaylistId: found.item.queuePlaylistId,
      queuePlaylistName: found.item.queuePlaylistName,
    }));
    found.list.items.splice(found.index, 1, ...created);
    if (found.list.items.length > MAX_ITEMS) found.list.items.length = MAX_ITEMS;
    if (this.nowPlayingId === id) this.nowPlayingId = created[0]?.id || null;
    this.changed();
    this.emit('removed', id);
    this.emit('work');
    if (created[0] && this.nowPlayingId === created[0].id) this.notePlayable(created[0].id);
    return created;
  }

  update(id, patch) {
    const found = this.find(id);
    if (!found) return null;
    const was = isPlayable(found.item);
    const mediaKey = found.item.mediaKey || found.item.id;
    const safe = { ...patch };
    delete safe.id;
    delete safe.mediaKey;
    for (const item of [...this.allItems(), ...this.queueRemovals.flatMap(({ items }) => items)]) {
      if ((item.mediaKey || item.id) !== mediaKey) continue;
      const title = item.title;
      Object.assign(item, safe);
      if (item.customTitle) item.title = title;
    }
    if (patch.download === 'done' && isDownload(found.item) &&
      !this.downloads.some((item) => item.mediaKey === mediaKey)) {
      this.downloads.push(copyMedia(found.item));
    }
    this.changed();
    if (this.downloading) this.downloading = this.allItems().some((item) => item.download === 'downloading');
    if (!was && isPlayable(found.item)) this.notePlayable(id);
    return found.item;
  }

  setProgress(id, progress) {
    const found = this.find(id);
    if (!found || found.item.download === 'canceled') return;
    const mediaKey = found.item.mediaKey || found.item.id;
    const value = Math.max(0, Math.min(1, progress));
    let moved = false;
    for (const item of this.allItems()) {
      if ((item.mediaKey || item.id) !== mediaKey) continue;
      if (item.progress === value && item.download === 'downloading') continue;
      item.progress = value;
      item.download = 'downloading';
      moved = true;
    }
    this.downloading = true;
    if (moved) this.touch();
  }

  patchItem(id, patch) {
    const found = this.find(id);
    if (!found) throw httpError('That one is gone.', 404);
    if (typeof patch.screensaver === 'boolean' && !this.playlists.some(({ id }) => id === found.list.id)) {
      throw httpError('This item cannot move between playlist panes.', 400);
    }
    if (patch.screensaver === true && found.item.audioOnly) {
      throw httpError('Choose a video or another item with a picture.', 400);
    }
    if ('playSeconds' in patch && (found.item.kind !== 'video' || (patch.playSeconds !== null && !validSeconds(patch.playSeconds, 86400)))) {
      throw httpError('Choose a playback limit from 1 to 86400 seconds.', 400);
    }
    if ('slideTiming' in patch) {
      const { page, seconds } = patch.slideTiming || {};
      if (found.item.kind !== 'slides' || !validSlideNumber(page) || (seconds !== null && !validSeconds(seconds, 3600))) {
        throw httpError('Enter a slide number and a duration from 1 to 3600 seconds.', 400);
      }
      if (seconds === null) delete found.item.slideSeconds[page];
      else found.item.slideSeconds[page] = seconds;
    }
    if ('playSeconds' in patch) found.item.playSeconds = patch.playSeconds;
    if (typeof patch.title === 'string') {
      const title = cleanName(patch.title);
      if (title) {
        found.item.title = title;
        found.item.customTitle = true;
      }
    }
    if (patch.pageSeconds != null) {
      const seconds = Number(patch.pageSeconds);
      if (Number.isFinite(seconds)) found.item.pageSeconds = Math.min(3600, Math.max(1, seconds));
    }
    if (typeof patch.hold === 'boolean' && found.item.kind === 'html') found.item.hold = patch.hold;
    if (typeof patch.playAsAudio === 'boolean' && found.item.kind === 'video') found.item.playAsAudio = patch.playAsAudio;
    if (typeof patch.repeat === 'boolean' && found.item.kind === 'video') found.item.repeat = patch.repeat;
    if (typeof patch.screensaver === 'boolean') {
      found.item.screensaver = patch.screensaver;
      if (!patch.screensaver) this.forgetSaverItem(id);
      if (patch.screensaver && this.nowPlayingId === id) {
        if (!this.holdClock) {
          const next = this.following();
          if (next) {
            this.play(next.id);
            return found.item;
          }
        }
        this.nowPlayingId = null;
        this.paused = true;
      }
    }
    this.changed();
    return found.item;
  }

  remove(id) {
    const found = this.find(id);
    if (!found || this.schedule.some((slot) => slot.item?.id === id)) return;
    this.forgetSaverItem(id);
    const mediaKey = found.item.mediaKey || found.item.id;
    const onScreen = this.activeList() === found.list.items;
    const wasCurrent = this.nowPlayingId === id;
    let nextId = null;
    if (wasCurrent && onScreen) {
      for (let index = found.index + 1; index < found.list.items.length; index += 1) {
        if (canQueue(found.list.items[index])) {
          nextId = found.list.items[index].id;
          break;
        }
      }
      if (!nextId && this.playbackLoop()) {
        for (let index = 0; index < found.index; index += 1) {
          if (canQueue(found.list.items[index])) {
            nextId = found.list.items[index].id;
            break;
          }
        }
      }
    }
    found.list.items.splice(found.index, 1);
    if (wasCurrent) {
      this.nowPlayingId = null;
      if (nextId) this.play(nextId);
      else {
        this.paused = true;
        this.holdClock = true;
        this.changed();
      }
    } else {
      this.changed();
    }
    this.emit('removed', id);
    if (!this.mediaInUse(mediaKey)) this.emit('media-drop', mediaKey);
  }

  bringNext(id) {
    const found = this.find(id);
    if (!found || found.item.screensaver || id === this.nowPlayingId) return;
    if (found.list.id === null) {
      const entries = this.queueEntries();
      const index = entries.findIndex((entry) => entry.includes(found.item));
      const current = entries.find((entry) => entry.some((item) => item.id === this.nowPlayingId));
      if (entries[index] === current) return;
      const [entry] = entries.splice(index, 1);
      entries.splice(entries.indexOf(current) + 1, 0, entry);
      this.items = entries.flat();
      this.changed();
      return;
    }
    const [item] = found.list.items.splice(found.index, 1);
    const current = found.list.items.findIndex((entry) => entry.id === this.nowPlayingId);
    const at = current < 0 ? 0 : current + 1;
    found.list.items.splice(at, 0, item);
    this.changed();
  }

  move(id, dir) {
    const found = this.find(id);
    if (!found) return;
    const target = found.index + dir;
    if (target < 0 || target >= found.list.items.length) return;
    const [item] = found.list.items.splice(found.index, 1);
    found.list.items.splice(target, 0, item);
    this.changed();
  }

  clearQueue() {
    this.expireQueueRemovals(Infinity);
    const removed = this.items.map((item) => ({ id: item.id, mediaKey: item.mediaKey || item.id }));
    const clearingScreen = !this.screenId;
    this.items = [];
    if (clearingScreen) {
      this.nowPlayingId = null;
      this.paused = true;
      this.holdClock = true;
    }
    this.changed();
    for (const entry of removed) {
      this.emit('removed', entry.id);
      if (!this.mediaInUse(entry.mediaKey)) this.emit('media-drop', entry.mediaKey);
    }
  }

  retry(id) {
    const found = this.find(id);
    if (!found) return;
    const mediaKey = found.item.mediaKey || found.item.id;
    for (const item of this.allItems()) {
      if ((item.mediaKey || item.id) !== mediaKey) continue;
      item.status = item.kind === 'html' ? 'ready' : 'queued';
      item.download = item.kind === 'html' ? 'skipped' : 'pending';
      item.error = null;
      item.downloadError = null;
      item.progress = 0;
      item.attempts = 0;
      item.streamUrl = null;
    }
    this.changed();
    this.emit('work');
  }

  cancelDownload(id) {
    const item = this.find(id)?.item;
    if (!item?.sourceUrl || item.kind === 'html') throw httpError('That download is unavailable.', 404);
    if (item.download !== 'pending' && item.download !== 'downloading') return;
    this.update(id, { download: 'canceled', downloadError: null, progress: 0 });
    this.emit('download-canceled', item.mediaKey);
  }

  retryDownload(id) {
    const item = this.find(id)?.item;
    if (!item?.sourceUrl || item.kind === 'html') throw httpError('That download is unavailable.', 404);
    if (!['canceled', 'failed', 'skipped'].includes(item.download)) return;
    if (item.kind === 'video' && item.streamUrl && item.status === 'ready') {
      this.update(id, { download: 'pending', downloadError: null, error: null, progress: 0, attempts: 0 });
      this.emit('work');
    } else {
      this.retry(id);
    }
  }

  notePlayable(id) {
    if (this.holdClock) return;
    const found = this.find(id);
    if (!found) return;
    const mediaKey = found.item.mediaKey || found.item.id;
    const item = this.activeList().find((entry) => !entry.screensaver && (entry.mediaKey || entry.id) === mediaKey);
    if (!item || !isPlayable(item)) return;
    if (item.guestQueued && this.nowPlayingId !== item.id) return;
    if (!this.nowPlayingId || this.nowPlayingId === item.id) {
      if (!this.nowPlayingId) this.play(item.id);
      return;
    }
    const current = this.find(this.nowPlayingId)?.item;
    if (current?.id === this.requestedPlayId && current.status !== 'failed') return;
    if (!current || !isPlayable(current)) this.play(item.id);
  }

  play(id, { requested = false } = {}) {
    const found = this.find(id);
    if (!found || found.item.screensaver || found.list.id === UPLOADS || found.list.id === DOWNLOADS) return;
    const owner = this.playlists.find((playlist) => playlist.items === found.list.items);
    this.screenId = owner?.id || this.schedule.find((slot) => slot.item?.id === id)?.id || null;
    const same = this.nowPlayingId === id;
    if (requested || !same) this.requestedPlayId = requested ? id : null;
    this.nowPlayingId = id;
    this.paused = false;
    this.holdClock = false;
    if (!same) {
      this.position = 0;
      this.duration = 0;
      this.slideIndex = 0;
      this.slideCountFor = null;
      this.slideAutoAdvance = true;
      this.seekTo = 0;
      this.seekNonce += 1;
      this.playNonce += 1;
    }
    this.changed();
    this.emit('work');
  }

  showQueue() {
    this.screenId = null;
    this.nowPlayingId = null;
    this.paused = true;
    this.holdClock = false;
    const first = this.items.find((item) => item.status !== 'failed');
    if (first && isPlayable(first)) this.play(first.id);
    else if (first) {
      this.nowPlayingId = first.id;
      this.paused = false;
      this.changed();
    } else {
      this.holdClock = true;
      this.changed();
    }
  }

  stop() {
    this.takeManualControl();
    this.paused = true;
    this.holdClock = true;
    this.changed();
  }

  resume() {
    this.holdClock = false;
    if (!this.nowPlayingId) {
      const first = this.activeList().find(canQueue);
      if (first) {
        this.play(first.id);
        return;
      }
    }
    this.paused = !this.nowPlayingId;
    this.changed();
  }

  following() {
    const items = this.activeList();
    if (!items.length) return null;
    const start = items.findIndex((item) => item.id === this.nowPlayingId);
    const begin = start < 0 ? 0 : start + 1;
    const end = start < 0 ? items.length : (this.playbackLoop() ? begin + items.length : items.length);
    for (let index = begin; index < end; index += 1) {
      const item = items[index % items.length];
      if (canQueue(item)) return item;
    }
    return null;
  }

  ended({ repeatItem = true } = {}) {
    const current = this.find(this.nowPlayingId)?.item;
    const next = repeatItem && current?.repeat && isPlayable(current) ? current : this.following();
    if (!next) {
      this.paused = true;
      this.holdClock = true;
      this.changed();
      return;
    }
    if (next.id === this.nowPlayingId) {
      this.position = 0;
      this.slideIndex = 0;
      this.seekTo = 0;
      this.seekNonce += 1;
      this.playNonce += 1;
      this.paused = false;
      this.holdClock = false;
      this.changed();
      return;
    }
    this.play(next.id);
  }

  previous() {
    if (this.position > 3 || this.slideIndex > 0) {
      if (this.slideIndex > 0) this.slideRevision += 1;
      this.slideIndex = 0;
      this.seek(0);
      return;
    }
    const items = this.activeList();
    const start = items.findIndex((item) => item.id === this.nowPlayingId);
    const scan = [];
    if (start > 0) {
      for (let index = start - 1; index >= 0; index -= 1) scan.push(items[index]);
    } else if (this.playbackLoop() && items.length > 1) {
      for (let index = items.length - 1; index >= 1; index -= 1) scan.push(items[index]);
    }
    const prev = scan.find(canQueue);
    if (prev) this.play(prev.id);
    else this.seek(0);
  }

  seek(position) {
    const value = Math.max(0, Number(position) || 0);
    this.position = value;
    this.seekTo = value;
    this.seekNonce += 1;
    this.seekedAt = Date.now();
    this.changed();
  }

  setSlideAutoAdvance(enabled) {
    if (this.slideAutoAdvance === enabled && !this.paused) return;
    this.slideAutoAdvance = enabled;
    this.paused = false;
    this.slideRevision += 1;
    this.changed();
  }

  present(action, { id, playNonce, pageCount, slideIndex, slideRevision, enabled }) {
    const current = this.find(this.nowPlayingId)?.item;
    if (!current || current.kind !== 'slides' || id !== current.id || playNonce !== this.playNonce ||
        this.holdClock || this.blackoutActive) return;
    if (action === 'ready') {
      if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw httpError('Invalid slide count.', 400);
      if (this.slideCountFor === id && this.slideCount === pageCount) return;
      this.slideCountFor = id;
      this.slideCount = pageCount;
      this.slideIndex = Math.min(this.slideIndex, pageCount - 1);
      this.slideRevision += 1;
      this.changed();
      return;
    }
    if (action === 'auto') {
      if (typeof enabled !== 'boolean') throw httpError('Choose whether slides advance automatically.', 400);
      this.setSlideAutoAdvance(enabled);
      return;
    }
    if (this.slideCountFor !== id) return;
    if (action === 'advance') {
      if (!this.slideAutoAdvance || this.paused || slideRevision !== this.slideRevision) return;
      if (this.slideIndex === this.slideCount - 1) {
        this.ended();
        return;
      }
    }
    const next = action === 'jump' ? slideIndex : this.slideIndex + (action === 'previous' ? -1 : 1);
    if (!['jump', 'previous', 'next', 'advance'].includes(action)) throw httpError('Unknown slide control.', 400);
    if (!Number.isSafeInteger(next) || next < 0 || next >= this.slideCount || next === this.slideIndex) return;
    this.slideIndex = next;
    this.slideRevision += 1;
    this.changed();
  }

  transport(action, extra = {}) {
    if (this.blackoutActive && (action === 'tick' || action === 'ended')) return;
    if (!this.holdClock && ['pause', 'resume', 'toggle'].includes(action) &&
        this.find(this.nowPlayingId)?.item.kind === 'slides') {
      const enabled = action === 'toggle' ? this.paused || !this.slideAutoAdvance : action === 'resume';
      this.setSlideAutoAdvance(enabled);
      return;
    }
    if (action === 'pause') {
      this.paused = true;
      this.changed();
      return;
    }
    if (action === 'resume') {
      this.resume();
      return;
    }
    if (action === 'toggle') {
      if (this.holdClock || this.paused) this.resume();
      else {
        this.paused = true;
        this.changed();
      }
      return;
    }
    if (action === 'stop') {
      this.stop();
      return;
    }
    if (action === 'next') {
      this.ended({ repeatItem: false });
      return;
    }
    if (action === 'previous') {
      this.previous();
      return;
    }
    if (action === 'seek') {
      this.seek(extra.position);
      return;
    }
    if (action === 'volume') {
      const volume = Number.isFinite(extra.delta) ? this.volume + extra.delta : extra.volume;
      this.volume = clampVolume(volume);
      this.changed();
      return;
    }
    if (action === 'tick') {
      if (extra.playNonce != null && extra.playNonce !== this.playNonce) return;
      if (extra.slideIndex == null && Date.now() - this.seekedAt < 1200) return;
      if (Number.isFinite(Number(extra.position))) this.position = Math.max(0, Number(extra.position));
      if (Number.isFinite(Number(extra.duration))) this.duration = Math.max(0, Number(extra.duration));
      const nextSlide = Number(extra.slideIndex);
      const slideChanged = Number.isFinite(nextSlide) && Math.max(0, nextSlide) !== this.slideIndex;
      if (slideChanged) {
        this.slideIndex = Math.max(0, nextSlide);
        this.slideRevision += 1;
      }
      if (!this.paused && !this.holdClock) {
        const limit = this.find(this.nowPlayingId)?.item.playSeconds;
        if (limit && this.position >= limit) {
          this.ended();
          return;
        }
      }
      if (slideChanged) this.changed();
      else this.touch();
      return;
    }
    if (action === 'ended') {
      if (this.holdClock) return;
      if (extra.playNonce != null && extra.playNonce !== this.playNonce) return;
      this.ended();
      return;
    }
    throw httpError('Unknown control.', 400);
  }

  setWeather(weather) {
    this.weather = weather;
    this.changed();
  }

  setPlace(place) {
    const next = validPlace(place);
    if (place != null && !next) throw httpError('Choose a valid place.', 400);
    if (next?.latitude !== this.place?.latitude || next?.longitude !== this.place?.longitude) this.weather = null;
    this.place = next;
    this.changed();
  }

  setSettings(patch, now = new Date()) {
    if ('quietHours' in patch) {
      const quiet = validQuietHours(patch.quietHours);
      if (patch.quietHours !== null && !quiet) throw httpError('Choose different start and end times for Quiet hours.', 400);
      if (quiet?.start !== this.quietHours?.start || quiet?.end !== this.quietHours?.end) this.quietHoursOverride = null;
      this.quietHours = quiet;
      this.tickSchedule(now);
    }
    if (typeof patch.loop === 'boolean') this.loop = patch.loop;
    if (typeof patch.openAtLogin === 'boolean') this.openAtLogin = patch.openAtLogin;
    if ((patch.units === 'c' || patch.units === 'f') && patch.units !== this.units) {
      if (this.weather) {
        const temp = this.weather.temp;
        this.weather = { ...this.weather, temp: convertTemperature(temp, patch.units) };
      }
      this.units = patch.units;
    }
    if (typeof patch.cookies === 'string') this.cookies = patch.cookies.trim().slice(0, 500);
    if (typeof patch.wifiName === 'string') this.wifiName = patch.wifiName.trim().slice(0, 80);
    if (typeof patch.showClock === 'boolean') this.showClock = patch.showClock;
    this.changed();
  }

  pair(code) {
    if (!codesMatch(code, this.code)) return null;
    const token = crypto.randomBytes(24).toString('base64url');
    this.tokens.push({ token, createdAt: Date.now() });
    if (this.tokens.length > 24) this.tokens.splice(0, this.tokens.length - 24);
    this.changed();
    return token;
  }

  hasToken(token) {
    if (!token || typeof token !== 'string') return false;
    let ok = false;
    for (const entry of this.tokens) {
      const left = Buffer.from(entry.token);
      const right = Buffer.from(token);
      if (left.length === right.length && crypto.timingSafeEqual(left, right)) ok = true;
    }
    return ok;
  }

  revoke(token) {
    const before = this.tokens.length;
    this.tokens = this.tokens.filter((entry) => entry.token !== token);
    if (this.tokens.length !== before) this.changed();
  }

  resetPairing() {
    const previous = this.code;
    do { this.code = createCode(); } while (this.code === previous);
    this.tokens = [];
    this.changed();
  }

  describe() {
    const present = (item) => ({
      id: item.id,
      mediaKey: item.mediaKey || item.id,
      kind: item.kind,
      sourceUrl: item.sourceUrl,
      title: item.title,
      author: item.author,
      duration: item.duration,
      pageSeconds: item.pageSeconds,
      playSeconds: item.playSeconds,
      slideSeconds: item.slideSeconds,
      hold: item.hold,
      status: item.status,
      download: item.download,
      progress: item.progress || 0,
      error: item.error,
      ...(item.downloadError ? { downloadError: item.downloadError } : {}),
      audioOnly: item.audioOnly,
      playAsAudio: item.playAsAudio,
      repeat: item.repeat,
      queueGroupId: item.queueGroupId,
      queuePlaylistId: item.queuePlaylistId,
      queuePlaylistName: item.queuePlaylistName,
      screensaver: item.screensaver,
      playable: isPlayable(item),
      streamUrl: item.streamUrl || null,
      fileName: item.fileName || null,
      thumbName: item.thumbName || null,
    });
    return {
      code: this.code,
      hasPairedPhone: this.tokens.length > 0,
      loop: this.loop,
      playbackLoop: this.playbackLoop(),
      schedule: this.schedule.map(({ item, ...slot }) => ({ ...slot, item: item ? present(item) : null })),
      activeScheduleId: this.scheduleOwnsPlayback ? this.scheduleWindow?.split(':')[0] : null,
      scheduleTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      quietHours: this.quietHours,
      blackoutActive: this.blackoutActive,
      openAtLogin: this.openAtLogin,
      volume: this.volume,
      units: this.units,
      cookies: this.cookies,
      wifiName: this.wifiName,
      place: this.place,
      weather: this.weather,
      saverPick: this.saverPick,
      screenId: this.screenId,
      nowPlayingId: this.nowPlayingId,
      paused: this.paused || this.blackoutActive,
      holdClock: this.holdClock,
      showClock: this.showClock,
      position: this.position,
      duration: this.duration,
      slideIndex: this.slideIndex,
      slideCount: this.slideCountFor === this.nowPlayingId ? this.slideCount : 0,
      slideAutoAdvance: this.slideAutoAdvance,
      slideRevision: this.slideRevision,
      seekNonce: this.seekNonce,
      seekTo: this.seekTo,
      playNonce: this.playNonce,
      items: this.items.map(present),
      screensavers: this.screensavers.map(present),
      uploads: this.uploads.map(present),
      downloads: this.downloads.map(present),
      playlists: this.playlists.map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        saverPick: playlist.saverPick || null,
        items: playlist.items.map(present),
      })),
    };
  }
}

function validQuietHours(value) {
  if (!value || scheduleMinute(value.start) === null || scheduleMinute(value.end) === null || value.start === value.end) return null;
  return { start: value.start, end: value.end };
}

function reviveList(value, limit = MAX_ITEMS) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, limit).map(reviveItem).filter(Boolean);
}

function revivePlaylist(value) {
  if (!value || typeof value.id !== 'string') return null;
  return {
    id: value.id,
    name: cleanName(value.name) || 'Untitled',
    createdAt: value.createdAt || Date.now(),
    saverPick: revivePick(value.saverPick),
    items: reviveList(value.items),
  };
}

function cleanPick(pick) {
  return typeof pick === 'string' && /^(?:scene:[a-z0-9-]+|item:[A-Za-z0-9_-]+)$/.test(pick) ? pick : null;
}

function revivePick(value) {
  const pick = cleanPick(value);
  return pick?.startsWith('scene:') && !sceneById(pick.slice(6)) ? null : pick;
}

function reviveItem(value) {
  if (!value || typeof value !== 'object') return null;
  const item = blankItem(value);
  if (item.sourceUrl.startsWith('/scenes/') && item.mediaKey.startsWith('scene-') &&
    !sceneById(item.mediaKey.slice(6))) return null;
  if (item.status === 'resolving') item.status = 'queued';
  if (item.download === 'downloading') item.download = 'pending';
  if (!item.streamAt || Date.now() - item.streamAt > STREAM_TTL) {
    if (item.streamUrl && item.download === 'pending' && item.status === 'ready') item.status = 'queued';
    item.streamUrl = null;
  }
  return item;
}

function clampVolume(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0.7;
  return Math.min(1, Math.max(0, number));
}

function validPlace(place) {
  if (!place || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) return null;
  if (Math.abs(place.latitude) > 90 || Math.abs(place.longitude) > 180) return null;
  return { name: cleanName(place.name), latitude: Number(place.latitude), longitude: Number(place.longitude) };
}

function validWeather(weather) {
  if (!weather || !Number.isFinite(Number(weather.temp))) return null;
  return { temp: Number(weather.temp), label: cleanName(weather.label), at: Number(weather.at) || Date.now() };
}

function codesMatch(input, code) {
  if (typeof input !== 'string' || !/^\d{4}$/.test(input) || !/^\d{4}$/.test(code)) return false;
  return crypto.timingSafeEqual(Buffer.from(input), Buffer.from(code));
}

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export { httpError };
