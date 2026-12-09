import { formatTime } from './format.js';
import { h } from './dom.js';
import { command, connect } from './net.js';
import { playbackRecovery, playbackSource } from './playback.js';
import { screensaverItems } from './scenes.js';
import { weatherKind } from './weather-kind.js';
import { renderPdfPage } from './slides.js';

const players = [document.querySelector('#player'), document.querySelector('#player-b')];
const stills = [document.querySelector('#still'), document.querySelector('#still-b')];
const frames = [document.querySelector('#frame'), document.querySelector('#frame-b')];
const decks = [document.querySelector('#deck-wrap'), document.querySelector('#deck-wrap-b')];
let player = players[0];
let pending = null;
let shownLayer = null;
let mixing = false;
let mixToken = 0;
const FADE_MS = 780;
const scene = document.querySelector('#saver-scene');
const scenePanes = [...scene.querySelectorAll('.scene-pane')];
let scenePane = 0;
const music = document.querySelector('#music-widget');
const clockNode = document.querySelector('#clock');
const whenNode = document.querySelector('#when');
const elapsedNode = document.querySelector('#elapsed');
const remainNode = document.querySelector('#remain');
const barNode = document.querySelector('#bar');
const musicTime = document.querySelector('#music-time');
const bylineNode = document.querySelector('#byline');
const art = document.querySelector('#art');
const gate = document.querySelector('#gate');
const sheet = document.querySelector('#sheet');
const pairingQr = document.querySelector('#sheet-qr');
const overlay = document.querySelector('#overlay');
const reset = document.querySelector('#tv-reset');
const resetPanel = document.querySelector('#reset-panel');
const controlsStatus = document.querySelector('#tv-controls-status');

let state = null;
let openedForSetup = false;
let pausedSince = 0;
let chromeTimer = 0;
let stageTimer = 0;
let sceneTimer = 0;
let sceneKey = '';
let sceneRun = 0;
let timerFor = '';
let appliedSrc = '';
let appliedNonce = '';
let streamFallbackNonce = '';
let resumeAtOverride = null;
let localSeek = -1;
let suppress = false;
let overlayOpen = false;
let overlayIndex = 0;
let deckRender = null;
let retries = new Map();
let audible = 0.7;
let clockMinute = '';
let clockWhen = '';

function itemById(id) {
  if (!state || !id) return null;
  return [...state.items, ...state.schedule.flatMap(({ item }) => item ? [item] : []),
    ...state.playlists.flatMap((playlist) => playlist.items)].find((item) => item.id === id) || null;
}

function playlistItems() {
  return state?.playlists.find((playlist) => playlist.id === state.screenId)?.items || [];
}

function activeItems() {
  const item = state?.schedule.find(({ id }) => id === state.screenId)?.item;
  if (item) return [item];
  return (state?.screenId ? playlistItems() : state?.items || []).filter((item) => !item.screensaver);
}

function currentItem() {
  return itemById(state?.nowPlayingId);
}

function chooseStage() {
  if (state?.blackoutActive) return 'blackout';
  if (!state || state.holdClock) return 'saver';
  const item = currentItem();
  if (!item?.playable) return 'saver';
  if (state.paused && item.kind !== 'slides') {
    if (!pausedSince) pausedSince = Date.now();
    if (Date.now() - pausedSince > 60_000) return 'saver';
  } else {
    pausedSince = 0;
  }
  if (item.kind === 'video' && (item.audioOnly || item.playAsAudio)) return 'audio';
  return item.kind;
}

function apply(next) {
  if (!next) return;
  const wasPaused = Boolean(state?.paused || state?.holdClock);
  const wasBlackout = Boolean(state?.blackoutActive);
  const needsSetup = next.hasPairedPhone === false && (wasBlackout || state?.hasPairedPhone !== false);
  state = next;
  document.body.classList.toggle('is-blackout', Boolean(next.blackoutActive));
  if (next.blackoutActive) {
    if (!wasBlackout) {
      document.body.dataset.stage = 'blackout';
      if (sheet.open) sheet.close();
      overlayOpen = false;
      overlay.hidden = true;
      gate.hidden = true;
      syncMedia('blackout');
      ++mixToken;
      mixing = false;
      for (const video of players) video.pause();
      for (const frame of frames) {
        frame.removeAttribute('src');
        delete frame.dataset.src;
      }
      syncScreensaver('blackout');
    }
    return;
  }
  if (Number.isFinite(next.volume) && next.volume > 0) audible = next.volume;
  paintClock();
  if (needsSetup) showControls(true);
  else if (sheet.open && openedForSetup && next.hasPairedPhone) sheet.close();
  if (sheet.open) paintPairing();
  const stage = chooseStage();
  const previous = document.body.dataset.stage || '';
  document.body.dataset.stage = stage;
  document.body.classList.toggle('show-clock', Boolean(next.showClock));
  for (const name of ['saver', 'audio', 'video', 'image', 'html', 'slides']) {
    document.body.classList.toggle(`is-${name}`, stage === name);
  }
  if ((stage !== previous && stage === 'video') || (wasPaused && !next.paused && stage === 'video')) {
    document.body.classList.remove('quiet', 'idle-cursor');
    poke();
  }
  overlay.hidden = !overlayOpen;
  document.querySelector('#tv-stop').disabled = next.holdClock;
  if (next.paused || next.holdClock) gate.hidden = true;
  syncMedia(stage);
  syncScreensaver(stage);
  paintChrome(stage);
  paintPending(stage);
  if (overlayOpen) paintOverlay();
}

