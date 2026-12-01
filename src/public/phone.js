import { h } from './dom.js';
import { screensaverItems } from './scenes.js';
import { formatTime } from './format.js';
import { command, connect, getToken, setToken } from './net.js';

const pair = document.querySelector('#pair');
const app = document.querySelector('#app');
const notice = document.querySelector('#notice');
const addDialog = document.querySelector('#add-dialog');
const addUrl = document.querySelector('#add-url');
const addListButton = document.querySelector('#add-list');
const addPicks = document.querySelector('#add-picks');
const addError = document.querySelector('#add-error');
const dialog = document.querySelector('#phone-dialog');
const dialogName = document.querySelector('#dialog-name');
const destinationSelect = document.querySelector('#dialog-destination');
let destinationChoice = 0;
const dialogSubmit = document.querySelector('#dialog-submit');
const dialogError = document.querySelector('#dialog-error');
const placeInput = document.querySelector('#place');
const placeResults = document.querySelector('#place-results');
const placeStatus = document.querySelector('#place-status');
const popup = document.querySelector('#actions-popup');
const GLOBAL_SCREENSAVERS = 'global-screensavers';
const pages = ['now', 'queue', 'library', 'room'];

let state = null;
let openId = null;
let libraryTab = 'playlists';
let libraryPane = 'items';
let popupTrigger = null;
let slideTimingId = null;
let signature = '';
let scrubbing = false;
let link = null;
let page = 'queue';
let queuePane = 'playback';
let routed = pages.includes(location.hash.slice(1));
let dialogAction = null;
let addTarget = null;
let noticeTimer = 0;
let placeSearchTimer;
let placeSearchVersion = 0;
let placeChoices = [];
let activePlace = -1;

function note(message = '') {
  notice.textContent = message;
  clearTimeout(noticeTimer);
  if (!message) return;
  noticeTimer = setTimeout(() => {
    if (notice.textContent === message) notice.textContent = '';
  }, 4500);
}

function findItem(id) {
  if (!state || !id) return null;
  return [...state.items, ...state.screensavers, ...state.uploads, ...state.downloads,
    ...state.schedule.flatMap(({ item }) => item ? [item] : []),
    ...state.playlists.flatMap((playlist) => playlist.items)].find((item) => item.id === id) || null;
}

function pack(item) {
  return [item.id, item.kind, item.title, item.status, item.download, item.error, item.playable,
    item.pageSeconds, item.playSeconds, JSON.stringify(item.slideSeconds), item.hold, item.fileName,
    item.author, item.screensaver, item.audioOnly, item.playAsAudio, item.repeat, item.queueGroupId, item.queuePlaylistName].join(':');
}

function sign(next) {
  return [
    next.nowPlayingId, next.screenId, next.holdClock, next.showClock, next.paused, next.loop, next.openAtLogin, next.units,
    next.engine?.status, next.engine?.office, next.engine?.detail, next.fullscreen, next.place?.name, next.cookies, next.wifiName, next.diskLow,
    next.items.map(pack).join('|'),
    next.screensavers.map(pack).join('|'),
    next.uploads.map(pack).join('|'),
    next.downloads.map(pack).join('|'),
    next.activeScheduleId, next.playbackLoop, next.scheduleTimeZone,
    next.schedule.map(({ id, start, end, loop, playlistId, item }) => [id, start, end, loop, playlistId, item && pack(item)].join(':')).join('|'),
    next.saverPick,
    next.playlists.map((playlist) => `${playlist.id}:${playlist.name}:${playlist.saverPick || ''}:${playlist.items.map(pack).join(',')}`).join(';'),
    openId, libraryTab, libraryPane,
  ].join('~');
}

function artUrl(item) {
  if (!item) return '';
  const url = item.thumbUrl || (item.kind === 'image' ? item.fileUrl : '');
  const token = getToken();
  return url && token ? `${url}?token=${encodeURIComponent(token)}` : (url || '');
}

const mediaIcons = {
  audio: ['Audio', 'M9 18V6l11-2v12M9 18a3 2 0 1 1-6 0 3 2 0 0 1 6 0Zm11-2a3 2 0 1 1-6 0 3 2 0 0 1 6 0Z'],
  image: ['Picture', 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6m-5-9h.01'],
  video: ['Video', 'M3 5h18v14H3zM10 9l5 3-5 3z'],
  html: ['Web page', 'M3 5h18v14H3zM3 9h18'],
  slides: ['Slides', 'M4 4h16v12H4zM12 16v4m-4 0h8'],
  scene: ['Screensaver', 'M4 5h16v11H4zM9 19h6M12 8.2l.7 1.5 1.6.2-1.2 1.1.3 1.6L12 11.8l-1.4.8.3-1.6-1.2-1.1 1.6-.2z'],
  playlist: ['Playlist', 'M4 7h16M4 12h16M4 17h10'],
};

function markFor(item) {
  if (item?.sceneId || item?.builtin) return { kind: 'scene' };
  return item || { kind: 'video' };
}

function kindName(item) {
  const marked = markFor(item);
  const kind = marked.kind === 'scene' || marked.kind === 'playlist' ? marked.kind
    : marked.audioOnly || marked.playAsAudio ? 'audio' : marked.kind;
  return (mediaIcons[kind] || mediaIcons.video)[0];
}

function mediaKindIcon(item) {
  const marked = markFor(item);
  const kind = marked.kind === 'scene' || marked.kind === 'playlist' ? marked.kind
    : marked.audioOnly || marked.playAsAudio ? 'audio' : marked.kind;
  const [label, outline] = mediaIcons[kind] || mediaIcons.video;
  const namespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(namespace, 'svg');
  icon.setAttribute('class', 'media-kind');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('role', 'img');
  icon.setAttribute('aria-label', label);
  const path = document.createElementNS(namespace, 'path');
  path.setAttribute('d', outline);
  icon.append(path);
  return icon;
}

function kindLine(item, line, progressId) {
  return h('p', { class: 'meta kind-meta' },
    mediaKindIcon(markFor(item)),
    h('span', progressId ? { 'data-progress': progressId } : {}, line));
}

function setKindLine(node, item, line) {
  if (!node) return;
  const wanted = node.querySelector('.media-kind')?.getAttribute('aria-label');
  const label = kindName(item);
  const text = node.querySelector(':scope > span');
  if (!text || wanted !== label) {
    node.classList.add('kind-meta');
    node.replaceChildren(mediaKindIcon(markFor(item)), h('span', {}, line));
    return;
  }
  if (text.textContent !== line) text.textContent = line;
}

document.addEventListener('contextmenu', (event) => {
  if (event.target.closest('input, textarea')) return;
  event.preventDefault();
});

function showPair(message = '') {
  closePopup();
  pair.hidden = false;
  app.hidden = true;
  document.querySelector('#pair-error').textContent = message;
}

function showApp() {
  pair.hidden = true;
  app.hidden = false;
}

function showPage(next) {
  closePopup();
  page = pages.includes(next) ? next : 'queue';
  for (const name of pages) document.querySelector(`#page-${name}`).hidden = name !== page;
  for (const button of document.querySelectorAll('[data-tab]')) {
    button.setAttribute('aria-current', button.dataset.tab === page ? 'true' : 'false');
  }
  const hash = `#${page}`;
  if (location.hash !== hash) history.replaceState({}, '', `${location.pathname}${location.search}${hash}`);
  if (state) paintLive();
}

async function submitCode(code) {
  const error = document.querySelector('#pair-error');
  error.textContent = '';
  try {
    const result = await command('/api/pair', { code });
    setToken(result.token);
    showApp();
    link?.restart();
    history.replaceState({}, '', `${location.pathname}${location.hash}`);
  } catch (err) {
    showPair(err.message);
    document.querySelector('#digits').classList.remove('shake');
    requestAnimationFrame(() => document.querySelector('#digits').classList.add('shake'));
    for (const input of document.querySelectorAll('#digits input')) input.value = '';
    document.querySelector('#digits input')?.focus();
  }
}

function mountDigits() {
  const box = document.querySelector('#digits');
  const inputs = [];
  for (let index = 0; index < 4; index += 1) {
    const input = h('input', {
      inputmode: 'numeric',
      maxlength: '1',
      autocomplete: 'off',
      'aria-label': `Digit ${index + 1}`,
    });
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(-1);
      if (input.value && inputs[index + 1]) inputs[index + 1].focus();
      const code = inputs.map((entry) => entry.value).join('');
      if (code.length === 4) submitCode(code);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Backspace' && !input.value && inputs[index - 1]) inputs[index - 1].focus();
    });
    input.addEventListener('paste', (event) => {
      const text = (event.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 4);
      if (!text) return;
      event.preventDefault();
      [...text].forEach((char, digit) => { if (inputs[digit]) inputs[digit].value = char; });
      if (text.length === 4) submitCode(text);
    });
    inputs.push(input);
  }
  box.replaceChildren(...inputs);
  inputs[0].focus();
}

let uploadWhere = 'queue';

