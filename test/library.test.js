import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { blankItem, isPlayable, Library } from '../src/library.js';

function fresh(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-lib-'));
  const libs = [];
  const lib = new Library(path.join(dir, 'state.json'));
  libs.push(lib);
  t.after(async () => {
    await Promise.all(libs.map((item) => item.flush()));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    lib,
    track(next) {
      libs.push(next);
      return next;
    },
  };
}

function video(lib, id, playlistId = null) {
  return lib.addLink({ playlistId, url: `https://www.youtube.com/watch?v=${id}` });
}

test('playlists and individual items keep their order in the quick queue', (t) => {
  const { dir, lib } = fresh(t);
  const first = lib.createPlaylist('Morning');
  const second = lib.createPlaylist('Afternoon');
  lib.addReady(first.id, { kind: 'html', title: 'One' });
  lib.addReady(first.id, { kind: 'html', title: 'Two' });
  lib.addReady(second.id, { kind: 'html', title: 'Three' });
  lib.appendQueuePlaylist(first.id);
  const picture = lib.addReady(null, { kind: 'image', title: 'Picture', download: 'done', fileName: 'media.png' }).item;
  lib.appendQueuePlaylist(second.id);
  assert.deepEqual(lib.items.map(({ title }) => title), ['One', 'Two', 'Picture', 'Three']);
  assert.equal(lib.items[0].queueGroupId, lib.items[1].queueGroupId);
  assert.equal(lib.describe().items[0].queuePlaylistId, first.id);
  assert.notEqual(lib.items[0].queueGroupId, lib.items[3].queueGroupId);
  lib.transport('next');
  assert.equal(lib.find(lib.nowPlayingId).item.title, 'Two');
  lib.transport('next');
  assert.equal(lib.nowPlayingId, picture.id);
  lib.moveQueueEntry(picture.id, 1);
  assert.deepEqual(lib.items.map(({ title }) => title), ['One', 'Two', 'Three', 'Picture']);
  lib.removeQueueGroup(lib.items[0].id);
  assert.deepEqual(lib.items.map(({ title }) => title), ['Three', 'Picture']);
  assert.equal(first.items.length, 2);
});

test('placing a queue entry moves the whole group and preserves the current playback', async (t) => {
  const { lib, track } = fresh(t);
  const playlist = lib.createPlaylist('Morning');
  lib.addReady(playlist.id, { kind: 'html', title: 'One' });
  lib.addReady(playlist.id, { kind: 'html', title: 'Two' });
  lib.appendQueuePlaylist(playlist.id);
  const group = lib.items[0].id;
  const current = lib.items[1].id;
  lib.play(current);
  lib.addReady(null, { kind: 'html', title: 'Three' });
  lib.addReady(null, { kind: 'html', title: 'Four' });
  const last = lib.addReady(null, { kind: 'html', title: 'Five' }).item;

  lib.placeQueueEntry(group, last.id, 'after');
  assert.deepEqual(lib.items.map(({ title }) => title), ['Three', 'Four', 'Five', 'One', 'Two']);
  assert.equal(lib.nowPlayingId, current);
  assert.throws(() => lib.placeQueueEntry(group, 'removed', 'before'), { status: 409 });
  lib.placeQueueEntry(last.id, lib.items[0].id, 'before');
  await lib.flush();
  const reopened = track(new Library(lib.file));
  assert.deepEqual(reopened.items.map(({ title }) => title), ['Five', 'Three', 'Four', 'One', 'Two']);
  assert.equal(reopened.nowPlayingId, current);
});

test('undo restores a removed queue group and holds its files until the window expires', async (t) => {
  const { lib, track } = fresh(t);
  const playlist = lib.createPlaylist('Guests');
  lib.addReady(playlist.id, { title: 'One', kind: 'html' });
  lib.addReady(playlist.id, { title: 'Two', kind: 'html' });
  const opening = lib.addReady(null, { title: 'Opening', kind: 'html' }).item;
  lib.appendQueuePlaylist(playlist.id);
  const [one, two] = lib.items.slice(1);
  const ending = lib.addReady(null, { title: 'Ending', kind: 'image', fileName: 'media.png', download: 'done' }).item;
  lib.play(two.id);
  const removed = lib.removeQueueEntryWithUndo(one.id, 1000);
  assert.deepEqual(lib.items.map(({ id }) => id), [opening.id, ending.id]);
  assert.equal(lib.nowPlayingId, ending.id);

  await lib.flush();
  const reopened = track(new Library(lib.file));
  reopened.undoQueueRemoval(removed.token, 1200);
  assert.deepEqual(reopened.items.map(({ id }) => id), [opening.id, one.id, two.id, ending.id]);
  assert.equal(reopened.nowPlayingId, ending.id);
  assert.throws(() => reopened.undoQueueRemoval(removed.token, 1200), { status: 409 });

  const drops = [];
  reopened.on('media-drop', (key) => drops.push(key));
  const pictureRemoval = reopened.removeQueueEntryWithUndo(ending.id, 2000);
  assert.deepEqual(drops, []);
  assert.equal(reopened.mediaInUse(ending.mediaKey), true);
  reopened.expireQueueRemovals(2000 + pictureRemoval.undoMs);
  assert.deepEqual(drops, [ending.mediaKey]);
  assert.throws(() => reopened.undoQueueRemoval(pictureRemoval.token, 2000 + pictureRemoval.undoMs), { status: 409 });
});

test('presenter pause keeps a deck active and stale timers cannot advance it', (t) => {
  const { lib } = fresh(t);
  const deck = lib.addReady(null, { kind: 'slides', fileName: 'deck.pdf', download: 'done' }).item;
  const following = lib.addReady(null, { kind: 'html' }).item;
  const control = (action, extra = {}) => lib.present(action, { id: deck.id, playNonce: lib.playNonce, ...extra });
  control('ready', { pageCount: 4 });
  const initial = lib.slideRevision;
  control('auto', { enabled: false });
  assert.equal(lib.paused, false);
  control('advance', { slideRevision: initial });
  assert.equal(lib.slideIndex, 0);
  control('next');
  assert.equal(lib.slideIndex, 1);
  control('jump', { slideIndex: 3 });
  control('next');
  assert.equal(lib.slideIndex, 3);
  assert.equal(lib.nowPlayingId, deck.id);
  control('auto', { enabled: true });
  control('advance', { slideRevision: initial });
  assert.equal(lib.nowPlayingId, deck.id);
  control('advance', { slideRevision: lib.slideRevision });
  assert.equal(lib.nowPlayingId, following.id);
  assert.equal(lib.describe().slideCount, 0);
});

test('schedule loops a playlist, switches to a file at the boundary, and respects a manual stop', async (t) => {
  const { dir, lib, track } = fresh(t);
  const at = (hours, minutes, day = 5) => new Date(2030, 0, day, hours, minutes);
  lib.setSettings({ loop: false });
  const playlist = lib.createPlaylist('Lunch');
  const a = lib.addReady(playlist.id, { kind: 'html', title: 'A' }).item;
  const b = lib.addReady(playlist.id, { kind: 'html', title: 'B' }).item;
  const picture = lib.addUpload(null, { kind: 'image', fileName: 'media.png', download: 'done' }, true);
  lib.saveSchedule({ start: '11:55', end: '13:00', loop: true, playlistId: playlist.id }, at(11, 54));
  lib.saveSchedule({ start: '13:00', end: '14:00', loop: false, itemId: picture.id }, at(11, 54));
  assert.throws(() => lib.saveSchedule({ start: '12:30', end: '13:01', playlistId: playlist.id }, at(11, 54)), /overlaps/);
  lib.tickSchedule(at(11, 55));
  assert.equal(lib.nowPlayingId, a.id);
  lib.transport('next');
  assert.equal(lib.nowPlayingId, b.id);
  lib.transport('next');
  assert.equal(lib.nowPlayingId, a.id);
  await lib.flush();
  const reopened = track(new Library(lib.file));
  reopened.tickSchedule(at(13, 0));
  assert.equal(reopened.find(reopened.nowPlayingId).item.mediaKey, picture.mediaKey);
  assert.equal(reopened.playbackLoop(), false);
  reopened.stop();
  reopened.tickSchedule(at(13, 15));
  assert.equal(reopened.holdClock, true);
  reopened.tickSchedule(at(11, 55, 6));
  assert.equal(reopened.nowPlayingId, a.id);
  reopened.tickSchedule(at(14, 0, 6));
  assert.equal(reopened.holdClock, true);
});

test('an overnight slot retains the same occurrence after midnight', (t) => {
  const { dir, lib } = fresh(t);
  const playlist = lib.createPlaylist('Night');
  lib.addReady(playlist.id, { kind: 'html', title: 'Night' });
  lib.saveSchedule({ start: '23:30', end: '01:00', loop: true, playlistId: playlist.id }, new Date(2030, 0, 1, 23, 31));
  const key = lib.scheduleWindow;
  const nonce = lib.playNonce;
  lib.tickSchedule(new Date(2030, 0, 2, 0, 5));
  assert.equal(lib.scheduleWindow, key);
  assert.equal(lib.playNonce, nonce);
  lib.tickSchedule(new Date(2030, 0, 2, 1));
  assert.equal(lib.holdClock, true);
});

test('quiet hours preserve the playhead and a phone wake lasts for the current overnight window', async (t) => {
  const { lib, track } = fresh(t);
  const at = (day, hours, minutes = 0) => new Date(2030, 0, day, hours, minutes);
  const item = lib.addReady(null, { title: 'Evening', kind: 'video', fileName: 'media.mp4', download: 'done' }).item;
  lib.seek(42);
  const transitions = [];
  lib.on('blackout', (active) => transitions.push(active));
  lib.setSettings({ quietHours: { start: '23:00', end: '07:00' } }, at(5, 22));
  assert.equal(lib.describe().blackoutActive, false);
  lib.tickSchedule(at(5, 23));
  assert.equal(lib.describe().paused, true);
  lib.transport('tick', { position: 99, slideIndex: 0 });
  lib.transport('ended');
  assert.equal(lib.nowPlayingId, item.id);
  assert.equal(lib.position, 42);
  lib.wakeFromBlackout(at(5, 23, 30));
  lib.tickSchedule(at(6, 1));
  assert.equal(lib.describe().paused, false);
  assert.deepEqual(transitions, [true, false]);

  await lib.flush();
  const reopened = track(new Library(lib.file));
  reopened.tickSchedule(at(6, 6, 59));
  assert.equal(reopened.blackoutActive, false);
  reopened.tickSchedule(at(6, 23));
  assert.equal(reopened.blackoutActive, true);
  reopened.tickSchedule(at(7, 7));
  assert.equal(reopened.describe().paused, false);
  assert.equal(reopened.nowPlayingId, item.id);
  assert.equal(reopened.position, 42);
  assert.throws(() => reopened.setSettings({ quietHours: { start: '07:00', end: '07:00' } }), { status: 400 });
});

test('quiet hours skip overnight schedule slots and start the slot active at wake', (t) => {
  const { lib } = fresh(t);
  const at = (day, hours, minutes = 0) => new Date(2030, 0, day, hours, minutes);
  const manual = lib.addReady(null, { kind: 'html', title: 'Evening' }).item;
  const overnight = lib.createPlaylist('Overnight');
  const breakfast = lib.createPlaylist('Breakfast');
  lib.addReady(overnight.id, { kind: 'html', title: 'Overnight page' });
  const morning = lib.addReady(breakfast.id, { kind: 'html', title: 'Breakfast page' }).item;
  lib.saveSchedule({ start: '00:00', end: '05:00', playlistId: overnight.id }, at(5, 22));
  lib.saveSchedule({ start: '06:30', end: '10:00', playlistId: breakfast.id }, at(5, 22));
  lib.setSettings({ quietHours: { start: '23:00', end: '07:00' } }, at(5, 22));
  lib.tickSchedule(at(5, 23));
  lib.tickSchedule(at(6, 1));
  lib.tickSchedule(at(6, 6, 45));
  assert.equal(lib.nowPlayingId, manual.id);
  assert.equal(lib.describe().activeScheduleId, null);
  lib.tickSchedule(at(6, 7));
  assert.equal(lib.nowPlayingId, morning.id);
  assert.equal(lib.describe().activeScheduleId, lib.schedule[1].id);
  assert.equal(lib.describe().paused, false);
});

test('library files are reusable and survive clearing the temporary queue', async (t) => {
  const { dir, lib, track } = fresh(t);
  const upload = lib.addUpload(null, { kind: 'image', fileName: 'media.png', download: 'done' }, true);
  assert.equal(lib.nowPlayingId, null);
  const playlist = lib.createPlaylist('Evening');
  const current = lib.addLibraryItem(upload.id, playlist.id, false).item;
  lib.runPlaylist(playlist.id);
  const queued = lib.addLibraryItem(upload.id, null, false).item;
  assert.equal(lib.nowPlayingId, current.id);
  assert.equal(queued.mediaKey, upload.mediaKey);
  assert.equal(lib.addLibraryItem(upload.id, null, false).duplicate, true);
  assert.equal(lib.nowPlayingId, current.id);
  const { item: link } = video(lib, 'abcdefghijk');
  lib.update(link.id, { status: 'ready', download: 'done', fileName: 'media.mp4' });
  const saved = lib.downloads[0];
  lib.clearQueue();
  await lib.flush();
  const reopened = track(new Library(lib.file));
  assert.equal(reopened.uploads[0].id, upload.id);
  assert.equal(reopened.downloads[0].id, saved.id);
  assert.equal(reopened.nowPlayingId, current.id);
  assert.equal(reopened.addLibraryItem(saved.id, 'global-screensavers', true).item.mediaKey, link.mediaKey);
  reopened.remove(upload.id);
  assert.equal(reopened.mediaInUse(upload.mediaKey), true);
  assert.equal(reopened.find(current.id).item.fileName, 'media.png');
});

test('opening legacy state discovers retained uploads and downloads once', async (t) => {
  const { dir, lib, track } = fresh(t);
  const upload = lib.addReady(null, { kind: 'image', fileName: 'media.png', download: 'done' }).item;
  lib.saveQueueAs('Backup');
  const { item: link } = video(lib, 'abcdefghijk');
  lib.update(link.id, { status: 'ready', download: 'done', fileName: 'media.mp4' });
  const old = lib.toJSON();
  delete old.uploads;
  delete old.downloads;
  await lib.flush();
  fs.writeFileSync(lib.file, JSON.stringify(old));
  const migrated = track(new Library(lib.file));
  assert.deepEqual(migrated.uploads.map(({ mediaKey }) => mediaKey), [upload.mediaKey]);
  assert.deepEqual(migrated.downloads.map(({ mediaKey }) => mediaKey), [link.mediaKey]);
  await migrated.flush();
  assert.equal(track(new Library(lib.file)).uploads[0].id, migrated.uploads[0].id);
  migrated.remove(migrated.uploads[0].id);
  await migrated.flush();
  assert.equal(track(new Library(lib.file)).uploads.length, 0);
});

test('playlist and global screensaver videos persist without entering playback', async (t) => {
  const { dir, lib, track } = fresh(t);
  const playlist = lib.createPlaylist('Evening');
  const global = lib.addLink({
    playlistId: 'global-screensavers', url: 'https://www.youtube.com/watch?v=abcdefghijk',
  }).item;
  lib.runPlaylist(playlist.id);
  const wallpaper = lib.addLink({
    playlistId: playlist.id, url: global.sourceUrl, screensaver: true,
  }).item;
  assert.equal(lib.nowPlayingId, null);
  const audio = lib.addReady(playlist.id, { title: 'Audio', fileName: 'media.wav', download: 'done' }).item;
  assert.equal(lib.nowPlayingId, audio.id);
  lib.play(global.id);
  lib.play(wallpaper.id);
  assert.equal(lib.nowPlayingId, audio.id);
  await lib.flush();
  const restored = track(new Library(lib.file));
  assert.equal(restored.describe().screensavers[0].id, global.id);
  assert.equal(restored.find(wallpaper.id).item.screensaver, true);
  assert.throws(() => restored.patchItem(audio.id, { screensaver: true }), /with a picture/);
  restored.patchItem(wallpaper.id, { screensaver: false });
  restored.transport('next');
  assert.equal(restored.nowPlayingId, wallpaper.id);
});

test('a renamed playlist item keeps its own title through metadata updates and reload', async (t) => {
  const { dir, lib, track } = fresh(t);
  const { item } = video(lib, 'abcdefghijk');
  const playlist = lib.saveQueueAs('Evening');
  const [copy] = playlist.items;
  lib.patchItem(copy.id, { title: '  Evening  mix  ' });
  lib.update(item.id, { title: 'Source title', duration: 120 });

  await lib.flush();
  const reopened = track(new Library(lib.file));
  reopened.update(item.id, { title: 'Refreshed source title' });
  assert.equal(reopened.find(copy.id).item.title, 'Evening mix');
  assert.equal(reopened.find(copy.id).item.duration, 120);
  assert.equal(reopened.find(item.id).item.title, 'Refreshed source title');
});

test('a new room starts on the clock, and the first link takes the screen', (t) => {
  const { dir, lib } = fresh(t);
  assert.equal(lib.holdClock, true);
  assert.equal(lib.loop, true);
  const added = video(lib, 'abcdefghijk');
  assert.equal(added.duplicate, false);
  assert.equal(lib.holdClock, false);
  assert.equal(lib.nowPlayingId, added.item.id);
  assert.equal(lib.paused, false);
});

test('adding a link that is already there plays it again', (t) => {
  const { dir, lib } = fresh(t);
  const added = video(lib, 'abcdefghijk');
  lib.stop();
  assert.equal(lib.holdClock, true);
  const again = video(lib, 'abcdefghijk');
  assert.equal(again.duplicate, true);
  assert.equal(again.item.id, added.item.id);
  assert.equal(lib.holdClock, false);
  assert.equal(lib.nowPlayingId, added.item.id);
  assert.equal(lib.items.length, 1);
});

test('running a playlist plays it, and removing the current item plays the next one', (t) => {
  const { dir, lib } = fresh(t);
  const playlist = lib.createPlaylist('Eve');
  const first = video(lib, 'aaaaaaaaaaa', playlist.id);
  const second = video(lib, 'bbbbbbbbbbb', playlist.id);
  const third = video(lib, 'ccccccccccc', playlist.id);
  assert.equal(lib.holdClock, true);
  assert.equal(lib.nowPlayingId, null);
  lib.play(second.item.id);
  assert.equal(lib.screenId, playlist.id);
  assert.equal(lib.holdClock, false);
  lib.remove(second.item.id);
  assert.equal(lib.nowPlayingId, third.item.id);
  assert.notEqual(lib.nowPlayingId, first.item.id);
});

test('playlist screensaver items persist and stay out of the playback sequence', async (t) => {
  const { dir, lib, track } = fresh(t);
  const playlist = lib.createPlaylist('Music');
  const { item: picture } = lib.addReady(playlist.id, { kind: 'image', fileName: 'media.png', download: 'done' });
  const { item: song } = lib.addReady(playlist.id, { fileName: 'media.mp3', download: 'done' });
  const { item: page } = lib.addLink({ playlistId: playlist.id, url: 'https://example.org' });
  const { item: videoItem } = lib.addReady(playlist.id, { fileName: 'media.mp4', download: 'done' });

  lib.runPlaylist(playlist.id);
  assert.equal(lib.nowPlayingId, picture.id);
  lib.patchItem(picture.id, { screensaver: true });
  lib.patchItem(page.id, { screensaver: true });
  lib.patchItem(videoItem.id, { playAsAudio: true });
  await lib.flush();
  assert.equal(track(new Library(lib.file)).find(videoItem.id).item.playAsAudio, true);
  assert.equal(lib.nowPlayingId, song.id);
  lib.runPlaylist(playlist.id);
  assert.equal(lib.nowPlayingId, song.id);
  lib.ended();
  assert.equal(lib.nowPlayingId, videoItem.id);
  lib.previous();
  assert.equal(lib.nowPlayingId, song.id);
  lib.remove(song.id);
  assert.equal(lib.nowPlayingId, videoItem.id);
  lib.remove(videoItem.id);
  lib.resume();
  assert.equal(lib.nowPlayingId, null);
  assert.equal(lib.screenId, playlist.id);

  await lib.flush();
  const restored = track(new Library(lib.file));
  assert.deepEqual(restored.describe().playlists[0].items.map((item) => [item.id, item.screensaver]), [
    [picture.id, true], [page.id, true],
  ]);
  assert.equal(song.audioOnly, true);
});

test('the end of the list wraps only while loop is on', (t) => {
  const { dir, lib } = fresh(t);
  const first = video(lib, 'aaaaaaaaaaa');
  video(lib, 'bbbbbbbbbbb');
  const last = video(lib, 'ccccccccccc');
  lib.play(last.item.id);
  lib.transport('ended');
  assert.equal(lib.nowPlayingId, first.item.id);
  lib.loop = false;
  lib.play(last.item.id);
  lib.transport('next');
  assert.equal(lib.nowPlayingId, last.item.id);
  assert.equal(lib.holdClock, true);
  assert.equal(lib.paused, true);
});

test('a video can repeat on its own and Next still advances the queue', async (t) => {
  const { dir, lib, track } = fresh(t);
  lib.setSettings({ loop: false });
  const { item: first } = lib.addReady(null, { fileName: 'media.mp4', download: 'done' });
  const { item: second } = lib.addReady(null, { fileName: 'media.mp4', download: 'done' });
  lib.patchItem(first.id, { repeat: true });
  lib.transport('tick', { position: 14, duration: 14 });
  const previousNonce = lib.playNonce;
  lib.transport('ended', { playNonce: previousNonce });
  assert.equal(lib.nowPlayingId, first.id);
  assert.equal(lib.position, 0);
  assert.equal(lib.playNonce, previousNonce + 1);
  lib.transport('ended', { playNonce: previousNonce });
  assert.equal(lib.playNonce, previousNonce + 1);
  await lib.flush();
  assert.equal(track(new Library(lib.file)).describe().items[0].repeat, true);
  lib.transport('next');
  assert.equal(lib.nowPlayingId, second.id);
  assert.equal(lib.duration, 0);
});

test('playlist timing persists and a playback limit advances the active item', async (t) => {
  const { dir, lib, track } = fresh(t);
  const playlist = lib.createPlaylist('Timing');
  const { item: clip } = lib.addReady(playlist.id, { fileName: 'media.mp4', download: 'done' });
  const { item: deck } = lib.addReady(playlist.id, { kind: 'slides', fileName: 'deck.pdf', download: 'done' });
  lib.patchItem(clip.id, { playSeconds: 90 });
  lib.patchItem(deck.id, { pageSeconds: 5, slideTiming: { page: 2, seconds: 12 } });
  lib.patchItem(deck.id, { slideTiming: { page: 4, seconds: 1 } });
  assert.throws(() => lib.patchItem(deck.id, { slideTiming: { page: 0, seconds: 5 } }), /slide number/);
  lib.runPlaylist(playlist.id);
  lib.transport('tick', { playNonce: lib.playNonce, position: 89 });
  assert.equal(lib.nowPlayingId, clip.id);
  lib.transport('tick', { playNonce: lib.playNonce, position: 90 });
  assert.equal(lib.nowPlayingId, deck.id);

  await lib.flush();
  const restored = track(new Library(lib.file));
  assert.equal(restored.find(clip.id).item.playSeconds, 90);
  assert.equal(restored.find(deck.id).item.pageSeconds, 5);
  assert.deepEqual(restored.find(deck.id).item.slideSeconds, { 2: 12, 4: 1 });
  restored.patchItem(clip.id, { playSeconds: null });
  restored.patchItem(deck.id, { slideTiming: { page: 2, seconds: null } });
  assert.equal(restored.find(clip.id).item.playSeconds, null);
  assert.deepEqual(restored.find(deck.id).item.slideSeconds, { 4: 1 });
});

test('playback ticks stay off the full room update', (t) => {
  const { dir, lib } = fresh(t);
  const events = [];
  lib.on('progress', () => events.push('progress'));
  lib.on('change', () => events.push('change'));
  lib.transport('tick', { position: 3, duration: 10 });
  assert.equal(lib.position, 3);
  assert.equal(lib.duration, 10);
  assert.deepEqual(events, ['progress']);
  lib.transport('tick', { slideIndex: 2, position: 0, duration: 0 });
  assert.equal(lib.slideIndex, 2);
  assert.deepEqual(events, ['progress', 'change']);
  lib.transport('tick', { slideIndex: 2, position: 1, duration: 0 });
  assert.deepEqual(events, ['progress', 'change', 'progress']);
  lib.transport('tick', { playNonce: lib.playNonce + 1, position: 50, duration: 10 });
  assert.equal(lib.position, 1);
  assert.deepEqual(events, ['progress', 'change', 'progress']);
  lib.seek(8);
  assert.equal(events.at(-1), 'change');
  assert.equal(lib.position, 8);

  const { item } = video(lib, 'abcdefghijk');
  const from = events.length;
  lib.setProgress(item.id, 0.25);
  lib.setProgress(item.id, 0.25);
  assert.equal(item.download, 'downloading');
  assert.equal(item.progress, 0.25);
  assert.equal(lib.downloading, true);
  assert.deepEqual(events.slice(from), ['progress']);
  lib.update(item.id, { download: 'done', progress: 1, status: 'ready' });
  assert.equal(lib.downloading, false);
  assert.equal(item.download, 'done');
  assert.deepEqual(events.slice(from), ['progress', 'change']);
});

test('stop returns to the clock without dropping the queue', (t) => {
  const { dir, lib } = fresh(t);
  const added = video(lib, 'abcdefghijk');
  video(lib, 'zzzzzzzzzzz');
  const playNonce = lib.playNonce;
  lib.stop();
  lib.transport('ended', { playNonce });
  assert.equal(lib.holdClock, true);
  assert.equal(lib.paused, true);
  assert.equal(lib.nowPlayingId, added.item.id);
  assert.equal(lib.items.length, 2);
});

test('bringNext places an item immediately after the one on screen', (t) => {
  const { dir, lib } = fresh(t);
  const first = video(lib, 'aaaaaaaaaaa');
  const second = video(lib, 'bbbbbbbbbbb');
  const third = video(lib, 'ccccccccccc');
  lib.bringNext(third.item.id);
  assert.deepEqual(lib.items.map((item) => item.id), [first.item.id, third.item.id, second.item.id]);
  lib.bringNext(first.item.id);
  assert.deepEqual(lib.items.map((item) => item.id), [first.item.id, third.item.id, second.item.id]);
});

test('a finished download starts the copy that is actually on screen', (t) => {
  const { dir, lib } = fresh(t);
  const saved = lib.createPlaylist('Saved');
  const origin = video(lib, 'abcdefghijk', saved.id);
  const copy = blankItem({
    mediaKey: origin.item.mediaKey,
    kind: 'video',
    title: 'Copy',
    status: 'queued',
    download: 'pending',
  });
  lib.items.push(copy);
  lib.holdClock = false;
  lib.nowPlayingId = null;
  lib.update(origin.item.id, {
    status: 'ready',
    streamUrl: 'https://cdn.example/a.mp4',
    streamAt: Date.now(),
  });
  assert.equal(isPlayable(copy), true);
  assert.equal(lib.screenId, null);
  assert.equal(lib.nowPlayingId, copy.id);
});

test('reload drops an expired stream and resumes an interrupted download', async (t) => {
  const { dir, lib, track } = fresh(t);
  const added = video(lib, 'abcdefghijk');
  added.item.status = 'resolving';
  added.item.download = 'downloading';
  added.item.streamUrl = 'https://cdn.example/old.mp4';
  added.item.streamAt = Date.now() - 5 * 60 * 60 * 1000;
  lib.holdClock = false;
  lib.nowPlayingId = null;
  await lib.persist();
  const mode = fs.statSync(lib.file).mode & 0o777;
  assert.equal(mode, 0o600);
  const again = track(new Library(lib.file));
  assert.equal(again.items[0].status, 'queued');
  assert.equal(again.items[0].download, 'pending');
  assert.equal(again.items[0].streamUrl, null);
  assert.equal(again.holdClock, false);
  assert.equal(again.code, lib.code);
});

test('a change is told to the room before the file is written', async (t) => {
  const { lib } = fresh(t);
  let written = true;
  lib.on('change', () => {
    try {
      written = JSON.parse(fs.readFileSync(lib.file, 'utf8')).items.some((item) => item.title === 'Later');
    } catch {
      written = false;
    }
  });
  lib.addReady(null, { kind: 'html', title: 'Later' });
  assert.equal(written, false);
  await lib.flush();
  assert.equal(JSON.parse(fs.readFileSync(lib.file, 'utf8')).items[0].title, 'Later');
});

test('a built-in scene can be added to a screensaver list and stays out of playback', (t) => {
  const { lib } = fresh(t);
  const playlist = lib.createPlaylist('Evening');
  assert.throws(() => lib.addBuiltin('missing', playlist.id), /gone/);
  assert.throws(() => lib.addBuiltin('arcs', null), /screensaver list/);
  const added = lib.addBuiltin('arcs', 'global-screensavers');
  assert.equal(added.duplicate, false);
  assert.equal(added.item.screensaver, true);
  assert.equal(added.item.sourceUrl, '/scenes/arcs.html');
  assert.equal(added.item.pageSeconds, 60);
  assert.equal(lib.items.length, 0);
  assert.equal(lib.addBuiltin('arcs', 'global-screensavers').duplicate, true);
  assert.equal(lib.screensavers.length, 1);
  const onPlaylist = lib.addBuiltin('dunes', playlist.id);
  assert.equal(onPlaylist.item.screensaver, true);
  assert.equal(playlist.items.filter((item) => !item.screensaver).length, 0);
  assert.equal(isPlayable(onPlaylist.item), true);
});

test('a screensaver is chosen directly and a link can wait in Files', async (t) => {
  const { lib, track } = fresh(t);
  assert.throws(() => lib.setSaverPick(null, 'scene:missing'), /gone/);
  lib.setSaverPick('global-screensavers', 'scene:arcs');
  assert.equal(lib.saverPick, 'scene:arcs');
  const added = lib.addBuiltin('dunes', 'global-screensavers');
  lib.setSaverPick(null, `item:${added.item.id}`);
  assert.equal(lib.saverPick, `item:${added.item.id}`);
  lib.remove(added.item.id);
  assert.equal(lib.saverPick, null);
  const fetched = lib.addLibraryLink({ url: 'https://www.youtube.com/watch?v=abcdefghijk' });
  assert.equal(fetched.duplicate, false);
  assert.equal(lib.items.length, 0);
  assert.equal(lib.downloads[0].kind, 'video');
  assert.equal(lib.addLibraryLink({ url: 'https://www.youtube.com/watch?v=abcdefghijk' }).duplicate, true);
  assert.throws(() => lib.addLibraryLink({ url: ' ' }), /link/);
  await lib.flush();
  const reopened = track(new Library(lib.file));
  lib.setSaverPick(null, 'scene:edge');
  await lib.flush();
  const again = track(new Library(lib.file));
  assert.equal(again.saverPick, 'scene:edge');
  assert.equal(reopened.downloads.length, 1);
});

test('a file or playlist can be placed next in the queue', (t) => {
  const { lib } = fresh(t);
  const first = lib.addReady(null, { kind: 'html', title: 'First', sourceUrl: 'https://example.com/a' }).item;
  lib.addReady(null, { kind: 'html', title: 'Second', sourceUrl: 'https://example.com/b' });
  lib.play(first.id);
  const file = lib.addUpload(null, {
    kind: 'html', title: 'File', sourceUrl: 'https://example.com/c', status: 'ready',
  }, true);
  const queued = lib.queueNext(file.id);
  assert.equal(queued.duplicate, false);
  assert.deepEqual(lib.items.map((item) => item.title), ['First', 'File', 'Second']);
  assert.equal(lib.queueNext(file.id).duplicate, true);
  assert.equal(lib.items.filter((item) => item.title === 'File').length, 1);
  const playlist = lib.createPlaylist('Evening');
  lib.addReady(playlist.id, { kind: 'html', title: 'A', sourceUrl: 'https://example.com/d' });
  lib.addReady(playlist.id, { kind: 'html', title: 'B', sourceUrl: 'https://example.com/e' });
  lib.queuePlaylistNext(playlist.id);
  assert.deepEqual(lib.items.map((item) => item.title), ['First', 'A', 'B', 'File', 'Second']);
  assert.throws(() => lib.queuePlaylistNext(lib.createPlaylist('Empty').id), /playback/);
});

test('the clock overlay stays on after a restart', async (t) => {
  const { lib, track } = fresh(t);
  assert.equal(lib.describe().showClock, false);
  lib.setSettings({ showClock: true });
  assert.equal(lib.describe().showClock, true);
  await lib.flush();
  assert.equal(track(new Library(lib.file)).showClock, true);
});