function patchListedProgress(entries) {
  const byId = new Map();
  for (const entry of entries) byId.set(entry.id, entry.progress);
  const visit = (item) => {
    if (!item || !byId.has(item.id)) return;
    item.progress = byId.get(item.id);
    item.download = 'downloading';
  };
  for (const item of state.items) visit(item);
  for (const item of state.screensavers) visit(item);
  for (const item of state.uploads) visit(item);
  for (const item of state.downloads) visit(item);
  for (const slot of state.schedule) visit(slot.item);
  for (const playlist of state.playlists) for (const item of playlist.items) visit(item);
}

function clockFollowsPlayer() {
  const stage = document.body.dataset.stage;
  if (stage !== 'video' && stage !== 'audio') return false;
  if (!state || state.paused || state.holdClock || suppress) return false;
  return player.readyState >= 1 && Number.isFinite(player.currentTime);
}

function applyProgress(data) {
  if (!state || data?.playNonce !== state.playNonce || data.nowPlayingId !== state.nowPlayingId) return;
  const followPlayer = clockFollowsPlayer();
  if (!followPlayer) {
    if (Number.isFinite(Number(data.position))) state.position = Math.max(0, Number(data.position));
    if (Number.isFinite(Number(data.duration))) state.duration = Math.max(0, Number(data.duration));
  }
  if (data.downloads?.length) {
    patchListedProgress(data.downloads);
    const item = currentItem();
    const stage = document.body.dataset.stage;
    if (item?.download === 'downloading' && stage === 'video') {
      const line = statusLine(item);
      if (bylineNode.textContent !== line) bylineNode.textContent = line;
    }
    const pending = document.querySelector('#pending');
    if (pending && !pending.hidden) paintPending(stage);
  }
  if (!followPlayer) paintTimes();
}

function paintClock() {
  const now = new Date();
  const minute = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const date = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const weather = state?.weather;
  const temp = weather && Number.isFinite(weather.temp)
    ? `${Math.round(weather.temp)}°${(state.units || 'c').toUpperCase()}`
    : '';
  const kind = weatherKind(weather?.label);
  const when = `${date}|${temp}|${kind}`;
  if (minute === clockMinute && when === clockWhen) return;
  clockMinute = minute;
  clockWhen = when;
  clockNode.textContent = minute;
  whenNode.replaceChildren(temp ? `${date}  ·  ${temp}` : date);
  if (!kind) return;
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('class', 'wx');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('role', 'img');
  icon.setAttribute('aria-label', weather.label);
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#wx-${kind}`);
  icon.append(use);
  whenNode.append(icon);
}

function paintPairing() {
  const code = state?.code || '';
  const digits = document.querySelector('#digits');
  if (digits.textContent !== code) digits.replaceChildren(...code.split('').map((digit) => h('b', {}, digit)));
  const host = state?.addresses?.[0];
  const ipAddress = host ? `${host}:${location.port}` : '';
  document.querySelector('#address').textContent = state?.friendlyAddress || ipAddress;
  document.querySelector('#fallback-address').textContent = state?.friendlyAddress ? ipAddress : '';
  document.querySelector('#sheet-host').textContent = state?.hostName || 'This screen';
  const wifi = document.querySelector('#tv-wifi-name');
  if (wifi !== document.activeElement) wifi.value = state?.wifiName || '';
  document.querySelector('#pairing-wifi').textContent = state?.wifiName
    ? `Connect your phone to Wi-Fi: ${state.wifiName}` : 'Connect your phone to the same network as the TV.';
  if (!state?.joinUrl || pairingQr.dataset.url === state.joinUrl) return;
  pairingQr.dataset.url = state.joinUrl;
  pairingQr.src = `/api/qr.svg?t=${Date.now()}`;
}

function paintPending(stage) {
  const pending = document.querySelector('#pending');
  const item = currentItem();
  if (stage !== 'saver' || !item || item.playable || state.holdClock) {
    pending.hidden = true;
    return;
  }
  pending.hidden = false;
  if (item.status === 'failed' || item.download === 'failed') pending.textContent = item.error || "This one won't play.";
  else if (item.download === 'downloading') pending.textContent = `Saving a copy · ${Math.round((item.progress || 0) * 100)}%`;
  else if (state.engine?.status === 'installing') pending.textContent = state.engine.detail || 'Preparing the video engine…';
  else pending.textContent = item.error || 'Getting it ready';
}