async function uploadFile(input) {
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const body = new FormData();
  body.append('file', file);
  if (uploadWhere === 'files') body.append('libraryOnly', 'true');
  note('');
  const token = localStorage.getItem('hearth.token');
  try {
    const response = await fetch('/api/upload', { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) note(data.error || 'Upload failed.');
    else if (uploadWhere !== 'files') showPage('queue');
  } catch {
    note('Upload failed.');
  }
}

function meta(item, { fetching = true } = {}) {
  if (item.status === 'failed' || (item.download === 'failed' && !item.playable)) return item.error || "Didn't play";
  const bits = [];
  if (item.screensaver && item.audioOnly) bits.push('Audio has no picture');
  if (item.author) bits.push(item.author);
  if (item.kind === 'video' && item.duration) bits.push(formatTime(item.duration));
  if (item.playSeconds) bits.push(`Limit ${formatTime(item.playSeconds)}`);
  if (item.kind === 'html') bits.push(item.hold && !item.screensaver ? 'Holds' : `${item.pageSeconds}s`);
  if (item.kind === 'image') bits.push(`${item.pageSeconds}s`);
  if (item.kind === 'slides') bits.push(`${item.pageSeconds}s per slide`);
  if (item.download === 'downloading') bits.push(`Saving ${Math.round((item.progress || 0) * 100)}%`);
  else if (item.download === 'done' && item.kind === 'video') bits.push('Saved');
  else if (fetching && (item.status === 'queued' || item.status === 'resolving')) bits.push('Fetching');
  return bits.join(' · ');
}

function letter(item) {
  return (item?.title || '?').slice(0, 1).toUpperCase();
}

function thumb(item) {
  const url = artUrl(item);
  if (!url) return h('span', { class: 'ph', 'aria-hidden': 'true' }, letter(item));
  const image = h('img', { class: 'thumb', src: url, alt: '' });
  image.addEventListener('error', () => {
    image.replaceWith(h('span', { class: 'ph', 'aria-hidden': 'true' }, letter(item)));
  });
  return image;
}

function action(label, onClick, className) {
  return h('button', {
    type: 'button',
    class: className || 'textish',
    click: (event) => Promise.resolve(onClick(event)).catch((error) => { note(error.message); }),
  }, label);
}

function openDialog({ title, copy = '', value, fieldLabel = 'Item name', destinations, selectLabel = 'Destination', label, danger = false, submit }) {
  dialogAction = submit;
  document.querySelector('#dialog-title').textContent = title;
  document.querySelector('#dialog-copy').textContent = copy;
  document.querySelector('#dialog-name-label').hidden = value == null;
  document.querySelector('#dialog-field-label').textContent = fieldLabel;
  dialogName.required = value != null;
  dialogName.value = value ?? '';
  destinationSelect.parentElement.hidden = !destinations;
  document.querySelector('#dialog-select-label').textContent = selectLabel;
  destinationChoice = destinations ? null : 0;
  let lastGroup = null;
  const choices = [];
  for (const [index, entry] of (destinations || []).entries()) {
    const group = typeof entry === 'string' ? null : entry.group;
    if (group && group !== lastGroup) {
      choices.push(h('p', { class: 'choice-label' }, group));
      lastGroup = group;
    }
    choices.push(h('button', {
      type: 'button', class: 'choice', role: 'option', 'data-value': String(index),
      'aria-selected': 'false',
      click: () => {
        destinationChoice = index;
        for (const button of destinationSelect.querySelectorAll('.choice')) {
          button.setAttribute('aria-selected', String(Number(button.dataset.value) === index));
        }
      },
    }, typeof entry === 'string' ? entry : entry.name));
  }
  destinationSelect.replaceChildren(...choices);
  dialogSubmit.textContent = label;
  dialogSubmit.classList.toggle('danger', danger);
  dialogError.hidden = true;
  dialog.showModal();
  if (value != null) {
    dialogName.focus();
    dialogName.select();
  } else dialog.focus();
}

document.querySelector('#dialog-cancel').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', (event) => {
  if (dialogSubmit.disabled) event.preventDefault();
});
document.querySelector('#dialog-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (dialogSubmit.disabled) return;
  const value = dialogName.value.trim();
  if (dialogName.required && !value) {
    dialogError.textContent = 'Enter a name.';
    dialogError.hidden = false;
    return;
  }
  if (!destinationSelect.parentElement.hidden && destinationChoice == null) {
    dialogError.textContent = 'Choose one.';
    dialogError.hidden = false;
    return;
  }
  const cancel = document.querySelector('#dialog-cancel');
  dialogSubmit.disabled = true;
  cancel.disabled = true;
  dialogError.hidden = true;
  try {
    await dialogAction(destinationSelect.parentElement.hidden ? value : destinationChoice);
    dialog.close();
  } catch (error) {
    dialogError.textContent = error.message;
    dialogError.hidden = false;
  } finally {
    dialogSubmit.disabled = false;
    cancel.disabled = false;
  }
});

function numberInput(value, max, label, attrs) {
  return h('input', {
    class: 'seconds',
    type: 'number',
    min: 1,
    max,
    value,
    'aria-label': label,
    ...attrs,
  });
}

function patchTiming(item, patch) {
  return command('/api/items/patch', { id: item.id, ...patch });
}

function timingInput(item, label, value, max, save, attrs) {
  return h('label', { class: 'hold' }, label, numberInput(value, max, `${label} for ${item.title}`, {
    ...attrs,
    change: async (event) => {
      const input = event.currentTarget;
      if (!input.reportValidity()) return;
      try {
        await save(input.value === '' ? null : input.valueAsNumber);
      } catch (error) {
        note(error.message);
      } finally {
        // State updates replace the input. Restore it if the value was rejected or unchanged.
        input.value = value ?? '';
      }
    },
  }));
}

function slideTimings(item) {
  const slide = numberInput('', 10000, 'Slide number', { required: true, placeholder: 'Slide' });
  const seconds = numberInput('', 3600, 'Override seconds', { required: true, placeholder: 'Seconds' });
  const overrides = Object.entries(item.slideSeconds || {});
  return h('div', { class: 'slide-timings' },
    ...overrides.map(([page, duration]) => h('div', { class: 'timing-controls' },
      timingInput(item, `Slide ${page} seconds`, duration, 3600,
        (value) => patchTiming(item, { slideTiming: { page: Number(page), seconds: value } }), { required: true }),
      action('Use default', () => patchTiming(item, { slideTiming: { page: Number(page), seconds: null } })))),
    h('form', {
      class: 'timing-controls',
      submit: async (event) => {
        event.preventDefault();
        try {
          await patchTiming(item, { slideTiming: { page: slide.valueAsNumber, seconds: seconds.valueAsNumber } });
          slide.value = '';
          seconds.value = '';
        } catch (error) {
          note(error.message);
        }
      },
    }, slide, seconds, h('button', { class: 'textish', type: 'submit' }, 'Set slide time')));
}

function timing(item) {
  if (item.kind === 'video') {
    return timingInput(item, 'Limit in seconds', item.playSeconds ?? '', 86400,
      (seconds) => patchTiming(item, { playSeconds: seconds }), { placeholder: 'Full length', class: 'seconds limit' });
  }
  const canHold = item.kind === 'html' && !item.screensaver;
  const perSlide = item.kind === 'slides';
  const overrides = perSlide ? slideTimings(item) : null;
  if (overrides) overrides.hidden = slideTimingId !== item.id;
  return h('div', { class: 'item-timing' },
    h('div', { class: 'timing-controls' },
      canHold ? itemOption(item, 'hold', 'Hold on screen') : null,
      canHold && item.hold ? null : timingInput(item, perSlide ? 'Seconds per slide' : 'Seconds on screen', item.pageSeconds, 3600,
        (seconds) => patchTiming(item, { pageSeconds: seconds }), { required: true }),
      perSlide ? h('button', {
        class: 'textish',
        type: 'button',
        'aria-expanded': slideTimingId === item.id ? 'true' : 'false',
        click: (event) => {
          slideTimingId = slideTimingId === item.id ? null : item.id;
          overrides.hidden = slideTimingId !== item.id;
          event.currentTarget.setAttribute('aria-expanded', String(!overrides.hidden));
        },
      }, 'Slide overrides') : null),
    overrides);
}

function itemOption(item, key, label) {
  return h('label', { class: 'hold' },
    h('input', {
      type: 'checkbox',
      checked: item[key],
      'aria-label': `${label} for ${item.title}`,
      change: async (event) => {
        const input = event.currentTarget;
        try {
          await command('/api/items/patch', { id: item.id, [key]: input.checked });
        } catch (error) {
          input.checked = Boolean(item[key]);
          note(error.message);
        }
      },
    }),
    label);
}

function dots() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<circle cx="6" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="18" cy="12" r="1.6" fill="currentColor"/>';
  return svg;
}

function repeatButton(item) {
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = '<path d="m16 3 4 4-4 4M20 7H7a3 3 0 0 0-3 3v2m4 9-4-4 4-4m-4 4h13a3 3 0 0 0 3-3v-2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>';
  return h('button', {
    class: 'repeat',
    type: 'button',
    'aria-label': `Loop ${item.title}`,
    'aria-pressed': String(Boolean(item.repeat)),
    title: item.repeat ? 'Turn off loop for this item' : 'Loop this item',
    click: () => command('/api/items/patch', { id: item.id, repeat: !item.repeat })
      .catch((error) => { note(error.message); }),
  }, icon);
}

function closePopup() {
  if (popup.matches(':popover-open')) popup.hidePopover();
  popupTrigger?.setAttribute('aria-expanded', 'false');
  popupTrigger = null;
}

popup.addEventListener('toggle', () => {
  if (!popup.matches(':popover-open')) closePopup();
});
window.addEventListener('resize', positionPopup);
document.addEventListener('scroll', (event) => {
  if (!popup.contains(event.target)) positionPopup();
}, true);

