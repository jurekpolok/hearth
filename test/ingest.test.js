import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Ingest, STREAM_REFRESH_MS } from '../src/ingest.js';
import { isPlayable, Library } from '../src/library.js';
import { downloadArgs, ensureYtDlp, parseProgress, ytDlpIsStale } from '../src/ytdlp.js';

function room() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-ingest-'));
  const library = new Library(path.join(dir, 'state.json'));
  return { dir, library, mediaDir: path.join(dir, 'media') };
}

async function waitFor(fn, ms = 8000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('timed out');
}

test('parseProgress reads a yt-dlp percent line', () => {
  assert.equal(parseProgress('[download]  42.0% of 10.00MiB'), 0.42);
  assert.equal(parseProgress('frame=1'), null);
});

test('saved video sorts by resolution and can merge separate tracks without imposing a cap', () => {
  const args = downloadArgs('https://example.com/video', '/tmp/media.%(ext)s', { ffmpeg: '/bin/ffmpeg' });
  assert.equal(args[args.indexOf('-f') + 1], 'bv*[ext=webm]+ba[ext=webm]/bv*[ext=mp4]+ba[ext=m4a]/bv*+ba/b');
  assert.match(args[args.indexOf('-S') + 1], /^res,/);
  assert.equal(args[args.indexOf('--ffmpeg-location') + 1], '/bin/ffmpeg');
  const fallback = downloadArgs('https://example.com/video', '/tmp/media.%(ext)s');
  assert.equal(fallback[fallback.indexOf('-f') + 1], 'b');
});