function paintTimes() {
  const item = currentItem();
  const timed = item?.kind === 'video';
  const duration = timed ? (state?.duration || item.duration || 0) : 0;
  const position = timed ? state?.position || 0 : 0;
  const elapsed = formatTime(position);
  const remain = duration ? formatTime(Math.max(0, duration - position)) : '';
  const width = duration ? `${Math.min(100, (position / duration) * 100)}%` : '0%';
  if (elapsedNode.textContent !== elapsed) elapsedNode.textContent = elapsed;
  if (remainNode.textContent !== remain) remainNode.textContent = remain;
  if (barNode.style.width !== width) barNode.style.width = width;
  if (music.hidden) return;
  const time = `${formatTime(position)} / ${duration ? formatTime(duration) : '–:––'}`;
  if (musicTime.textContent !== time) musicTime.textContent = time;
}

function paintChrome(stage) {
  const item = currentItem();
  const visible = item && stage === 'video';
  document.querySelector('#title').textContent = visible ? item.title : '';
  bylineNode.textContent = visible ? statusLine(item) : '';
  document.querySelector('.transport').classList.toggle('untimed', item?.kind !== 'video');
  music.hidden = stage !== 'audio';
  paintTimes();
  if (music.hidden) return;
  document.querySelector('#music-title').textContent = item.title;
  document.querySelector('#music-artist').textContent = item.author;
  const thumbUrl = item.thumbUrl || '';
  if (art.dataset.src === thumbUrl) return;
  art.dataset.src = thumbUrl;
  art.hidden = true;
  if (thumbUrl) art.src = thumbUrl;
  else art.removeAttribute('src');
}

art.addEventListener('load', () => { art.hidden = false; });

function screenSeconds(item, page) {
  return item.slideSeconds?.[page] ?? item.pageSeconds;
}

function targetVolume() {
  return Number.isFinite(state?.volume) ? state.volume : 0.7;
}

function pauseVideo(video, clear) {
  suppress = true;
  video.pause();
  if (clear) {
    video.removeAttribute('src');
    video.load();
  }
  window.setTimeout(() => { suppress = false; }, 280);
}

function fadeDown(video) {
  const from = video.volume;
  const token = ++mixToken;
  mixing = true;
  const start = performance.now();
  const step = (now) => {
    if (token !== mixToken) return;
    const t = Math.max(0, Math.min(1, (now - start) / FADE_MS));
    video.volume = from * (1 - t);
    if (t < 1) requestAnimationFrame(step);
    else mixing = false;
  };
  requestAnimationFrame(step);
}

function mixTo(outgoing, incoming, target) {
  const token = ++mixToken;
  mixing = true;
  const from = outgoing.volume;
  incoming.volume = 0;
  const start = performance.now();
  const step = (now) => {
    if (token !== mixToken) return;
    const t = Math.max(0, Math.min(1, (now - start) / FADE_MS));
    incoming.volume = target * t;
    outgoing.volume = from * (1 - t);
    if (t < 1) requestAnimationFrame(step);
    else {
      mixing = false;
      incoming.volume = target;
      pauseVideo(outgoing, true);
    }
  };
  requestAnimationFrame(step);
}

function finishLeave(layer) {
  if (layer === shownLayer || layer === pending || !layer.classList.contains('is-leaving')) return;
  layer.classList.remove('is-leaving');
  if (layer.classList.contains('deck')) layer.replaceChildren();
  if (layer.tagName === 'IFRAME') {
    layer.removeAttribute('src');
    delete layer.dataset.src;
  }
  if (layer.tagName === 'VIDEO' && layer !== player) pauseVideo(layer, true);
  else if (layer.tagName === 'VIDEO' && chooseStage() !== 'video' && chooseStage() !== 'audio') pauseVideo(layer, false);
}

function presentLayer(layer) {
  if (shownLayer === layer && layer.classList.contains('is-shown')) return;
  const previous = shownLayer && shownLayer !== layer ? shownLayer : null;
  layer.classList.remove('is-leaving');
  void layer.offsetWidth;
  layer.classList.add('is-shown');
  shownLayer = layer;
  if (!previous) return;
  previous.classList.remove('is-shown');
  previous.classList.add('is-leaving');
  if (previous.tagName === 'VIDEO' && !mixing) fadeDown(previous);
  window.setTimeout(() => finishLeave(previous), FADE_MS + 60);
}