function positionPopup() {
  if (!popupTrigger || !popup.matches(':popover-open')) return;
  const anchor = popupTrigger.getBoundingClientRect();
  if (!popupTrigger.isConnected || anchor.bottom <= 0 || anchor.top >= innerHeight) {
    closePopup();
    return;
  }
  const { width, height } = popup.getBoundingClientRect();
  popup.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, anchor.right - width))}px`;
  const top = anchor.bottom + 6 + height <= innerHeight - 8 ? anchor.bottom + 6 : anchor.top - height - 6;
  popup.style.top = `${Math.max(8, top)}px`;
}

function popupButton(label, contents, className = 'more') {
  return h('button', {
    class: className,
    type: 'button',
    'aria-label': label,
    'aria-controls': 'actions-popup',
    'aria-expanded': 'false',
    click: (event) => {
      const button = event.currentTarget;
      if (popupTrigger === button && popup.matches(':popover-open')) {
        closePopup();
        return;
      }
      closePopup();
      popup.replaceChildren(...contents());
      popupTrigger = button;
      button.setAttribute('aria-expanded', 'true');
      popup.showPopover();
      positionPopup();
      popup.querySelector('button, input')?.focus({ preventScroll: true });
    },
  }, dots());
}

function itemActions(item, owner, current) {
  const patch = (fields) => command('/api/items/patch', { id: item.id, ...fields });
  const more = [];
  more.push(popupAction('Rename', () => openDialog({
    title: 'Rename item', value: item.title.slice(0, 80), label: 'Save', submit: (title) => patch({ title }),
  })));
  if (!current && !item.screensaver) more.push(popupAction('Play next', () => command('/api/items/next', { id: item.id })));
  if (!item.screensaver && item.kind === 'video' && !item.audioOnly) {
    more.push(popupAction(item.playAsAudio ? 'Play as video' : 'Play as audio', () => patch({ playAsAudio: !item.playAsAudio })));
  }
  if (owner && owner !== GLOBAL_SCREENSAVERS && (item.screensaver || !item.audioOnly)) {
    more.push(popupAction(item.screensaver ? 'Move to playlist items' : 'Move to screensavers', () => patch({ screensaver: !item.screensaver })));
  }
  if (item.status === 'failed' || item.download === 'failed') more.push(popupAction('Retry', () => command('/api/items/retry', { id: item.id })));
  more.push(h('div', { class: 'popup-timing' }, timing(item)));
  more.push(popupAction('Remove', () => openDialog({
    title: 'Remove item?', copy: item.title, label: 'Remove', danger: true,
    submit: () => command('/api/items/remove', { id: item.id }),
  }), true));
  return more;
}

function popupAction(label, callback, danger = false) {
  return action(label, () => {
    const trigger = popupTrigger;
    closePopup();
    trigger?.focus({ preventScroll: true });
    return callback();
  }, danger ? 'popup-action danger-text' : 'popup-action');
}

let openSwipe = null;

function closeOpenSwipe() {
  if (!openSwipe) return;
  openSwipe.face.style.transform = '';
  openSwipe.face.classList.remove('is-dragging');
  delete openSwipe.row.dataset.open;
  delete openSwipe.row.dataset.side;
  delete openSwipe.row.dataset.commit;
  openSwipe.under.setAttribute('aria-hidden', 'true');
  openSwipe = null;
}

function swipeIcon(kind) {
  const id = kind === 'delete' ? 'icon-delete' : kind === 'play' ? 'play-icon' : 'icon-queue-next';
  return document.querySelector(`#${id}`).content.cloneNode(true);
}