test('picture ingest saves the original image bytes', async (t) => {
  const { dir, library, mediaDir } = room();
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const ingest = new Ingest({
    library, mediaDir, binary: '/fake/yt-dlp', ffmpeg: null, soffice: null,
    fetchImpl: async () => new Response(image, { headers: { 'Content-Type': 'image/png' } }),
  });
  t.after(async () => {
    ingest.stop();
    await library.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { item } = library.addLink({ url: 'https://example.com/original.png' });
  await waitFor(() => item.download === 'done');
  assert.deepEqual(fs.readFileSync(path.join(mediaDir, item.id, item.fileName)), image);
});

test('a playlist expands, then a stream is playable before the file is saved', async () => {
  const { dir, library, mediaDir } = room();
  const calls = [];
  let playableBeforeFile = false;
  const ingest = new Ingest({
    library,
    mediaDir,
    binary: '/fake/yt-dlp',
    ffmpeg: null,
    soffice: null,
    ensureBinary: async () => '/fake/yt-dlp',
    run: async (_binary, args) => {
      calls.push(args);
      const url = args.at(-1);
      if (args.includes('--flat-playlist')) {
        return {
          code: 0,
          stdout: JSON.stringify({
            entries: [
              { webpage_url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', title: 'One' },
              { webpage_url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: 'Two' },
            ],
          }),
          stderr: '',
        };
      }
      if (args.includes('--dump-single-json')) {
        return {
          code: 0,
          stdout: JSON.stringify({ title: `Saved ${url.slice(-3)}`, uploader: 'Band', duration: 7200, vcodec: 'avc1' }),
          stderr: '',
        };
      }
      if (args.includes('-g')) return { code: 0, stdout: `https://cdn.example/${url.slice(-3)}.mp4\n`, stderr: '' };
      const template = args[args.indexOf('-o') + 1];
      const file = template.replace('%(ext)s', 'mp4');
      const item = library.allItems().find((entry) => entry.sourceUrl === url);
      playableBeforeFile = playableBeforeFile || (isPlayable(item) && !fs.existsSync(file));
      fs.writeFileSync(file, 'video');
      return { code: 0, stdout: '[download] 100% of 1.00MiB\n', stderr: '' };
    },
  });
  library.addLink({ url: 'https://www.youtube.com/playlist?list=PLnight' });
  try {
    await waitFor(() => library.items.length === 2 && library.items.every((item) => item.download === 'done' && item.fileName === 'media.mp4'));
    assert.equal(playableBeforeFile, true);
    assert.equal(calls.some((args) => args.includes('--flat-playlist')), true);
    assert.equal(calls.filter((args) => args.includes('-g')).length, 2);
    assert.equal(calls.filter((args) => args.includes('-g')).every((args) => args.includes('--check-formats')), true);
    assert.equal(library.items[0].title, 'Saved aaa');
    assert.equal(isPlayable(library.items[0]), true);
    assert.equal(fs.readFileSync(path.join(mediaDir, library.items[0].mediaKey, 'media.mp4'), 'utf8'), 'video');
  } finally {
    ingest.stop();
    await library.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a PowerPoint file explains that LibreOffice is required', async () => {
  const { dir, library, mediaDir } = room();
  const ingest = new Ingest({
    library,
    mediaDir,
    binary: '/fake/yt-dlp',
    ffmpeg: null,
    soffice: null,
    ensureBinary: async () => '/fake/yt-dlp',
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const added = library.addReady(null, {
    kind: 'slides',
    title: 'Carols',
    sourceFile: 'source.pptx',
    status: 'queued',
    download: 'pending',
    fileName: null,
  });
  fs.mkdirSync(path.join(mediaDir, added.item.mediaKey), { recursive: true });
  fs.writeFileSync(path.join(mediaDir, added.item.mediaKey, 'source.pptx'), 'not a real deck');
  try {
    await waitFor(() => added.item.status === 'failed');
    assert.match(added.item.error, /LibreOffice/);
    assert.equal(added.item.download, 'failed');
  } finally {
    ingest.stop();
    await library.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing video engine is kept until it is a week old', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-ytdlp-'));
  const file = path.join(dir, 'yt-dlp');
  fs.writeFileSync(file, 'x'.repeat(1_000_001));
  try {
    assert.equal(ytDlpIsStale(file), false);
    assert.equal(await ensureYtDlp(dir), file);
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    fs.utimesSync(file, old, old);
    assert.equal(ytDlpIsStale(file), true);
    assert.equal(await ensureYtDlp(dir), file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a week-old video engine is replaced without taking down the clock', async () => {
  const { dir, library, mediaDir } = room();
  const file = path.join(dir, 'yt-dlp');
  fs.writeFileSync(file, 'x'.repeat(1_000_001));
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  fs.utimesSync(file, old, old);
  const statuses = [];
  let fetched = 0;
  const ingest = new Ingest({
    library,
    mediaDir,
    binary: file,
    fetchBinary: async () => {
      fetched += 1;
      return file;
    },
    onEngine: (status) => statuses.push(status.status),
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  try {
    ingest.start();
    await waitFor(() => fetched === 1);
    assert.equal(statuses.includes('installing'), false);
    assert.equal(ingest.binary, file);
  } finally {
    ingest.stop();
    await library.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an old stream address is replaced without moving playback', async () => {
  const { dir, library, mediaDir } = room();
  const { item } = library.addReady(null, {
    kind: 'video',
    title: 'Clip',
    sourceUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
    status: 'ready',
    download: 'pending',
    streamUrl: 'https://cdn.example/old.mp4',
    streamAt: Date.now() - STREAM_REFRESH_MS - 1000,
  });
  library.play(item.id);
  library.position = 12;
  const nonce = library.playNonce;
  const ingest = new Ingest({
    library,
    mediaDir,
    binary: '/fake/yt-dlp',
    run: async (_binary, args) => {
      assert.equal(args.includes('-g'), true);
      return { code: 0, stdout: 'https://cdn.example/fresh.mp4\n', stderr: '' };
    },
  });
  try {
    await ingest.refreshStreams();
    assert.equal(item.streamUrl, 'https://cdn.example/fresh.mp4');
    assert.equal(library.position, 12);
    assert.equal(library.playNonce, nonce);
    assert.equal(library.nowPlayingId, item.id);
  } finally {
    ingest.stop();
    await library.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a failed copy leaves a playing stream on screen', async () => {
  const { dir, library, mediaDir } = room();
  const ingest = new Ingest({
    library,
    mediaDir,
    binary: '/fake/yt-dlp',
    ffmpeg: '/bin/ffmpeg',
    ensureBinary: async () => '/fake/yt-dlp',
    run: async (_binary, args) => {
      if (args.includes('--dump-single-json')) {
        return { code: 0, stdout: JSON.stringify({ title: 'Hymn', uploader: 'Choir', duration: 133, vcodec: 'vp9' }), stderr: '' };
      }
      if (args.includes('-g')) return { code: 0, stdout: 'https://cdn.example/hymn.mp4\n', stderr: '' };
      return { code: 1, stdout: '', stderr: 'ERROR: Postprocessing: Stream #1:0 -> #0:1 (copy)' };
    },
  });
  const { item } = library.addLink({ url: 'https://www.youtube.com/watch?v=abcdefghijk' });
  try {
    await waitFor(() => item.download === 'failed');
    assert.equal(item.status, 'ready');
    assert.equal(item.error, null);
    assert.equal(item.downloadError, 'The picture and sound could not be saved together.');
    assert.equal(item.streamUrl, 'https://cdn.example/hymn.mp4');
    assert.equal(isPlayable(item), true);
  } finally {
    ingest.stop();
    await library.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a new video resolves during another download and canceling a copy preserves its stream', async () => {
  const { dir, library, mediaDir } = room();
  const firstUrl = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
  const nextUrl = 'https://www.youtube.com/watch?v=bbbbbbbbbbb';
  let firstCopies = 0;
  const ingest = new Ingest({
    library, mediaDir, binary: '/fake/yt-dlp', ffmpeg: null, soffice: null,
    run: async (_binary, args, { signal, onStdout }) => {
      if (args.includes('--dump-single-json')) return { code: 0, stdout: '{"title":"Clip","vcodec":"avc1"}' };
      if (args.includes('-g')) return { code: 0, stdout: 'https://cdn.example/clip.mp4\n' };
      const file = args[args.indexOf('-o') + 1].replace('%(ext)s', 'mp4');
      if (args.at(-1) === firstUrl && ++firstCopies === 1) {
        fs.writeFileSync(`${file}.part`, 'partial');
        onStdout('[download] 32.0%');
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        onStdout('[download] 100.0%');
        return { code: 1, stderr: 'Interrupted' };
      }
      assert.equal(fs.existsSync(`${file}.part`), false);
      fs.writeFileSync(file, 'video');
      return { code: 0, stdout: '' };
    },
  });
  try {
    const first = library.addLibraryLink({ url: firstUrl }).item;
    await waitFor(() => first.progress === 0.32);
    const next = library.addLink({ url: nextUrl }).item;
    library.play(next.id, { requested: true });
    await waitFor(() => isPlayable(next));
    assert.equal(first.download, 'downloading');
    const firstStream = first.streamUrl;
    const alias = library.addLibraryItem(first.id, null, false).item;
    library.cancelDownload(alias.id);
    assert.equal(first.download, 'canceled');
    assert.equal(alias.download, 'canceled');
    assert.equal(isPlayable(first), true);
    assert.equal(library.nowPlayingId, next.id);
    library.retryDownload(first.id);
    await waitFor(() => first.download === 'done');
    assert.equal(first.streamUrl, firstStream);
    assert.equal(alias.fileName, first.fileName);
    assert.equal(firstCopies, 2);
  } finally {
    ingest.stop();
    await library.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