function concealStage() {
  const leaving = shownLayer;
  if (!leaving) {
    if (player && !player.paused && chooseStage() !== 'video' && chooseStage() !== 'audio') pauseVideo(player, false);
    return;
  }
  shownLayer = null;
  leaving.classList.remove('is-shown');
  leaving.classList.add('is-leaving');
  if (leaving.tagName === 'VIDEO' && !mixing) fadeDown(leaving);
  window.setTimeout(() => finishLeave(leaving), FADE_MS + 60);
}

function syncScreensaver(stage) {
  const idle = state.holdClock || !state.nowPlayingId;
  const audioPlaylist = state.screenId || currentItem()?.queuePlaylistId;
  const playlist = state.playlists.find(({ id }) => id === audioPlaylist);
  const items = screensaverItems({
    stage, idle, playlist, screensavers: state.screensavers, scenes: state.scenes, saverPick: state.saverPick,
  });
  const key = JSON.stringify(items.map(({ id, fileUrl, pageUrl, streamUrl, pageSeconds, playSeconds, slideSeconds }) =>
    [id, fileUrl, pageUrl, fileUrl ? null : streamUrl, pageSeconds, playSeconds, slideSeconds]));
  if (key === sceneKey) return;
  sceneKey = key;
  sceneRun += 1;
  clearTimeout(sceneTimer);
  if (!items.length) {
    for (const pane of scenePanes) {
      pane.classList.remove('is-shown');
      pane.querySelector('video')?.pause();
      pane.replaceChildren();
    }
    return;
  }
  void showScene(items, sceneRun, 0, 1);
}

function revealPane(pane, run) {
  if (run !== sceneRun) return;
  pane.classList.add('is-shown');
  const outgoing = scenePanes.find((entry) => entry !== pane);
  outgoing?.classList.remove('is-shown');
  scenePane = scenePanes.indexOf(pane);
  window.setTimeout(() => {
    if (!outgoing || outgoing.classList.contains('is-shown') || run !== sceneRun) return;
    outgoing.querySelector('video')?.pause();
    outgoing.replaceChildren();
  }, FADE_MS + 60);
}

function armScene(items, run, index, page, nextPage) {
  if (run !== sceneRun) return;
  if (items.length === 1 && page === 1 && nextPage === 1) return;
  const nextIndex = nextPage > 1 ? index : (index + 1) % items.length;
  sceneTimer = setTimeout(() => { void showScene(items, run, nextIndex, nextPage); }, screenSeconds(items[index], page) * 1000);
}

function whenReady(node, eventName) {
  return new Promise((resolve) => {
    node.addEventListener(eventName, () => resolve(), { once: true });
    node.addEventListener('error', () => resolve(), { once: true });
  });
}

async function showScene(items, run, index, page) {
  const item = items[index];
  if (item.kind === 'video') {
    showSceneVideo(items, run, index);
    return;
  }
  const incoming = scenePanes.find((pane) => !pane.classList.contains('is-shown')) || scenePanes[(scenePane + 1) % scenePanes.length];
  let view;
  let nextPage = 1;
  let ready = Promise.resolve();
  if (item.kind === 'image') {
    view = h('img', { alt: '' });
    ready = whenReady(view, 'load');
    view.src = item.fileUrl;
  } else if (item.kind === 'html') {
    view = h('iframe', {
      src: item.pageUrl,
      title: item.title,
      sandbox: 'allow-scripts',
      allow: "autoplay 'none'",
      referrerpolicy: 'no-referrer',
    });
    ready = Promise.race([
      whenReady(view, 'load'),
      new Promise((resolve) => { window.setTimeout(resolve, 1800); }),
    ]);
  } else {
    const canvas = h('canvas');
    try {
      const result = await renderPdfPage(canvas, item.fileUrl, page);
      view = canvas;
      if (result.page < result.pages) nextPage = result.page + 1;
    } catch { /* move on if the deck cannot be drawn */ }
  }
  if (run !== sceneRun) return;
  incoming.replaceChildren(...(view ? [view] : []));
  ready.then(() => {
    if (run !== sceneRun) return;
    revealPane(incoming, run);
    armScene(items, run, index, page, nextPage);
  });
}

function showSceneVideo(items, run, index) {
  const item = items[index];
  const incoming = scenePanes.find((pane) => !pane.classList.contains('is-shown')) || scenePanes[(scenePane + 1) % scenePanes.length];
  const video = h('video', { playsinline: true, 'aria-hidden': 'true' });
  video.muted = true;
  video.loop = items.length === 1 && !item.playSeconds;
  let finished = false;
  let revealed = false;
  function reveal() {
    if (revealed || finished || run !== sceneRun) return;
    revealed = true;
    revealPane(incoming, run);
  }
  function advanceVideo(failed = false) {
    if (finished || run !== sceneRun) return;
    finished = true;
    clearTimeout(sceneTimer);
    video.pause();
    if (failed && items.length === 1) {
      incoming.replaceChildren();
      return;
    }
    sceneTimer = setTimeout(() => { void showScene(items, run, (index + 1) % items.length, 1); }, failed ? 2000 : 0);
  }
  video.addEventListener('error', () => advanceVideo(true), { once: true });
  video.addEventListener('ended', () => advanceVideo(), { once: true });
  video.addEventListener('timeupdate', () => {
    if (item.playSeconds && video.currentTime >= item.playSeconds) advanceVideo();
  });
  video.addEventListener('playing', () => {
    if (!finished && run === sceneRun) {
      clearTimeout(sceneTimer);
      reveal();
    }
  }, { once: true });
  incoming.replaceChildren(video);
  video.src = item.fileUrl || item.streamUrl;
  sceneTimer = setTimeout(() => advanceVideo(true), 20000);
  video.play().catch(() => advanceVideo(true));
}