function swipeWrap(className, children, { next, remove, nextLabel = 'Next' } = {}) {
  const run = (action) => {
    closeOpenSwipe();
    return Promise.resolve(action()).catch((error) => note(error.message));
  };
  const under = h('div', { class: 'swipe-under', 'aria-hidden': 'true' },
    next ? h('button', {
      type: 'button', class: 'swipe-btn swipe-next', tabindex: '-1',
      'aria-label': nextLabel === 'Play' ? 'Play' : 'Queue next',
      click: () => run(next),
    }, swipeIcon(nextLabel === 'Play' ? 'play' : 'next')) : null,
    remove ? h('button', {
      type: 'button', class: 'swipe-btn swipe-delete', tabindex: '-1',
      'aria-label': 'Delete',
      click: () => run(remove),
    }, swipeIcon('delete')) : null);
  const face = h('div', { class: 'swipe-face' }, ...children.filter(Boolean));
  const row = h('li', { class: `${className} swipeable` }, under, face);
  let startX = 0;
  let startY = 0;
  let dx = 0;
  let dragging = false;
  let axis = '';
  let pointer = null;
  let suppressClick = false;
  const settle = (open) => {
    face.style.transform = open ? `translateX(${open}px)` : '';
    if (!open) {
      delete row.dataset.open;
      delete row.dataset.side;
      delete row.dataset.commit;
      under.setAttribute('aria-hidden', 'true');
      if (openSwipe?.face === face) openSwipe = null;
      return;
    }
    row.dataset.open = open < 0 ? 'delete' : 'next';
    row.dataset.side = row.dataset.open;
    delete row.dataset.commit;
    under.setAttribute('aria-hidden', 'false');
    openSwipe = { face, row, under };
  };
  face.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if (event.target.closest('.repeat, .play-list, input, select, textarea')) return;
    if (openSwipe && openSwipe.face !== face) closeOpenSwipe();
    startX = event.clientX;
    startY = event.clientY;
    dx = 0;
    dragging = true;
    axis = '';
    pointer = event.pointerId;
    suppressClick = false;
  });
  face.addEventListener('pointermove', (event) => {
    if (!dragging || event.pointerId !== pointer) return;
    const x = event.clientX - startX;
    const y = event.clientY - startY;
    if (!axis) {
      if (Math.abs(x) < 8 && Math.abs(y) < 8) return;
      if (Math.abs(y) > Math.abs(x)) { dragging = false; return; }
      axis = 'x';
      face.classList.add('is-dragging');
      face.setPointerCapture(pointer);
      under.setAttribute('aria-hidden', 'false');
    }
    const width = Math.max(row.getBoundingClientRect().width, 1);
    let nextX = x;
    if (!next) nextX = Math.min(0, nextX);
    if (!remove) nextX = Math.max(0, nextX);
    dx = Math.max(-width, Math.min(width, nextX));
    const commitAt = Math.min(width * 0.72, Math.max(Math.min(88, width * 0.34) + 48, width * 0.5));
    row.dataset.side = dx > 0 ? 'next' : dx < 0 ? 'delete' : '';
    if (Math.abs(dx) >= commitAt) row.dataset.commit = 'true';
    else delete row.dataset.commit;
    face.style.transform = `translateX(${dx}px)`;
  });
  const end = (event) => {
    if (!dragging || event.pointerId !== pointer) return;
    dragging = false;
    face.classList.remove('is-dragging');
    if (axis !== 'x') return;
    suppressClick = true;
    if (event.type === 'pointercancel') {
      settle(0);
      return;
    }
    const width = Math.max(row.getBoundingClientRect().width, 1);
    const openAt = Math.min(88, width * 0.34);
    const commitAt = Math.min(width * 0.72, Math.max(openAt + 48, width * 0.5));
    if (Math.abs(dx) >= commitAt) {
      const action = dx > 0 ? next : remove;
      if (openSwipe?.face === face) openSwipe = null;
      face.style.transform = `translateX(${Math.sign(dx) * width}px)`;
      window.setTimeout(() => {
        Promise.resolve(action()).catch((error) => {
          note(error.message);
          settle(0);
        });
      }, 180);
      return;
    }
    settle(Math.abs(dx) > Math.min(56, commitAt * 0.45) ? Math.sign(dx) * openAt : 0);
  };
  face.addEventListener('pointerup', end);
  face.addEventListener('pointercancel', end);
  face.addEventListener('click', (event) => {
    if (suppressClick) {
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (row.dataset.open) {
      closeOpenSwipe();
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  return row;
}

document.addEventListener('pointerdown', (event) => {
  if (!openSwipe || openSwipe.row.contains(event.target)) return;
  closeOpenSwipe();
});

const libraryEdge = document.querySelector('#library-edge');
libraryEdge.addEventListener('pointerdown', (event) => {
  if (event.button != null && event.button !== 0) return;
  if (!document.querySelector('#page-library').classList.contains('is-playlist')) return;
  libraryEdge.setPointerCapture(event.pointerId);
  const startX = event.clientX;
  const startY = event.clientY;
  const browser = document.querySelector('#browser');
  let dx = 0;
  let dy = 0;
  const move = (ev) => {
    dx = ev.clientX - startX;
    dy = ev.clientY - startY;
    browser.style.transform = dx > 8 && Math.abs(dx) > Math.abs(dy) ? `translateX(${Math.min(dx, 140)}px)` : '';
  };
  const end = () => {
    libraryEdge.removeEventListener('pointermove', move);
    libraryEdge.removeEventListener('pointerup', end);
    libraryEdge.removeEventListener('pointercancel', end);
    browser.style.transform = '';
    if (dx >= 72 && Math.abs(dx) > Math.abs(dy)) openLibraryCollection(null);
  };
  libraryEdge.addEventListener('pointermove', move);
  libraryEdge.addEventListener('pointerup', end);
  libraryEdge.addEventListener('pointercancel', end);
});

function saverPickFor(playlistId) {
  if (!playlistId || playlistId === GLOBAL_SCREENSAVERS) return state?.saverPick || null;
  return state?.playlists.find(({ id }) => id === playlistId)?.saverPick || null;
}

function chooseSaver(playlistId, pick) {
  return command('/api/screensaver', { playlistId: playlistId || GLOBAL_SCREENSAVERS, pick });
}

function row(item, owner = null, playbackOnly = false, entries = []) {
  const current = item.id === state.nowPlayingId && !state.holdClock;
  const pinned = Boolean(item.screensaver && owner && saverPickFor(owner) === `item:${item.id}`);
  const hasRepeat = !playbackOnly && item.kind === 'video' && !item.screensaver;
  const waiting = current && !item.playable && item.status !== 'failed';
  const line = meta(item, { fetching: !waiting });
  const status = pinned ? 'Playing' : waiting ? 'Fetching' : current && !item.playable ? 'Unavailable' : current && state.paused ? 'Paused' : '';
  const classes = ['item', playbackOnly && 'playback-row', (current || pinned) && 'current-item', hasRepeat && 'has-repeat', item.screensaver && 'saver-row'].filter(Boolean).join(' ');
  const choosesScene = Boolean(item.screensaver && owner);
  const face = [
    h(choosesScene || !item.screensaver ? 'button' : 'div', {
      class: 'track',
      type: choosesScene || !item.screensaver ? 'button' : null,
      'aria-current': current ? 'true' : null,
      'aria-pressed': choosesScene ? String(pinned) : null,
      click: choosesScene ? () => chooseSaver(owner, `item:${item.id}`) : item.screensaver ? null : () => {
        if (current) command('/api/transport', { action: 'toggle' }).catch((error) => { note(error.message); });
        else if (item.playable) command('/api/play', { id: item.id }).catch((error) => { note(error.message); });
        else note(item.error || 'Not ready yet.');
      },
    },
    item.screensaver ? mediaPreview(item) : thumb(item),
    h('span', { class: 'copy' },
      status ? h('span', { class: 'row-status' }, status) : null,
      h('p', { class: 'row-title' }, item.title || 'Untitled'),
      kindLine(item, line, item.id))),
    hasRepeat ? repeatButton(item) : null,
    playbackOnly ? null : popupButton(`Actions for ${item.title}`, () => [
      ...queueMoveActions(item.id, entries),
      ...itemActions(item, owner, current),
    ]),
  ];
  if (playbackOnly) return h('li', { class: classes }, ...face.filter(Boolean));
  const next = item.screensaver
    ? () => chooseSaver(owner, `item:${item.id}`)
    : (current || item.status === 'failed' ? null : () => command(owner ? '/api/items/next' : '/api/queue/next', { id: item.id }));
  return swipeWrap(classes, face, {
    next,
    nextLabel: item.screensaver ? 'Play' : 'Next',
    remove: () => command('/api/items/remove', { id: item.id }),
  });
}

function queueMoveActions(id, entries) {
  const index = entries.findIndex((entry) => entry[0].id === id);
  if (index < 0) return [];
  return [
    index > 0 ? popupAction('Move earlier', () => command('/api/queue/entry', { id, action: 'up' })) : null,
    index < entries.length - 1 ? popupAction('Move later', () => command('/api/queue/entry', { id, action: 'down' })) : null,
  ].filter(Boolean);
}

function queueGroupRow(items, entries) {
  const first = items[0];
  const title = first.queuePlaylistName;
  const current = !state.holdClock && items.find((item) => item.id === state.nowPlayingId);
  return swipeWrap(current ? 'item current-item' : 'item', [
    h('button', {
      class: 'track', type: 'button', 'aria-current': current ? 'true' : null,
      click: () => {
        const next = items.find((item) => item.status !== 'failed');
        if (next) command('/api/play', { id: next.id }).catch((error) => { note(error.message); });
      },
    }, h('span', { class: 'ph', 'aria-hidden': 'true' }, document.querySelector('#queue-playlist-icon').content.cloneNode(true)),
    h('span', { class: 'copy' },
      current && state.paused ? h('span', { class: 'row-status' }, 'Paused') : null,
      h('p', { class: 'row-title' }, title),
      kindLine({ kind: 'playlist' }, current ? current.title : `Playlist · ${items.length} ${items.length === 1 ? 'item' : 'items'}`))),
    popupButton(`Actions for ${title}`, () => [
      ...queueMoveActions(first.id, entries),
      popupAction('Play next', () => command('/api/items/next', { id: first.id })),
      popupAction('Remove from queue', () => openDialog({
        title: 'Remove from queue?', copy: title, label: 'Remove', danger: true,
        submit: () => command('/api/queue/entry', { id: first.id, action: 'remove' }),
      }), true),
    ]),
  ], {
    next: current ? null : () => command('/api/items/next', { id: first.id }),
    remove: () => command('/api/queue/entry', { id: first.id, action: 'remove' }),
  });
}

function destinationItems(target) {
  if (!target.playlistId) return state.items;
  if (target.playlistId === GLOBAL_SCREENSAVERS) return state.screensavers;
  const playlist = state.playlists.find(({ id }) => id === target.playlistId);
  return (playlist?.items || []).filter((item) => Boolean(item.screensaver) === Boolean(target.screensaver));
}

function paintAddPicks() {
  if (!addTarget || !addDialog.open) return;
  const present = new Set(destinationItems(addTarget).map((item) => item.mediaKey || item.id));
  const seen = new Set();
  const take = (item) => {
    const key = item.mediaKey || item.id;
    if (!item.playable || seen.has(key) || present.has(key)) return false;
    if (addTarget.screensaver && item.audioOnly) return false;
    seen.add(key);
    return true;
  };
  const groups = [];
  if (!addTarget.playlistId) {
    const playlists = state.playlists.filter((playlist) => playlist.items.some((item) => !item.screensaver && item.playable));
    if (playlists.length) {
      groups.push(['Playlists', playlists.map((playlist) => ({
        name: playlist.name,
        detail: `${playlist.items.filter((item) => !item.screensaver).length} playback items`,
        run: () => command('/api/queue/playlist', { playlistId: playlist.id }),
      }))]);
    }
  }
  const pools = [
    ['Uploads', state.uploads],
    ['Saved from links', state.downloads],
    ['In playlists', state.playlists.flatMap(({ items }) => items)],
    ['Screensavers', state.screensavers],
  ];
  for (const [label, items] of pools) {
    const choices = items.filter(take).map((item) => ({
      name: item.title || 'Untitled',
      detail: meta(item),
      run: () => command('/api/library/add', {
        id: item.id,
        playlistId: addTarget.playlistId,
        screensaver: Boolean(addTarget.screensaver),
      }),
    }));
    if (choices.length) groups.push([label, choices]);
  }
  const pick = (choice) => h('button', {
    type: 'button',
    class: 'add-pick',
    click: async () => {
      addError.hidden = true;
      try {
        const result = await choice.run();
        if (result?.duplicate) {
          addError.textContent = 'Already in this list.';
          addError.hidden = false;
          paintAddPicks();
          return;
        }
        addDialog.close();
      } catch (error) {
        addError.textContent = error.message;
        addError.hidden = false;
      }
    },
  }, h('strong', {}, choice.name), choice.detail ? h('span', {}, choice.detail) : null);
  addPicks.replaceChildren(...(groups.length
    ? groups.map(([label, choices]) => h('section', { class: 'add-group' }, h('h3', {}, label), ...choices.map(pick)))
    : [h('p', { class: 'empty' }, addLinkRow.hidden ? 'Nothing saved yet.' : 'Nothing else to choose. Paste a link above.')]));
}

const addLinkRow = document.querySelector('#add-link');

function openAdd(target) {
  if (!state) return;
  closePopup();
  addTarget = target;
  document.querySelector('#add-title').textContent = target.title;
  addUrl.value = '';
  addLinkRow.hidden = !target.playlistId;
  addListButton.hidden = true;
  addError.hidden = true;
  addDialog.showModal();
  paintAddPicks();
  if (addLinkRow.hidden) document.querySelector('#add-close').focus();
  else addUrl.focus();
}

addDialog.addEventListener('close', () => { addTarget = null; });
document.querySelector('#add-close').addEventListener('click', () => addDialog.close());
addUrl.addEventListener('input', () => {
  addListButton.hidden = !/[?&]list=/.test(addUrl.value);
  addError.hidden = true;
});
document.querySelector('#add-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!addTarget || addLinkRow.hidden) return;
  const url = addUrl.value.trim();
  if (!url) {
    addError.textContent = 'Paste a link first.';
    addError.hidden = false;
    return;
  }
  const buttons = [...event.currentTarget.querySelectorAll('button')];
  for (const button of buttons) button.disabled = true;
  addError.hidden = true;
  try {
    const result = await command('/api/queue', {
      url,
      kind: event.submitter === addListButton ? 'video' : 'auto',
      playlist: event.submitter === addListButton,
      playlistId: addTarget.playlistId,
      screensaver: Boolean(addTarget.screensaver),
    });
    addUrl.value = '';
    addListButton.hidden = true;
    if (result.duplicate) {
      addError.textContent = 'Already in this list.';
      addError.hidden = false;
    }
  } catch (error) {
    addError.textContent = error.message;
    addError.hidden = false;
  } finally {
    for (const button of buttons) button.disabled = false;
    addUrl.focus();
  }
});

const scheduleDialog = document.querySelector('#schedule-dialog');
const scheduleTarget = document.querySelector('#schedule-target');
const scheduleStart = document.querySelector('#schedule-start');
const scheduleEnd = document.querySelector('#schedule-end');
const scheduleError = document.querySelector('#schedule-error');
let editingSlot = null;

function mountTime(root) {
  let value = '';
  const hour = h('span', { class: 'time-num' }, '––');
  const minute = h('span', { class: 'time-num' }, '––');
  const paint = () => {
    if (!/^\d{2}:\d{2}$/.test(value)) {
      hour.textContent = '––';
      minute.textContent = '––';
      return;
    }
    const [hours, minutes] = value.split(':');
    hour.textContent = hours;
    minute.textContent = minutes;
  };
  const bump = (part, delta) => {
    const now = new Date();
    const base = /^\d{2}:\d{2}$/.test(value)
      ? value
      : `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    let [hours, minutes] = base.split(':').map(Number);
    if (part === 'hour') hours = (hours + delta + 24) % 24;
    else minutes = (minutes + delta + 60) % 60;
    value = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
    paint();
  };
  const column = (part, label, node) => {
    const up = h('button', { type: 'button', 'aria-label': `Later ${label}` }, '＋');
    const down = h('button', { type: 'button', 'aria-label': `Earlier ${label}` }, '－');
    for (const [button, delta] of [[up, 1], [down, -1]]) {
      button.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        bump(part, delta);
        let delay = 320;
        let timer = 0;
        const tick = () => {
          timer = window.setTimeout(() => { bump(part, delta); delay = 70; tick(); }, delay);
        };
        tick();
        const stop = () => {
          window.clearTimeout(timer);
          button.removeEventListener('pointerup', stop);
          button.removeEventListener('pointercancel', stop);
        };
        button.addEventListener('pointerup', stop);
        button.addEventListener('pointercancel', stop);
      });
    }
    return h('div', { class: 'time-col' }, up, node, down);
  };
  root.replaceChildren(
    column('hour', 'hour', hour),
    h('span', { class: 'time-colon', 'aria-hidden': 'true' }, ':'),
    column('minute', 'minute', minute),
  );
  Object.defineProperty(root, 'value', {
    get: () => value,
    set: (next) => { value = next || ''; paint(); },
  });
}

mountTime(scheduleStart);
mountTime(scheduleEnd);

function selectScheduleTarget(value) {
  scheduleTarget.dataset.value = value || '';
  for (const button of scheduleTarget.querySelectorAll('.choice')) {
    button.setAttribute('aria-selected', String(button.dataset.value === scheduleTarget.dataset.value));
  }
}

function openSchedule(slot = null) {
  editingSlot = slot;
  const groups = [
    ['Playlists', state.playlists.filter((playlist) => playlist.items.some((item) => !item.screensaver && item.status !== 'failed'))
      .map(({ id, name }) => ({ value: `playlist:${id}`, name }))],
    ...[['Queue', state.items], ['Uploaded', state.uploads], ['Saved from links', state.downloads]].map(([label, items]) => [
      label, items.filter((item) => item.playable && !item.queueGroupId)
        .map(({ id, title }) => ({ value: `item:${id}`, name: title || 'Untitled' })),
    ]),
  ];
  if (slot?.item && !groups.some(([, options]) => options.some((option) => option.value === `item:${slot.item.id}`))) {
    groups.unshift(['This slot', [{ value: `item:${slot.item.id}`, name: slot.item.title || 'Untitled' }]]);
  }
  const selected = slot?.playlistId ? `playlist:${slot.playlistId}` : (slot?.item ? `item:${slot.item.id}` : '');
  const nodes = [];
  for (const [label, options] of groups) {
    if (!options.length) continue;
    nodes.push(h('p', { class: 'choice-label' }, label));
    for (const option of options) {
      nodes.push(h('button', {
        type: 'button', class: 'choice', role: 'option', 'data-value': option.value,
        'aria-selected': 'false',
        click: () => selectScheduleTarget(option.value),
      }, option.name));
    }
  }
  scheduleTarget.replaceChildren(...(nodes.length ? nodes : [h('p', { class: 'empty' }, 'Nothing to schedule yet.')]));
  selectScheduleTarget(selected);
  document.querySelector('#schedule-title').textContent = slot ? 'Edit time slot' : 'Add time slot';
  scheduleStart.value = slot?.start || '';
  scheduleEnd.value = slot?.end || '';
  document.querySelector('#schedule-loop').checked = slot?.loop ?? true;
  scheduleError.hidden = true;
  scheduleDialog.showModal();
  scheduleDialog.focus();
}

document.querySelector('#schedule-cancel').addEventListener('click', () => scheduleDialog.close());
document.querySelector('#schedule-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = scheduleTarget.dataset.value || '';
  const [kind, target] = value.split(':');
  if ((kind !== 'playlist' && kind !== 'item') || !target) {
    scheduleError.textContent = 'Choose what to play.';
    scheduleError.hidden = false;
    return;
  }
  if (!scheduleStart.value || !scheduleEnd.value) {
    scheduleError.textContent = 'Choose a start and an end.';
    scheduleError.hidden = false;
    return;
  }
  const submit = event.submitter;
  submit.disabled = true;
  scheduleError.hidden = true;
  try {
    await command('/api/schedule', {
      id: editingSlot?.id, start: scheduleStart.value,
      end: scheduleEnd.value, loop: document.querySelector('#schedule-loop').checked,
      [kind === 'playlist' ? 'playlistId' : 'itemId']: target,
    });
    scheduleDialog.close();
  } catch (error) {
    scheduleError.textContent = error.message;
    scheduleError.hidden = false;
  } finally {
    submit.disabled = false;
  }
});

function paintSchedule() {
  document.querySelector('#queue-schedule').replaceChildren(
    h('div', { class: 'queue-section-head schedule-head' },
      h('p', { class: 'meta' }, `Daily · ${state.scheduleTimeZone}`),
      action('Add time slot', () => openSchedule(), 'pill primary')),
    state.schedule.length ? h('ul', { class: 'schedule-list' }, ...state.schedule.map((slot) => {
      const title = state.playlists.find(({ id }) => id === slot.playlistId)?.name || slot.item?.title || 'Unavailable';
      return swipeWrap('schedule-card', [
        h('button', { class: 'schedule-details', type: 'button', click: () => openSchedule(slot) },
          h('span', { class: 'schedule-time' }, `${slot.start}–${slot.end}`),
          h('strong', {}, title),
          kindLine(slot.item || { kind: 'playlist' }, [
            state.activeScheduleId === slot.id ? 'On TV' : '',
            slot.loop ? 'Loops until end' : 'Plays once',
            slot.end < slot.start ? 'Ends next day' : '',
          ].filter(Boolean).join(' · '))),
        popupButton(`Actions for ${slot.start}–${slot.end}`, () => [
          popupAction('Edit time slot', () => openSchedule(slot)),
          popupAction('Remove time slot', () => openDialog({
            title: 'Remove time slot?', copy: title, label: 'Remove', danger: true,
            submit: () => command('/api/schedule/remove', { id: slot.id }),
          }), true),
        ]),
      ], {
        remove: () => command('/api/schedule/remove', { id: slot.id }),
      });
    })) : h('p', { class: 'empty screen-empty' }, 'No time slots yet.'),
  );
}

for (const name of ['playback', 'schedule']) {
  document.querySelector(`#queue-${name}-tab`).addEventListener('click', () => {
    closePopup();
    queuePane = name;
    for (const pane of ['playback', 'schedule']) {
      document.querySelector(`#queue-${pane}`).hidden = pane !== queuePane;
      document.querySelector(`#queue-${pane}-tab`).setAttribute('aria-pressed', String(pane === queuePane));
    }
  });
}
document.querySelector('#queue-upload').addEventListener('click', () => openUpload('queue'));
document.querySelector('#queue-add').addEventListener('click', () => openAdd({ playlistId: null, screensaver: false, title: 'Add to queue' }));
document.querySelector('#queue-save').addEventListener('click', () => openDialog({
  title: 'Save as playlist', value: 'Untitled playlist', fieldLabel: 'Playlist name', label: 'Save',
  submit: async (name) => {
    const created = await command('/api/playlists/save', { name });
    selectLibraryTab('playlists');
    openLibraryCollection(created.id);
    showPage('library');
  },
}));
document.querySelector('#queue-play').addEventListener('click', () => {
  command('/api/screen', {}).catch((error) => { note(error.message); });
});

function paintQueue() {
  const screen = state.screenId ? state.playlists.find((playlist) => playlist.id === state.screenId) : null;
  const scheduled = state.schedule.find(({ id }) => id === state.screenId)?.item;
  const active = (screen?.items || (scheduled ? [scheduled] : [])).filter((item) => !item.screensaver &&
    (item.status !== 'failed' || item.id === state.nowPlayingId)) || [];
  const index = active.findIndex((item) => item.id === state.nowPlayingId);
  const upcoming = index < 0 ? active : [...active.slice(index), ...(state.playbackLoop ? active.slice(0, index) : [])];
  const onTv = document.querySelector('#queue-on-tv');
  onTv.hidden = state.holdClock || !upcoming.length;
  onTv.replaceChildren(...(onTv.hidden ? [] : [
    h('div', { class: 'queue-section-head' },
      h('div', {}, h('h2', {}, 'On TV'), h('p', { class: 'meta' }, screen?.name || 'Scheduled item')),
      screen ? action('Open playlist', () => {
        selectLibraryTab('playlists');
        openLibraryCollection(screen.id);
        showPage('library');
      }) : null),
    h('ol', { class: 'list' }, ...upcoming.map((item) => row(item, null, true))),
  ]));
  const items = state.items;
  document.querySelector('#queue-save').hidden = !items.length;
  document.querySelector('#queue-play').hidden = !items.length || (!state.screenId && !state.holdClock);
  const entries = [];
  for (const item of items) {
    const previous = entries.at(-1);
    if (item.queueGroupId && previous?.[0].queueGroupId === item.queueGroupId) previous.push(item);
    else entries.push([item]);
  }
  document.querySelector('#queue-list').replaceChildren(
    items.length ? h('ol', { class: 'list' }, ...entries.map((entry) => entry[0].queueGroupId
      ? queueGroupRow(entry, entries) : row(entry[0], null, false, entries)))
      : h('p', { class: onTv.hidden ? 'empty screen-empty' : 'empty' }, onTv.hidden ? 'Nothing queued.' : 'Nothing else queued.'),
  );
  const extra = [];
  if (items.length) {
    extra.push(action('Clear queue', (event) => {
      const box = h('div', { class: 'confirm' }, 'Clear the queue?',
        h('button', { type: 'button', class: 'textish', click: () => command('/api/queue/clear') }, 'Clear'),
        h('button', { type: 'button', class: 'textish', click: () => paint() }, 'Cancel'));
      event.currentTarget.replaceWith(box);
    }));
  }
  document.querySelector('#queue-extra').replaceChildren(h('div', { class: 'row-actions' }, ...extra));
  paintSchedule();
}

function openLibraryCollection(id) {
  openId = id;
  libraryPane = 'items';
  slideTimingId = null;
  apply(state);
}

function paintLibrary() {
  const browser = document.querySelector('#browser');
  const playlistOpen = libraryTab === 'playlists' && state.playlists.some(({ id }) => id === openId);
  document.querySelector('#page-library').classList.toggle('is-playlist', playlistOpen);
  document.querySelector('#library-edge').hidden = !playlistOpen;
  if (libraryTab === 'screensavers') {
    paintEditor(browser, { id: GLOBAL_SCREENSAVERS, items: state.screensavers });
    return;
  }
  if (libraryTab === 'files') {
    paintFiles(browser);
    return;
  }
  const playlist = state.playlists.find(({ id }) => id === openId);
  if (playlist) paintEditor(browser, playlist);
  else paintLibraryHome(browser);
}

function paintLibraryHome(browser) {
  browser.replaceChildren(
    action('New playlist', () => openDialog({
      title: 'New playlist', value: 'Untitled playlist', fieldLabel: 'Playlist name', label: 'Create',
      submit: async (name) => {
        const created = await command('/api/playlists', { name });
        openLibraryCollection(created.id);
      },
    }), 'pill primary'),
    state.playlists.length ? h('ul', { class: 'list' }, ...state.playlists.map((playlist) => swipeWrap('album', [
      h('button', {
        class: 'album-main',
        type: 'button',
        click: () => openLibraryCollection(playlist.id),
      },
      h('span', { class: 'ph', 'aria-hidden': 'true' }, (playlist.name || 'P').slice(0, 1).toUpperCase()),
      h('span', { class: 'copy' },
        h('p', { class: 'row-title' }, playlist.name),
        kindLine({ kind: 'playlist' }, state.screenId === playlist.id ? 'On the screen' : `${playlist.items.filter((item) => !item.screensaver).length} playback items`))),
      playPlaylistButton(playlist, true),
    ], {
      next: () => command('/api/queue/playlist-next', { playlistId: playlist.id }),
      remove: () => command('/api/playlists/delete', { id: playlist.id }),
    }))) : h('p', { class: 'empty screen-empty' }, 'No playlists yet.'),
  );
}

const libraryTabs = [...document.querySelectorAll('#library-tabs button')];

function selectLibraryTab(tab, focus = false) {
  libraryTab = tab;
  for (const button of libraryTabs) {
    const selected = button.dataset.collection === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    if (selected) {
      document.querySelector('#browser').setAttribute('aria-labelledby', button.id);
      if (focus) button.focus();
    }
  }
  if (state) apply(state);
}

for (const [index, button] of libraryTabs.entries()) {
  button.addEventListener('click', () => selectLibraryTab(button.dataset.collection));
  button.addEventListener('keydown', (event) => {
    const last = libraryTabs.length - 1;
    const target = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key];
    if (target == null) return;
    event.preventDefault();
    selectLibraryTab(libraryTabs[target].dataset.collection, true);
  });
}

