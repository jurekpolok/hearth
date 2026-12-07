import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startServer } from '../src/server.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function stubIngest() {
  return { stop() {}, soffice: null, ffmpeg: null, async reinstall() {} };
}

async function boot(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-server-'));
  const started = await startServer({
    dataDir: dir,
    port: 0,
    weather: false,
    ingest: stubIngest(),
    ...extra,
  });
  return { dir, started };
}

function call(port, { method = 'GET', path: pathname = '/', body = null, token = '', headers = {} } = {}) {
  const payload = body == null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body)));
  const requestHeaders = { ...headers };
  if (token) requestHeaders.Authorization = `Bearer ${token}`;
  if (payload && !Buffer.isBuffer(body)) requestHeaders['Content-Type'] = 'application/json';
  if (payload) requestHeaders['Content-Length'] = payload.length;
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: pathname, headers: requestHeaders }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        const type = res.headers['content-type'] || '';
        resolve({
          status: res.statusCode,
          headers: res.headers,
          raw,
          text: raw.toString('utf8'),
          json: type.includes('json') && raw.length ? JSON.parse(raw.toString('utf8')) : null,
        });
      });
    });
    req.on('error', reject);
    if (payload) req.end(payload);
    else req.end();
  });
}

function multipart(filename, file, type) {
  const boundary = '----hearthtest';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body, boundary };
}