function statusLine(item) {
  if (!item) return '';
  if (item.download === 'downloading') return `Saving a copy · ${Math.round((item.progress || 0) * 100)}%`;
  if (item.download === 'done' && item.kind === 'video') return item.author || 'Saved on this screen';
  if (item.kind === 'slides') {
    const page = (state.slideIndex || 0) + 1;
    return state.slideCount ? `Slide ${page} of ${state.slideCount}` : `Slide ${page}`;
  }
  return item.author || '';
}

function syncMedia(stage) {
  const item = currentItem();
  if (stage !== 'video' && stage !== 'audio' && pending) {
    const incoming = pending;
    pending = null;
    appliedSrc = '';
    pauseVideo(incoming, true);
  }
  if ((stage === 'video' || stage === 'audio') && item) bindVideo(item);
  else if (stage === 'image' && item) bindStill(item);
  else if (stage === 'html' && item) bindFrame(item);
  else if (stage === 'slides' && item) void bindSlides(item);
  else {
    clearTimer();
    concealStage();
  }
  if (state && !pending && !mixing) player.volume = targetVolume();
}

function commitIncoming(video) {
  if (pending !== video) {
    if (player === video && chooseStage() === 'video') presentLayer(video);
    return;
  }
  const outgoing = player;
  pending = null;
  player = video;
  const target = targetVolume();
  if (outgoing !== video && outgoing.currentSrc && !state?.paused && !state?.holdClock) mixTo(outgoing, video, target);
  else {
    video.volume = target;
    if (outgoing !== video) pauseVideo(outgoing, true);
  }
  if (chooseStage() === 'video') presentLayer(video);
  else if (shownLayer && players.includes(shownLayer)) concealStage();
}

function bindVideo(item, recoverySrc = '') {
  clearTimer();
  const fileUrl = item.fileUrl ? new URL(item.fileUrl, location.origin).href : '';
  const streamUrl = item.streamUrl || '';
  const nonce = String(state.playNonce);
  const choice = playbackSource({
    fileUrl: streamFallbackNonce === nonce ? '' : fileUrl, streamUrl, appliedSrc, appliedNonce, playNonce: nonce,
  });
  const src = recoverySrc || choice.src;
  if (!src) return;
  const video = pending || player;
  if (src !== appliedSrc || nonce !== appliedNonce) {
    const outgoing = player;
    const incoming = players.find((entry) => entry !== outgoing) || outgoing;
    // This element may still be fading out from the previous handoff.
    ++mixToken;
    mixing = false;
    outgoing.volume = targetVolume();
    incoming.classList.remove('is-leaving');
    const live = Number.isFinite(outgoing.currentTime) ? outgoing.currentTime : 0;
    const recovering = Number.isFinite(resumeAtOverride) && resumeAtOverride > 0;
    const resumeAt = recovering ? resumeAtOverride : (choice.swap && live > 0 ? live : (state.position || 0));
    resumeAtOverride = null;
    appliedSrc = src;
    appliedNonce = nonce;
    const loadSeek = state.seekNonce;
    localSeek = loadSeek;
    pending = incoming;
    incoming.volume = 0;
    if (!shownLayer && item.thumbUrl) incoming.poster = item.thumbUrl;
    const gentle = choice.swap || recovering;
    const minimum = gentle ? 0.25 : 1;
    const margin = gentle ? 0.25 : 2;
    const isPending = () => pending === incoming && ['video', 'audio'].includes(chooseStage());
    const showPausedFrame = () => {
      if (isPending() && state.paused && !incoming.seeking && incoming.readyState >= 2) commitIncoming(incoming);
    };
    incoming.onloadeddata = showPausedFrame;
    incoming.onseeked = showPausedFrame;
    incoming.onloadedmetadata = () => {
      if (!isPending()) return;
      if (state.seekNonce !== loadSeek) {
        incoming.currentTime = state.seekTo || 0;
      } else if (resumeAt > minimum && Number.isFinite(incoming.duration) && resumeAt < incoming.duration - margin) {
        incoming.currentTime = resumeAt;
      }
      if (!state.paused && !state.holdClock) startPlay(incoming);
      else showPausedFrame();
    };
    incoming.src = src;
    return;
  }
  if (state.seekNonce !== localSeek) {
    localSeek = state.seekNonce;
    suppress = true;
    if (video.readyState >= 1) video.currentTime = state.seekTo || 0;
    window.setTimeout(() => { suppress = false; }, 200);
  }
  if (state.paused) {
    video.pause();
    if (pending) player.pause();
  }
  if (!state.paused && !state.holdClock && video.paused) startPlay(video);
  if (!pending && video.readyState >= 2 && chooseStage() === 'video') presentLayer(video);
}