function addAssetTo(item) {
  const destinations = [{ name: 'Queue', playlistId: null, screensaver: false }];
  if (!item.audioOnly) destinations.push({ name: 'Global screensavers', playlistId: GLOBAL_SCREENSAVERS, screensaver: true });
  for (const playlist of state.playlists) {
    destinations.push({ name: `${playlist.name} · Items`, playlistId: playlist.id, screensaver: false });
    if (!item.audioOnly) destinations.push({ name: `${playlist.name} · Screensavers`, playlistId: playlist.id, screensaver: true });
  }
  openDialog({
    title: 'Add to…', copy: item.title, label: 'Add',
    destinations: destinations.map(({ name }) => name),
    submit: async (choice) => {
      const { playlistId, screensaver } = destinations[choice];
      await command('/api/library/add', { id: item.id, playlistId, screensaver });
    },
  });
}

const uploadDialog = document.querySelector('#upload-dialog');
const uploadUrl = document.querySelector('#upload-url');
const uploadList = document.querySelector('#upload-list');
const uploadError = document.querySelector('#upload-error');
const uploadInput = document.querySelector('#upload-input');

function openUpload(where = 'queue') {
  closePopup();
  closeOpenSwipe();
  uploadWhere = where === 'files' ? 'files' : 'queue';
  document.querySelector('#upload-title').textContent = uploadWhere === 'files' ? 'Add to Files' : 'Add to queue';
  document.querySelector('#upload-help').textContent = uploadWhere === 'files'
    ? 'Paste a link, or upload a file from this phone. It stays in Files until you play it.'
    : 'Paste a YouTube link, or upload a file from this phone. It goes on the queue.';
  uploadUrl.value = '';
  uploadList.hidden = true;
  uploadError.hidden = true;
  uploadDialog.showModal();
  uploadUrl.focus();
}