test('a guest QR grants queue additions without exposing the room or starting playback', async () => {
  const { dir, started } = await boot({ trustLoopback: false, addresses: () => ['127.0.0.1'] });
  const { port, library } = started;
  const post = (pathname, token, body = {}) => call(port, { method: 'POST', path: pathname, token, body });
  try {
    assert.equal((await post('/api/guest/invite')).status, 401);
    const owner = library.pair(library.code);
    const invitation = (await post('/api/guest/invite', owner)).json;
    assert.match(invitation.qr, /^data:image\/png;base64,/);
    const url = new URL(invitation.url);
    assert.equal(url.pathname, '/guest');
    assert.equal(url.search, '');
    const guest = url.hash.slice(1);
    assert.equal((await call(port, { path: '/api/guest', token: guest })).status, 200);
    const add = (source) => post('/api/guest/queue', guest, { url: source });
    assert.equal((await add('file:///example')).status, 400);
    assert.equal((await call(port, { path: '/api/state', token: guest })).status, 401);
    assert.equal((await post('/api/transport', guest, { action: 'next' })).status, 401);
    assert.equal((await post('/api/guest/invite', guest)).status, 401);
    assert.equal((await post('/api/queue', guest, { url: 'https://example.com/' })).status, 401);

    const first = 'https://example.com/first';
    assert.equal((await add(first)).json.duplicate, false);
    assert.equal(library.holdClock, true);
    assert.equal(library.nowPlayingId, null);
    assert.equal((await add(first)).json.duplicate, true);
    const pending = library.addLink({ url: 'https://www.youtube.com/watch?v=abcdefghijk' }).item;
    await add('https://www.youtube.com/watch?v=zyxwvutsrqp');
    const guestItem = library.items.at(-1);
    library.update(guestItem.id, { streamUrl: 'https://example.com/ready.mp4' });
    assert.equal(library.nowPlayingId, pending.id);

    assert.equal((await post('/api/guest/end', owner)).status, 200);
    assert.equal((await add('https://example.com/another')).status, 401);
    const next = (await post('/api/guest/invite', owner)).json;
    assert.notEqual(new URL(next.url).hash, url.hash);
  } finally {
    await started.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('remote quit acknowledges the request and closes with an active media transfer', async () => {
  let response;
  let finishedBeforeQuit;
  let shutdown;
  let mediaRequest;
  let deadline;
  const { dir, started } = await boot({
    trustLoopback: false,
    host: { quit() {
      finishedBeforeQuit = response.writableFinished;
      shutdown = started.close();
    } },
  });
  started.server.prependListener('request', (req, res) => {
    if (req.url === '/api/quit') response = res;
  });
  try {
    const request = { method: 'POST', path: '/api/quit', body: {} };
    assert.equal((await call(started.port, request)).status, 401);
    assert.equal(shutdown, undefined);

    const token = started.library.pair(started.library.code);
    const media = path.join(dir, 'media', 'slow', 'media.mp4');
    fs.mkdirSync(path.dirname(media), { recursive: true });
    fs.closeSync(fs.openSync(media, 'w'));
    fs.truncateSync(media, 32 * 1024 * 1024);
    await new Promise((resolve, reject) => {
      mediaRequest = http.get({ hostname: '127.0.0.1', port: started.port, path: '/media/slow/media.mp4',
        headers: { Authorization: `Bearer ${token}` } }, (res) => {
        res.on('error', () => {});
        res.pause();
        if (res.statusCode === 200) resolve();
        else reject(new Error(`Media request returned ${res.statusCode}.`));
      });
      mediaRequest.on('error', reject);
    });
    const acknowledgement = await call(started.port, { ...request, token });
    assert.equal(acknowledgement.status, 200);
    assert.deepEqual(acknowledgement.json, { ok: true });
    assert.equal(finishedBeforeQuit, true);
    assert.ok(shutdown);
    await Promise.race([shutdown, new Promise((resolve, reject) => {
      deadline = setTimeout(() => reject(new Error('The active media transfer blocked shutdown.')), 2500);
    })]);
  } finally {
    clearTimeout(deadline);
    mediaRequest?.destroy();
    await (shutdown ?? started.close());
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loopback can queue, stream events, upload, and range a file', async () => {
  const { dir, started } = await boot();
  try {
    const home = await call(started.port, { path: '/' });
    const tv = await call(started.port, { path: '/tv' });
    assert.equal(home.status, 200);
    assert.match(home.text, /Hearth/);
    assert.match(tv.text, /id="clock"/);

    const queued = await call(started.port, {
      method: 'POST',
      path: '/api/queue',
      body: { url: 'https://www.youtube.com/watch?v=abcdefghijk' },
    });
    assert.equal(queued.status, 200);
    assert.equal(queued.json.duplicate, false);

    const again = await call(started.port, {
      method: 'POST',
      path: '/api/queue',
      body: { url: 'https://www.youtube.com/watch?v=abcdefghijk' },
    });
    assert.equal(again.json.duplicate, true);
    assert.equal(again.json.title.length > 0, true);

    const third = await call(started.port, {
      method: 'POST',
      path: '/api/queue',
      body: { url: 'https://www.youtube.com/watch?v=zzzzzzzzzzz' },
    });
    const moved = await call(started.port, {
      method: 'POST',
      path: '/api/items/next',
      body: { id: third.json.id },
    });
    assert.equal(moved.status, 200);
    const state = await call(started.port, { path: '/api/state' });
    assert.deepEqual(state.json.items.map((item) => item.id), [queued.json.id, third.json.id]);

    const sse = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no sse')), 3000);
      const req = http.get({ hostname: '127.0.0.1', port: started.port, path: '/api/events' }, (res) => {
        res.setEncoding('utf8');
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk;
          if (buf.includes('event: state') && buf.includes(started.library.code)) {
            clearTimeout(timer);
            req.destroy();
            resolve(buf);
          }
        });
      });
      req.on('error', (error) => {
        if (error.code !== 'ECONNRESET') {
          clearTimeout(timer);
          reject(error);
        }
      });
    });
    assert.match(sse, /"holdClock":false/);

    const qr = await call(started.port, { path: '/api/qr.svg' });
    assert.equal(qr.status, 200);
    assert.match(qr.text, /<svg/);

    const vendor = await call(started.port, { path: '/vendor/pdf.min.mjs' });
    assert.equal(vendor.status, 200);
    assert.match(vendor.text, /pdfjs|getDocument|GlobalWorkerOptions/);

    const picture = multipart('dot.png', PNG, 'image/png');
    const uploaded = await call(started.port, {
      method: 'POST',
      path: '/api/upload',
      body: picture.body,
      headers: { 'Content-Type': `multipart/form-data; boundary=${picture.boundary}` },
    });
    assert.equal(uploaded.status, 200);
    const listed = await call(started.port, { path: '/api/state' });
    const image = listed.json.items.find((item) => item.id === uploaded.json.id);
    assert.equal(image.kind, 'image');
    assert.equal(image.fileName, 'media.png');
    assert.equal(image.playable, true);
    const ranged = await call(started.port, {
      path: image.fileUrl,
      headers: { Range: 'bytes=0-3' },
    });
    assert.equal(ranged.status, 206);
    assert.equal(ranged.headers['content-range'], `bytes 0-3/${PNG.length}`);
    assert.equal(ranged.raw.length, 4);
  } finally {
    await started.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a remote phone needs the code, and an uploaded page stays reachable', async () => {
  const { dir, started } = await boot({ trustLoopback: false, lockoutMs: 500 });
  const bad = started.library.code === '0000' ? '1111' : '0000';
  try {
    const denied = await call(started.port, { method: 'POST', path: '/api/queue', body: { url: 'https://example.com' } });
    assert.equal(denied.status, 401);
    const wrong = await call(started.port, { method: 'POST', path: '/api/pair', body: { code: bad } });
    assert.equal(wrong.status, 401);
    const paired = await call(started.port, { method: 'POST', path: '/api/pair', body: { code: started.library.code } });
    assert.equal(paired.status, 200);
    assert.equal(typeof paired.json.token, 'string');
    const open = await call(started.port, { path: '/api/state' });
    assert.equal(open.status, 401);
    const authed = await call(started.port, { path: '/api/state', token: paired.json.token });
    assert.equal(authed.status, 200);
    assert.equal(authed.json.code, started.library.code);
    const reset = await call(started.port, { method: 'POST', path: '/api/session/reset', token: paired.json.token, body: {} });
    assert.equal(reset.status, 403);

    const page = multipart('hello.html', Buffer.from('<!doctype html><p>Hello room</p>'), 'text/html');
    const uploaded = await call(started.port, {
      method: 'POST',
      path: '/api/upload',
      token: paired.json.token,
      body: page.body,
      headers: { 'Content-Type': `multipart/form-data; boundary=${page.boundary}` },
    });
    assert.equal(uploaded.status, 200);
    const shown = await call(started.port, { path: `/pages/${uploaded.json.id}/` });
    assert.equal(shown.status, 200);
    assert.match(shown.text, /Hello room/);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const failed = await call(started.port, { method: 'POST', path: '/api/pair', body: { code: bad } });
      assert.equal(failed.status, 401);
    }
    const locked = await call(started.port, { method: 'POST', path: '/api/pair', body: { code: bad } });
    assert.equal(locked.status, 429);
  } finally {
    await started.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('TV pairing reset changes the code and invalidates old phone tokens', async (t) => {
  const { dir, started } = await boot();
  t.after(async () => {
    await started.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { port, library } = started;
  const code = library.code;
  assert.equal(started.publicState().hasPairedPhone, false);
  const token = library.pair(code);
  assert.equal(started.publicState().hasPairedPhone, true);
  await call(port, { method: 'POST', path: '/api/queue', body: { url: 'https://example.com' } });
  const reset = await call(port, { method: 'POST', path: '/api/session/reset', body: {} });
  assert.equal(reset.status, 200);
  assert.notEqual(library.code, code);
  assert.equal(library.hasToken(token), false);
  assert.equal(started.publicState().hasPairedPhone, false);
  assert.equal(library.items.length, 1);
  const old = await call(port, { method: 'POST', path: '/api/pair', body: { code } });
  assert.equal(old.status, 401);
  const replacement = await call(port, { method: 'POST', path: '/api/pair', body: { code: library.code } });
  assert.equal(replacement.status, 200);
  assert.equal(started.publicState().hasPairedPhone, true);
});

test('Room can select a city by coordinates and switch the cached forecast immediately', async (t) => {
  const { dir, started } = await boot({
    weatherFetch: async (url) => {
      assert.equal(new URL(url).searchParams.get('name'), 'Springfield');
      return Response.json({ results: [
        { name: 'Springfield', admin1: 'Illinois', country: 'United States', latitude: 39.8, longitude: -89.6 },
        { name: 'Springfield', admin1: 'Missouri', country: 'United States', latitude: 37.2, longitude: -93.3 },
      ] });
    },
  });
  t.after(async () => {
    await started.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { port, library } = started;
  const result = await call(port, { method: 'POST', path: '/api/places/search', body: { query: ' Springfield ' } });
  assert.equal(result.status, 200);
  const [, place] = result.json.places;
  assert.equal(place.name, 'Springfield, Missouri, United States');
  await call(port, { method: 'POST', path: '/api/settings', body: { place } });
  library.setWeather({ temp: 20, label: 'Clear', at: Date.now() });
  await call(port, { method: 'POST', path: '/api/settings', body: { units: 'f' } });
  const state = await call(port, { path: '/api/state' });
  assert.deepEqual(state.json.place, place);
  assert.equal(state.json.units, 'f');
  assert.equal(state.json.weather.temp, 68);
  await call(port, { method: 'POST', path: '/api/settings', body: { units: 'c' } });
  assert.equal(library.weather.temp, 20);
});

function sseEvents(text) {
  const events = [];
  const blocks = text.split('\n\n');
  if (!text.endsWith('\n\n')) blocks.pop();
  for (const block of blocks) {
    let name = '';
    let data = '';
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) name = line.slice(7);
      else if (line.startsWith('data: ')) data = line.slice(6);
    }
    if (!name || !data) continue;
    events.push({ name, data: JSON.parse(data) });
  }
  return events;
}

function watchEvents(port) {
  let buf = '';
  let notify = () => {};
  const req = http.get({ hostname: '127.0.0.1', port, path: '/api/events' }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (chunk) => {
      buf += chunk;
      notify();
    });
  });
  req.on('error', () => {});
  return {
    req,
    text: () => buf,
    waitFor(predicate, ms = 3000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timed out waiting for SSE\n${buf.slice(-800)}`)), ms);
        const check = () => {
          let value = false;
          try {
            value = predicate(buf);
          } catch {
            return;
          }
          if (!value) return;
          clearTimeout(timer);
          notify = () => {};
          resolve(value === true ? buf : value);
        };
        notify = check;
        check();
      });
    },
  };
}

test('a playback tick streams progress instead of the whole room', async (t) => {
  const { dir, started } = await boot();
  const sse = watchEvents(started.port);
  t.after(async () => {
    sse.req.destroy();
    await started.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await sse.waitFor((text) => sseEvents(text).some((event) => event.name === 'state'));
  const tick = await call(started.port, {
    method: 'POST',
    path: '/api/transport',
    body: { action: 'tick', position: 12.5, duration: 40 },
  });
  assert.equal(tick.status, 200);
  const progress = await sse.waitFor((text) => (
    sseEvents(text).find((event) => event.name === 'progress' && event.data.position === 12.5) || false
  ));
  assert.equal(progress.data.duration, 40);
  assert.equal(progress.data.downloads, undefined);
  assert.equal(JSON.stringify(progress.data).includes('playlists'), false);
  const room = sseEvents(sse.text()).find((event) => event.name === 'state');
  assert.equal(JSON.stringify(progress.data).length < JSON.stringify(room.data).length, true);

  const statesBeforePause = sseEvents(sse.text()).filter((event) => event.name === 'state').length;
  const pause = await call(started.port, {
    method: 'POST',
    path: '/api/transport',
    body: { action: 'pause' },
  });
  assert.equal(pause.status, 200);
  await sse.waitFor((text) => sseEvents(text).filter((event) => event.name === 'state').length > statesBeforePause);
  const paused = sseEvents(sse.text()).filter((event) => event.name === 'state').at(-1).data;
  assert.equal(paused.paused, true);
  assert.equal(paused.position, 12.5);

  const queued = await call(started.port, {
    method: 'POST',
    path: '/api/queue',
    body: { url: 'https://www.youtube.com/watch?v=abcdefghijk' },
  });
  assert.equal(queued.status, 200);
  started.library.setProgress(queued.json.id, 0.4);
  await sse.waitFor((text) => sseEvents(text).some((event) => event.name === 'progress'
    && event.data.downloads?.some((entry) => entry.id === queued.json.id && entry.progress === 0.4)));
  started.library.update(queued.json.id, { download: 'done', progress: 1, status: 'ready' });
  assert.equal(started.library.downloading, false);
  const moved = await call(started.port, {
    method: 'POST',
    path: '/api/transport',
    body: { action: 'tick', position: 15, duration: 40 },
  });
  assert.equal(moved.status, 200);
  const later = await sse.waitFor((text) => (
    sseEvents(text).find((event) => event.name === 'progress' && event.data.position === 15) || false
  ));
  assert.equal(later.data.downloads, undefined);
});

test('built-in scenes are served and a full disk is reported', async () => {
  const low = await boot({ diskFree: () => 1024 });
  try {
    const state = await call(low.started.port, { path: '/api/state' });
    assert.equal(state.json.diskLow, true);
    assert.equal(state.json.scenes.length, 5);
    assert.equal(state.json.scenes[0].pageUrl, '/scenes/arcs.html');
    const page = await call(low.started.port, { path: '/scenes/arcs.html' });
    assert.equal(page.status, 200);
    assert.match(page.text, /Liquid arcs/);
    assert.match(page.text, /id="scene"/);
    const escaped = await call(low.started.port, { path: '/scenes/%2e%2e/%2e%2e/package.json' });
    assert.equal(escaped.status, 404);
    const used = await call(low.started.port, {
      method: 'POST',
      path: '/api/scenes/use',
      body: { id: 'dunes', playlistId: 'global-screensavers' },
    });
    assert.equal(used.status, 200);
    assert.equal(used.json.duplicate, false);
    assert.equal(low.started.library.screensavers[0].title, 'Dust · dunes');
    const again = await call(low.started.port, {
      method: 'POST',
      path: '/api/scenes/use',
      body: { id: 'dunes', playlistId: 'global-screensavers' },
    });
    assert.equal(again.json.duplicate, true);
  } finally {
    await low.started.close();
    fs.rmSync(low.dir, { recursive: true, force: true });
  }
});

test('a phone can pin a screensaver and fetch a link into Files', async () => {
  const started = await boot();
  try {
    const pin = await call(started.started.port, {
      method: 'POST',
      path: '/api/screensaver',
      body: { playlistId: 'global-screensavers', pick: 'scene:teal' },
    });
    assert.equal(pin.status, 200);
    const state = await call(started.started.port, { path: '/api/state' });
    assert.equal(state.json.saverPick, 'scene:teal');
    const link = await call(started.started.port, {
      method: 'POST',
      path: '/api/library/link',
      body: { url: 'https://www.youtube.com/watch?v=abcdefghijk' },
    });
    assert.equal(link.status, 200);
    assert.equal(link.json.duplicate, false);
    assert.equal(started.started.library.downloads.length, 1);
    assert.equal(started.started.library.items.length, 0);
    const file = started.started.library.addUpload(null, {
      kind: 'html', title: 'Clip', sourceUrl: 'https://example.com/clip', status: 'ready',
    }, true);
    const next = await call(started.started.port, {
      method: 'POST',
      path: '/api/queue/next',
      body: { id: file.id },
    });
    assert.equal(next.status, 200);
    assert.equal(started.started.library.items[0].title, 'Clip');
  } finally {
    await started.started.close();
    fs.rmSync(started.dir, { recursive: true, force: true });
  }
});

test('a room with space does not warn', async () => {
  const open = await boot({ diskFree: () => 2 * 1024 * 1024 * 1024 });
  try {
    const state = await call(open.started.port, { path: '/api/state' });
    assert.equal(state.json.diskLow, false);
  } finally {
    await open.started.close();
    fs.rmSync(open.dir, { recursive: true, force: true });
  }
});