function startPlay(video = player) {
  const src = video.src;
  const attempt = video.play();
  if (!attempt) return;
  const isCurrent = () => video === (pending || player) && video.src === src;
  attempt.then(() => { if (isCurrent()) gate.hidden = true; }, (error) => {
    if (isCurrent() && error.name === 'NotAllowedError' && !state?.paused && !state?.holdClock) gate.hidden = false;
  });
}

function bindStill(item) {
  const current = stills.find((node) => node.classList.contains('is-shown') && node.dataset.src === item.fileUrl);
  if (!current) {
    const incoming = stills.find((node) => node !== shownLayer) || stills[0];
    const reveal = () => {
      if (chooseStage() !== 'image' || incoming.dataset.src !== item.fileUrl) return;
      presentLayer(incoming);
    };
    if (incoming.dataset.src !== item.fileUrl) {
      incoming.alt = item.title || '';
      incoming.addEventListener('load', reveal, { once: true });
      incoming.addEventListener('error', reveal, { once: true });
      incoming.dataset.src = item.fileUrl;
      incoming.src = item.fileUrl;
    } else reveal();
  }
  if (state.paused || state.holdClock) clearTimer();
  else arm(item.pageSeconds * 1000, `image:${item.id}:${state.playNonce}:${item.pageSeconds}`, () => advance());
}

function bindFrame(item) {
  const current = frames.find((node) => node.classList.contains('is-shown') && node.dataset.src === item.pageUrl);
  if (!current) {
    const incoming = frames.find((node) => node !== shownLayer) || frames[0];
    const reveal = () => {
      if (chooseStage() !== 'html' || incoming.dataset.src !== item.pageUrl) return;
      presentLayer(incoming);
    };
    if (incoming.dataset.src !== item.pageUrl) {
      incoming.title = item.title || 'Page on screen';
      incoming.addEventListener('load', reveal, { once: true });
      incoming.dataset.src = item.pageUrl;
      incoming.src = item.pageUrl;
    } else reveal();
  }
  if (item.hold || state.paused || state.holdClock) clearTimer();
  else arm(item.pageSeconds * 1000, `html:${item.id}:${state.playNonce}:${item.pageSeconds}`, () => advance());
}

async function bindSlides(item) {
  const page = (state.slideIndex || 0) + 1;
  const nonce = state.playNonce;
  const key = `${nonce}:${item.fileUrl}:${page}`;
  const shown = decks.find((node) => node.dataset.key === key && node.classList.contains('is-shown'));
  if (!shown) {
    clearTimer();
    if (deckRender?.key !== key) {
      const canvas = h('canvas');
      deckRender = { key, canvas, result: renderPdfPage(canvas, item.fileUrl, page) };
    }
    const rendering = deckRender;
    const incoming = decks.find((node) => node !== shownLayer) || decks[0];
    try {
      const result = await rendering.result;
      if (chooseStage() !== 'slides' || state.playNonce !== nonce || state.slideIndex + 1 !== page) return;
      incoming.dataset.key = key;
      if (incoming.firstChild !== rendering.canvas) incoming.replaceChildren(rendering.canvas);
      presentLayer(incoming);
      if (state.slideCount !== result.pages) {
        command('/api/presenter', { action: 'ready', id: item.id, playNonce: nonce, pageCount: result.pages }).catch(() => {});
      }
    } catch {
      if (chooseStage() !== 'slides' || state.playNonce !== nonce) return;
      document.querySelector('#pending').hidden = false;
      document.querySelector('#pending').textContent = "This deck couldn't be drawn.";
      return;
    }
  }
  if (state.paused || state.holdClock || !state.slideAutoAdvance || !state.slideCount) {
    clearTimer();
    return;
  }
  const seconds = screenSeconds(currentItem(), page);
  const slideRevision = state.slideRevision;
  arm(seconds * 1000, `slides:${key}:${seconds}:${slideRevision}`, () => {
    command('/api/presenter', { action: 'advance', id: item.id, playNonce: nonce, slideRevision }).catch(() => {});
  });
}

function arm(ms, key, done) {
  if (timerFor === key) return;
  timerFor = key;
  clearTimeout(stageTimer);
  stageTimer = setTimeout(() => {
    timerFor = '';
    done();
  }, ms);
}