uploadUrl.addEventListener('input', () => {
  uploadList.hidden = !/[?&]list=/.test(uploadUrl.value);
  uploadError.hidden = true;
});
document.querySelector('#upload-close').addEventListener('click', () => uploadDialog.close());
document.querySelector('#upload-file').addEventListener('click', () => uploadInput.click());
uploadInput.addEventListener('change', () => {
  const chosen = uploadInput.files?.[0];
  if (!chosen) return;
  uploadDialog.close();
  uploadFile(uploadInput);
});
document.querySelector('#upload-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const url = uploadUrl.value.trim();
  if (!url) {
    uploadError.textContent = 'Paste a link first.';
    uploadError.hidden = false;
    return;
  }
  const buttons = [...event.currentTarget.querySelectorAll('button')];
  for (const button of buttons) button.disabled = true;
  uploadError.hidden = true;
  try {
    const files = uploadWhere === 'files';
    const result = await command(files ? '/api/library/link' : '/api/queue', {
      url,
      playlist: event.submitter === uploadList,
    });
    if (result.duplicate) {
      uploadError.textContent = files ? 'Already in Files.' : 'Already in the queue.';
      uploadError.hidden = false;
      return;
    }
    uploadDialog.close();
    if (!files) showPage('queue');
  } catch (error) {
    uploadError.textContent = error.message;
    uploadError.hidden = false;
  } finally {
    for (const button of buttons) button.disabled = false;
  }
});

function playSaved(item) {
  if (!item.playable) {
    note(item.error || 'Not ready yet.');
    return;
  }
  command('/api/library/add', { id: item.id, playlistId: null, screensaver: false })
    .then((result) => command('/api/play', { id: result.id }))
    .catch((error) => note(error.message));
}

function mediaPreview(item) {
  const url = artUrl(item);
  if (!url) return h('span', { class: 'preview preview-mark', 'aria-hidden': 'true' }, mediaKindIcon(markFor(item)));
  return h('span', { class: 'preview', 'aria-hidden': 'true' }, h('img', { src: url, alt: '' }));
}

function assetRow(item) {
  return swipeWrap('item', [
    h('button', {
      class: 'track', type: 'button',
      'aria-label': `Play ${item.title || 'Untitled'} on TV`,
      click: () => playSaved(item),
    }, thumb(item), h('span', { class: 'copy' },
      h('p', { class: 'row-title' }, item.title),
      kindLine(item, meta(item), item.id))),
    popupButton(`Actions for ${item.title}`, () => [
      item.playable ? popupAction('Add to…', () => addAssetTo(item)) : null,
      popupAction('Rename', () => openDialog({
        title: 'Rename item', value: item.title.slice(0, 80), label: 'Save',
        submit: (title) => command('/api/items/patch', { id: item.id, title }),
      })),
      item.status === 'failed' ? popupAction('Retry', () => command('/api/items/retry', { id: item.id })) : null,
      popupAction('Remove from Library', () => openDialog({
        title: 'Remove from Library?', copy: 'Any queue, playlist, or screensaver entries using this file will keep their copy.',
        label: 'Remove', danger: true, submit: () => command('/api/items/remove', { id: item.id }),
      }), true),
    ].filter(Boolean)),
  ], {
    next: item.status === 'failed' ? null : () => command('/api/queue/next', { id: item.id }),
    remove: () => command('/api/items/remove', { id: item.id }),
  });
}

function fileSection(title, items) {
  if (!items.length) return null;
  return h('section', { class: 'file-section' },
    h('h2', {}, title),
    h('ul', { class: 'list asset-list' }, ...items.map(assetRow)));
}

function paintFiles(browser) {
  browser.replaceChildren(...[
    action('Add', () => openUpload('files'), 'pill primary'),
    fileSection('Uploaded', state.uploads),
    fileSection('Saved from links', state.downloads),
  ].filter(Boolean));
}