function clearTimer() {
  timerFor = '';
  clearTimeout(stageTimer);
}

function advance() {
  command('/api/transport', { action: 'ended', playNonce: state?.playNonce }).catch(() => {});
}

function paintOverlay() {
  const list = document.querySelector('#overlay-list');
  const items = activeItems();
  list.replaceChildren(...items.map((item) => {
    const current = item.id === state.nowPlayingId && !state.holdClock;
    return h('li', {},
      h('button', {
        class: 'row',
        type: 'button',
        'aria-current': current ? 'true' : null,
        click: () => command('/api/play', { id: item.id }).catch(() => {}),
      },
        item.thumbUrl ? h('img', { class: 'thumb', src: item.thumbUrl, alt: '' }) : h('span', { class: 'thumb' }),
        h('span', {}, item.title || 'Untitled'),
        current ? h('span', { class: 'overlay-status' }, state.paused ? 'Paused' : item.playable ? 'Playing' : 'Loading') : null));
  }));
  const rows = [...list.querySelectorAll('button')];
  rows[overlayIndex]?.focus();
  if (!rows.length) list.append(h('li', {}, 'Nothing queued.'));
}

function poke() {
  document.body.classList.remove('quiet', 'idle-cursor');
  clearTimeout(chromeTimer);
  const stage = document.body.dataset.stage;
  const picture = stage === 'image' || stage === 'html' || stage === 'slides';
  if (sheet.open || overlayOpen || stage === 'audio' || stage === 'saver') return;
  if (state?.paused && !picture) return;
  chromeTimer = setTimeout(() => {
    if (state?.paused && !picture) return;
    document.body.classList.add('quiet', 'idle-cursor');
  }, picture ? 1600 : 4000);
}

function wake() {
  if (state?.paused) pausedSince = Date.now();
  poke();
  if (state) apply(state);
}

for (const video of players) {
  video.addEventListener('timeupdate', () => {
    if (video !== player || suppress || !state || state.paused || state.holdClock) return;
    if (!(Number.isFinite(video.currentTime) && video.currentTime > 0)) return;
    const stage = document.body.dataset.stage;
    if (stage === 'video' || stage === 'audio') {
      state.position = video.currentTime;
      if (Number.isFinite(video.duration) && video.duration > 0) state.duration = video.duration;
      paintTimes();
    }
    const now = Date.now();
    if (now - (video._sent || 0) < 1000) return;
    video._sent = now;
    command('/api/transport', {
      action: 'tick',
      playNonce: state.playNonce,
      position: video.currentTime,
      duration: video.duration || 0,
    }).catch(() => {});
  });
  video.addEventListener('ended', () => { if (video === player && !suppress) advance(); });
  video.addEventListener('pause', () => {
    if (video === player && !suppress && state && !state.paused && !state.holdClock) {
      command('/api/transport', { action: 'pause' }).catch(() => {});
    }
  });
  video.addEventListener('playing', () => {
    if (video !== (pending || player) || !['video', 'audio'].includes(chooseStage())) return;
    const item = currentItem();
    if (item) retries.delete(item.id);
    commitIncoming(video);
  });
  video.addEventListener('error', () => {
    if (video !== (pending || player) || !['video', 'audio'].includes(chooseStage())) return;
    const item = currentItem();
    if (!item || !state || state.holdClock) return;
    const fileUrl = item.fileUrl ? new URL(item.fileUrl, location.origin).href : '';
    const nonce = String(state.playNonce);
    const decision = playbackRecovery({
      fileUrl: streamFallbackNonce === nonce ? '' : fileUrl,
      streamUrl: item.streamUrl || '',
      currentSrc: video.currentSrc || video.src,
      download: item.download,
      reloads: retries.get(item.id) || 0,
    });
    if (decision.action === 'use' || decision.action === 'reload') {
      retries.set(item.id, (retries.get(item.id) || 0) + 1);
      resumeAtOverride = video.currentTime > 0 ? video.currentTime : (state.position || 0);
      if (fileUrl && decision.src !== fileUrl) streamFallbackNonce = nonce;
      appliedSrc = '';
      bindVideo(item, decision.src);
      return;
    }
    if (decision.action === 'retry') {
      const count = (retries.get(item.id) || 0) + 1;
      retries.set(item.id, count);
      if (count <= 2) command('/api/items/retry', { id: item.id }).catch(() => {});
    }
  });
  video.addEventListener('click', () => {
    if (video !== player || document.body.classList.contains('is-saver')) return;
    command('/api/transport', { action: 'toggle' }).catch(() => {});
    poke();
  });
}
gate.addEventListener('click', () => { gate.hidden = true; startPlay(pending || player); });

function showResetPanel(show) {
  resetPanel.hidden = !show;
  reset.setAttribute('aria-expanded', String(show));
}

function showControls(setup = false) {
  if (sheet.open) return;
  openedForSetup = setup;
  overlayOpen = false;
  overlay.hidden = true;
  controlsStatus.textContent = '';
  showResetPanel(false);
  document.querySelector('#sheet-title').textContent = setup ? 'Pair a phone' : 'TV settings';
  paintPairing();
  sheet.showModal();
  poke();
}

async function stopPlayback() {
  try {
    await command('/api/transport', { action: 'stop' });
    controlsStatus.textContent = 'Playback stopped.';
    if (sheet.open) document.querySelector('#close-sheet').focus();
  } catch (error) {
    showControls();
    controlsStatus.textContent = error.message;
  }
}

document.querySelector('#tv-settings').addEventListener('click', () => showControls());
document.querySelector('#wifi-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const details = event.currentTarget.closest('details');
  try {
    await command('/api/settings', { wifiName: document.querySelector('#tv-wifi-name').value });
    details.open = false;
  } catch (error) {
    controlsStatus.textContent = error.message;
  }
});
document.querySelector('#close-sheet').addEventListener('click', () => sheet.close());
sheet.addEventListener('close', poke);
document.querySelector('#tv-stop').addEventListener('click', stopPlayback);
reset.addEventListener('click', () => {
  showResetPanel(true);
  document.querySelector('#cancel-reset').focus();
});
document.querySelector('#cancel-reset').addEventListener('click', () => {
  showResetPanel(false);
  reset.focus();
});
document.querySelector('#confirm-reset').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await command('/api/session/reset');
    showResetPanel(false);
    reset.focus();
    controlsStatus.textContent = 'Phones disconnected. Scan the new QR code to pair.';
  } catch (error) {
    controlsStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
document.querySelector('#saver').addEventListener('pointerdown', (event) => {
  if (event.target.closest('button')) return;
  if (!state?.holdClock) wake();
});
window.addEventListener('pointermove', poke);
window.addEventListener('keydown', (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (state?.blackoutActive) {
    if (event.key === 'Escape' && !event.repeat) command('/api/quiet-hours/wake').catch(() => {});
    return;
  }
  if (event.target instanceof HTMLInputElement) return;
  poke();
  const key = event.key.toLowerCase();
  if (key === 'c') {
    if (sheet.open) sheet.close();
    else showControls();
    return;
  }
  if (key === 's' || event.key === 'MediaStop') {
    if (!event.repeat) void stopPlayback();
    return;
  }
  if (sheet.open) return;
  if (event.key === 'Escape') {
    if (overlayOpen) { overlayOpen = false; if (state) apply(state); return; }
  }
  if (event.key === 'm' || event.key === 'M') {
    const next = state?.volume > 0 ? 0 : audible || 0.7;
    command('/api/transport', { action: 'volume', volume: next }).catch(() => {});
    return;
  }
  if (event.key === 'ArrowUp' && !overlayOpen) {
    overlayOpen = true;
    overlayIndex = Math.max(0, activeItems().findIndex((item) => item.id === state?.nowPlayingId));
    if (state) apply(state);
    return;
  }
  if (overlayOpen) {
    const items = activeItems();
    if (event.key === 'ArrowDown') overlayIndex = Math.min(items.length - 1, overlayIndex + 1);
    if (event.key === 'ArrowUp') overlayIndex = Math.max(0, overlayIndex - 1);
    if (event.key === 'Enter') command('/api/play', { id: items[overlayIndex]?.id }).catch(() => {});
    if (event.key === 'Backspace') command('/api/items/remove', { id: items[overlayIndex]?.id }).catch(() => {});
    apply(state);
    event.preventDefault();
    return;
  }
  if (event.key === ' ') {
    if (event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    command('/api/transport', { action: 'toggle' }).catch(() => {});
  } else if (event.key === 'ArrowRight') {
    command('/api/transport', { action: 'seek', position: (state?.position || 0) + 10 }).catch(() => {});
  } else if (event.key === 'ArrowLeft') {
    command('/api/transport', { action: 'seek', position: Math.max(0, (state?.position || 0) - 10) }).catch(() => {});
  } else if (event.key === 'n' || event.key === 'MediaTrackNext') {
    command('/api/transport', { action: 'next' }).catch(() => {});
  } else if (event.key === 'p' || event.key === 'MediaTrackPrevious') {
    command('/api/transport', { action: 'previous' }).catch(() => {});
  }
});

setInterval(() => {
  if (state?.blackoutActive) return;
  paintClock();
  if (state?.paused && pausedSince && Date.now() - pausedSince > 60_000 && !document.body.classList.contains('is-saver')) apply(state);
}, 1000);

connect(apply, () => {}, applyProgress);
if (new URLSearchParams(location.search).has('sheet')) showControls();
poke();