function playPlaylistButton(playlist, compact = false) {
  const icon = document.querySelector('#play-icon').content.cloneNode(true);
  return h('button', {
    class: compact ? 'pill play-list compact' : 'pill play-list',
    type: 'button',
    'aria-label': compact ? `Play ${playlist.name} on TV` : null,
    click: () => command('/api/screen', { playlistId: playlist.id })
      .catch((error) => { note(error.message); }),
  }, icon, compact ? null : 'Play on TV');
}

function paintEditor(browser, playlist) {
  const global = playlist.id === GLOBAL_SCREENSAVERS;
  const screensaver = global || libraryPane === 'screensavers';
  const items = playlist.items.filter((item) => item.screensaver === screensaver);
  const name = global ? null : h('input', {
    class: 'name', value: playlist.name, 'aria-label': 'Playlist name',
    change: (event) => command('/api/playlists/rename', { id: playlist.id, name: event.target.value })
      .catch((error) => { note(error.message); }),
  });
  const add = action('Add', () => openAdd({
    playlistId: playlist.id,
    screensaver,
    title: screensaver ? 'Add a screensaver' : `Add to ${playlist.name}`,
  }), 'pill primary');
  browser.replaceChildren(...[
    global ? null : h('button', { class: 'back', type: 'button', click: () => openLibraryCollection(null) }, 'Library'),
    name,
    global ? add : h('div', { class: 'playlist-toolbar' }, add, playPlaylistButton(playlist),
      popupButton('Playlist options', () => [popupAction('Delete playlist', () => openDialog({
        title: 'Delete playlist?', copy: playlist.name, label: 'Delete playlist', danger: true,
        submit: () => command('/api/playlists/delete', { id: playlist.id }),
      }), true)], 'pill playlist-options-button')),
    global ? null : h('div', { class: 'pane-picker', role: 'group', 'aria-label': 'Playlist panes' },
      ...[['items', 'Items'], ['screensavers', 'Screensavers']].map(([pane, label]) => h('button', {
        type: 'button', 'aria-pressed': String(libraryPane === pane),
        click: () => { libraryPane = pane; apply(state); },
      }, label))),
    screensaver ? h('p', { class: 'pane-help' }, saverHelp(global, items, saverPickFor(playlist.id))) : null,
    screensaver && saverPickFor(playlist.id) ? action('Take turns again', () => chooseSaver(playlist.id, null), 'textish') : null,
    screensaver ? sceneSection(playlist.id) : null,
    screensaver && items.length ? h('h2', { class: 'yours' }, 'Yours') : null,
    items.length ? h('ol', { class: 'list' }, ...items.map((item) => row(item, playlist.id)))
      : screensaver ? null : h('div', { class: 'playlist-empty' },
        h('p', {}, 'Nothing in this playlist yet'),
        h('p', { class: 'meta' }, 'Add a video, a picture, or a page.')),
  ].filter(Boolean));
}

function saverHelp(global, items, pick) {
  const own = items.some((item) => item.playable && !item.audioOnly);
  const where = global ? 'while the TV is idle' : 'during audio from this playlist';
  if (pick) return `This stays on screen ${where}. Screensaver videos play muted.`;
  if (own) return `Your screensavers take turns ${where}. Tap one to keep it on screen. Videos play muted.`;
  return `Tap a scene to keep it on screen ${where}. Until you do, they take turns.`;
}

function sceneSection(playlistId) {
  const scenes = state.scenes || [];
  if (!scenes.length) return null;
  const pick = saverPickFor(playlistId);
  return h('section', { class: 'scene-block' },
    h('h2', { class: 'yours' }, 'Built-in'),
    h('ol', { class: 'list' }, ...scenes.map((scene) => {
      const playing = pick === `scene:${scene.sceneId}`;
      return h('li', { class: playing ? 'item scene-row current-item' : 'item scene-row' },
        h('span', { class: 'preview', 'aria-hidden': 'true' }, h('iframe', {
          src: scene.pageUrl,
          title: '',
          tabindex: '-1',
          loading: 'lazy',
          sandbox: 'allow-scripts',
          referrerpolicy: 'no-referrer',
        })),
        h('button', {
          class: 'track', type: 'button', 'aria-pressed': String(playing),
          click: () => chooseSaver(playlistId, `scene:${scene.sceneId}`),
        },
        h('span', { class: 'copy' },
          playing ? h('span', { class: 'row-status' }, 'Playing') : null,
          h('p', { class: 'row-title' }, scene.title),
          kindLine(scene, 'Included'))));
    })));
}

function nowScreensaver() {
  if (!state) return null;
  const current = findItem(state.nowPlayingId);
  const idle = state.holdClock || !state.nowPlayingId;
  const music = Boolean(current && !idle && current.kind === 'video' && (current.audioOnly || current.playAsAudio));
  if (!idle && !music) return null;
  const playlist = state.playlists.find(({ id }) => id === (state.screenId || current?.queuePlaylistId));
  return screensaverItems({
    stage: music ? 'audio' : 'saver',
    idle,
    playlist,
    screensavers: state.screensavers,
    scenes: state.scenes,
    saverPick: state.saverPick,
  })[0] || null;
}

function paintNowBackdrop() {
  const node = document.querySelector('#now-backdrop');
  const item = nowScreensaver();
  if (!item) {
    node.hidden = true;
    delete node.dataset.key;
    node.replaceChildren();
    return;
  }
  const key = item.pageUrl || item.fileUrl || item.id;
  node.hidden = false;
  if (node.dataset.key === key) return;
  node.dataset.key = key;
  if (item.pageUrl) {
    node.replaceChildren(h('iframe', {
      src: item.pageUrl,
      title: '',
      tabindex: '-1',
      sandbox: 'allow-scripts',
      referrerpolicy: 'no-referrer',
    }));
    return;
  }
  const url = artUrl(item);
  node.replaceChildren(url ? h('img', { src: url, alt: '' }) : mediaKindIcon(markFor(item)));
}

function paintNow() {
  paintNowBackdrop();
  const current = findItem(state.nowPlayingId);
  const playing = Boolean(current && !state.holdClock);
  document.querySelector('#now-empty').hidden = playing;
  document.querySelector('#now-stage').hidden = !playing;
  document.querySelector('#show-clock').setAttribute('aria-pressed', String(Boolean(state.showClock)));
  if (!playing) return;
  const loop = document.querySelector('#now-repeat');
  loop.hidden = current.kind !== 'video';
  loop.replaceChildren(...(loop.hidden ? [] : [repeatButton(current)]));
  document.querySelector('#hero-title').textContent = current.title || 'Untitled';
  setKindLine(document.querySelector('#hero-meta'), current, meta(current));
  const url = artUrl(current);
  const image = document.querySelector('#art');
  const fallback = document.querySelector('#art-fallback');
  if (url) {
    if (image.dataset.src !== url) {
      image.dataset.src = url;
      image.src = url;
    }
    image.hidden = false;
    fallback.hidden = true;
  } else {
    image.hidden = true;
    fallback.hidden = false;
    fallback.replaceChildren(mediaKindIcon(current));
  }
  document.querySelector('#scrub-wrap').hidden = current.kind !== 'video';
}

function setPlayButton(button, paused) {
  if (!button) return;
  button.setAttribute('aria-label', paused ? 'Play' : 'Pause');
  const play = button.querySelector('.icon-play');
  const pause = button.querySelector('.icon-pause');
  play?.toggleAttribute('hidden', !paused);
  pause?.toggleAttribute('hidden', paused);
}

function paintRoom() {
  if (document.activeElement !== placeInput) placeInput.value = state.place?.name || '';
  const cookies = document.querySelector('#cookies');
  const wifi = document.querySelector('#wifi-name');
  if (document.activeElement !== wifi) wifi.value = state.wifiName || '';
  if (document.activeElement !== cookies) cookies.value = state.cookies || '';
  setChecked(document.querySelector('#loop'), state.loop);
  setChecked(document.querySelector('#login'), state.openAtLogin);
  setChecked(document.querySelector('#full'), state.fullscreen);
  setChecked(document.querySelector('#units'), state.units === 'f');
  const office = state.engine?.office ? 'PowerPoint is ready.' : 'PDF and pages work. Install LibreOffice to play PowerPoint.';
  const engine = state.engine?.detail || (state.engine?.ffmpeg
    ? 'Ready. Tap Add and paste a video link to play it and save the best available resolution.'
    : 'Ready. Tap Add and paste a video link to play it. Saved quality is limited to formats with video and audio together.');
  document.querySelector('#engine').textContent = `${engine} ${office}`;
  document.querySelector('#engine-retry').hidden = state.engine?.status !== 'missing';
  document.querySelector('#disk-note').hidden = !state.diskLow;
}

function clearPlaceSearch() {
  clearTimeout(placeSearchTimer);
  placeSearchVersion += 1;
  placeChoices = [];
  activePlace = -1;
  placeResults.replaceChildren();
  placeResults.hidden = true;
  placeStatus.hidden = true;
  placeInput.setAttribute('aria-expanded', 'false');
  placeInput.removeAttribute('aria-activedescendant');
}

async function savePlace(place) {
  clearPlaceSearch();
  placeInput.value = place?.name || '';
  try {
    await command('/api/settings', { place });
  } catch (error) {
    placeInput.value = state?.place?.name || '';
    note(error.message);
  }
}

placeInput.addEventListener('input', () => {
  clearPlaceSearch();
  const query = placeInput.value.trim();
  if (query.length < 2) return;
  const version = placeSearchVersion;
  placeSearchTimer = setTimeout(async () => {
    try {
      const { places } = await command('/api/places/search', { query });
      if (version !== placeSearchVersion) return;
      placeChoices = places;
      if (!places.length) {
        placeStatus.textContent = 'No cities found.';
        placeStatus.hidden = false;
        return;
      }
      placeResults.replaceChildren(...places.map((place, index) => h('li', {
        id: `place-option-${index}`,
        role: 'option',
        'aria-selected': 'false',
        mousedown: (event) => event.preventDefault(),
        click: () => savePlace(place),
      }, place.name)));
      placeResults.hidden = false;
      placeInput.setAttribute('aria-expanded', 'true');
    } catch (error) {
      if (version !== placeSearchVersion) return;
      placeStatus.textContent = error.message;
      placeStatus.hidden = false;
    }
  }, 250);
});

placeInput.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    clearPlaceSearch();
    placeInput.value = state?.place?.name || '';
    event.preventDefault();
  } else if (placeChoices.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
    const count = placeChoices.length;
    activePlace = event.key === 'ArrowDown' ? (activePlace + 1) % count : (activePlace <= 0 ? count - 1 : activePlace - 1);
    for (const [index, option] of Array.from(placeResults.children).entries()) {
      option.setAttribute('aria-selected', String(index === activePlace));
    }
    placeInput.setAttribute('aria-activedescendant', placeResults.children[activePlace].id);
    event.preventDefault();
  } else if (event.key === 'Enter' && activePlace >= 0) {
    void savePlace(placeChoices[activePlace]);
    event.preventDefault();
  }
});

placeInput.addEventListener('blur', () => {
  clearPlaceSearch();
  placeInput.value = state?.place?.name || '';
});
document.querySelector('#place-auto').addEventListener('click', () => savePlace(null));

function paint() {
  if (!state) return;
  closePopup();
  closeOpenSwipe();
  paintNow();
  paintQueue();
  paintLibrary();
  paintRoom();
  paintAddPicks();
}

function paintLive() {
  if (!state) return;
  const current = findItem(state.nowPlayingId);
  for (const node of document.querySelectorAll('[data-progress]')) {
    const item = findItem(node.getAttribute('data-progress'));
    if (!item) continue;
    const badge = node.closest('.item')?.querySelector('.row-status')?.textContent === 'Fetching';
    const line = meta(item, { fetching: !badge });
    if (node.textContent !== line) node.textContent = line;
  }
  const playing = Boolean(current && !state.holdClock);
  const mini = document.querySelector('#mini');
  mini.hidden = !playing || page === 'now';
  const paused = !playing || state.paused;
  setPlayButton(document.querySelector('#toggle'), paused);
  setPlayButton(document.querySelector('#mini-toggle'), state.paused);
  if (playing) {
    document.querySelector('#mini-title').textContent = current.title || 'Untitled';
    setKindLine(document.querySelector('#mini-sub'), current, meta(current));
    const url = artUrl(current);
    const image = document.querySelector('#mini-art');
    const mark = document.querySelector('#mini-ph');
    if (url) {
      if (image.dataset.src !== url) {
        image.dataset.src = url;
        image.src = url;
      }
      image.hidden = false;
      mark.hidden = true;
    } else {
      image.hidden = true;
      mark.hidden = false;
      mark.textContent = (current.title || '?').slice(0, 1).toUpperCase();
    }
    const duration = state.duration || current.duration || 0;
    const bar = document.querySelector('#mini-progress');
    if (current.kind === 'video' && duration) {
      bar.hidden = false;
      const width = `${Math.min(100, ((state.position || 0) / duration) * 100)}%`;
      const miniBar = document.querySelector('#mini-bar');
      if (miniBar.style.width !== width) miniBar.style.width = width;
    } else bar.hidden = true;
    if (!scrubbing && current.kind === 'video' && duration) {
      const scrub = String(Math.round(((state.position || 0) / duration) * 1000));
      const scrubber = document.querySelector('#scrub');
      if (scrubber.value !== scrub) scrubber.value = scrub;
    }
    const elapsed = formatTime(state.position || 0);
    const remain = duration ? formatTime(Math.max(0, duration - (state.position || 0))) : '';
    const elapsedNode = document.querySelector('#elapsed');
    const remainNode = document.querySelector('#remain');
    if (elapsedNode.textContent !== elapsed) elapsedNode.textContent = elapsed;
    if (remainNode.textContent !== remain) remainNode.textContent = remain;
    setKindLine(document.querySelector('#hero-meta'), current, meta(current));
    const percent = Math.round((state.volume ?? 0.7) * 100);
    const volume = document.querySelector('#volume');
    const label = `${percent}%`;
    if (volume.value !== label) volume.value = label;
    document.querySelector('#volume-down').disabled = percent === 0;
    document.querySelector('#volume-up').disabled = percent === 100;
  }
}

function setChecked(input, value) {
  if (input && input.checked !== value && document.activeElement !== input) input.checked = value;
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

function applyProgress(data) {
  if (!state || data?.playNonce !== state.playNonce || data.nowPlayingId !== state.nowPlayingId) return;
  if (Number.isFinite(Number(data.position))) state.position = Math.max(0, Number(data.position));
  if (Number.isFinite(Number(data.duration))) state.duration = Math.max(0, Number(data.duration));
  if (data.downloads?.length) patchListedProgress(data.downloads);
  paintLive();
}

function apply(next) {
  if (!next) return;
  state = next;
  showApp();
  if (!routed) {
    routed = true;
    showPage(next.nowPlayingId && !next.holdClock ? 'now' : 'queue');
  }
  const nextSign = sign(next);
  if (nextSign !== signature) {
    signature = nextSign;
    paint();
  }
  paintLive();
}

function setOnline(status) {
  const node = document.querySelector('#link');
  node.classList.toggle('on', status === true);
  document.querySelector('#link-label').textContent = status === true ? 'Connected' : 'Reconnecting';
  document.querySelector('[data-tab="room"]').classList.toggle('offline', status !== true);
  if (status === 'auth') {
    setToken('');
    showPair('That phone was signed out.');
  }
}

mountDigits();
showPage(routed ? location.hash.slice(1) : 'queue');
const params = new URLSearchParams(location.search);
if (params.get('code')) {
  showPair();
  submitCode(params.get('code'));
} else showPair();

link = connect(apply, setOnline, applyProgress);

for (const button of document.querySelectorAll('[data-tab]')) {
  button.addEventListener('click', () => {
    routed = true;
    showPage(button.dataset.tab);
  });
}
document.querySelector('#go-queue').addEventListener('click', () => {
  routed = true;
  showPage('queue');
  openUpload();
});
document.querySelector('#mini-open').addEventListener('click', () => { routed = true; showPage('now'); });
document.querySelector('#prev').addEventListener('click', () => command('/api/transport', { action: 'previous' }));
document.querySelector('#next').addEventListener('click', () => command('/api/transport', { action: 'next' }));
document.querySelector('#toggle').addEventListener('click', () => command('/api/transport', { action: 'toggle' }));
document.querySelector('#mini-toggle').addEventListener('click', () => command('/api/transport', { action: 'toggle' }));
document.querySelector('#stop').addEventListener('click', () => command('/api/transport', { action: 'stop' }));
document.querySelector('#show-clock').addEventListener('click', () => {
  command('/api/settings', { showClock: !state?.showClock }).catch((error) => { note(error.message); });
});
document.querySelector('#scrub').addEventListener('pointerdown', () => { scrubbing = true; });
document.querySelector('#scrub').addEventListener('change', (event) => {
  scrubbing = false;
  const current = findItem(state?.nowPlayingId);
  const duration = state?.duration || current?.duration || 0;
  command('/api/transport', { action: 'seek', position: (Number(event.target.value) / 1000) * duration });
});
for (const [id, delta] of [['volume-down', -0.05], ['volume-up', 0.05]]) {
  document.querySelector(`#${id}`).addEventListener('click', () => {
    command('/api/transport', { action: 'volume', delta }).catch((error) => { note(error.message); });
  });
}
document.querySelector('#loop').addEventListener('change', (event) => command('/api/settings', { loop: event.target.checked }));
document.querySelector('#login').addEventListener('change', (event) => command('/api/settings', { openAtLogin: event.target.checked }));
document.querySelector('#full').addEventListener('change', (event) => command('/api/window', { fullscreen: event.target.checked }));
document.querySelector('#units').addEventListener('change', (event) => command('/api/settings', { units: event.target.checked ? 'f' : 'c' }));
document.querySelector('#cookies').addEventListener('change', (event) => command('/api/settings', { cookies: event.target.value }));
document.querySelector('#wifi-name').addEventListener('change', (event) => {
  command('/api/settings', { wifiName: event.target.value }).catch((error) => { note(error.message); });
});
document.querySelector('#engine-retry').addEventListener('click', () => {
  command('/api/engine/reinstall').catch((error) => { note(error.message); });
});
document.querySelector('#forget').addEventListener('click', () => {
  openDialog({
    title: 'Disconnect this phone?',
    copy: 'Scan the QR code on the TV to pair again.',
    label: 'Disconnect',
    danger: true,
    submit: async () => {
      await command('/api/session/forget');
      setToken('');
      showPair();
      link?.restart();
    },
  });
});
document.querySelector('#quit').addEventListener('click', () => {
  openDialog({
    title: 'Quit Hearth on the TV?',
    copy: 'Open Hearth on the TV computer to reconnect.',
    label: 'Quit Hearth',
    danger: true,
    submit: async () => {
      try {
        await command('/api/quit');
      } catch (error) {
        if (error instanceof TypeError) throw new Error('Connection lost. Check whether Hearth is still open on the TV.');
        throw error;
      }
      note('Hearth is shutting down.');
    },
  });
});

window.addEventListener('hashchange', () => {
  routed = true;
  showPage(location.hash.slice(1));
});
