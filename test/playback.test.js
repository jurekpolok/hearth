import assert from 'node:assert/strict';
import test from 'node:test';
import { playbackRecovery, playbackSource } from '../src/public/playback.js';

test('playback keeps the current stream until a saved file is ready', () => {
  const stream = 'https://cdn.example/live.mp4';
  const file = 'https://tv.local/media/abc/media.mp4';
  assert.deepEqual(playbackSource({ streamUrl: stream, playNonce: 3 }), { src: stream, swap: false });
  assert.deepEqual(playbackSource({
    streamUrl: stream, appliedSrc: stream, appliedNonce: '3', playNonce: 3,
  }), { src: stream, swap: false });
  assert.deepEqual(playbackSource({
    fileUrl: file, streamUrl: stream, appliedSrc: stream, appliedNonce: '3', playNonce: 3,
  }), { src: file, swap: true });
  assert.deepEqual(playbackSource({
    fileUrl: file, streamUrl: stream, appliedSrc: file, appliedNonce: '3', playNonce: 3,
  }), { src: file, swap: false });
  assert.deepEqual(playbackSource({
    fileUrl: file, streamUrl: stream, appliedSrc: stream, appliedNonce: '3', playNonce: 4,
  }), { src: file, swap: false });
  const fresh = 'https://cdn.example/fresh.mp4';
  assert.deepEqual(playbackSource({
    streamUrl: fresh, appliedSrc: stream, appliedNonce: '3', playNonce: 3,
  }), { src: stream, swap: false });
  assert.deepEqual(playbackSource({
    fileUrl: file, streamUrl: fresh, appliedSrc: stream, appliedNonce: '3', playNonce: 3,
  }), { src: file, swap: true });
});

test('a saved file is recovered in place and a new stream is used before a re-queue', () => {
  const file = 'https://tv.local/media/abc/media.mp4';
  const stream = 'https://cdn.example/live.mp4';
  const fresh = 'https://cdn.example/fresh.mp4';
  assert.deepEqual(playbackRecovery({
    download: 'done', fileUrl: file, streamUrl: stream, currentSrc: stream, reloads: 0,
  }), { action: 'use', src: file });
  assert.deepEqual(playbackRecovery({
    download: 'done', fileUrl: file, streamUrl: stream, currentSrc: file, reloads: 0,
  }), { action: 'reload', src: file });
  assert.deepEqual(playbackRecovery({
    download: 'done', fileUrl: file, streamUrl: stream, currentSrc: file, reloads: 2,
  }), { action: 'use', src: stream });
  assert.deepEqual(playbackRecovery({
    download: 'pending', streamUrl: fresh, currentSrc: stream, reloads: 0,
  }), { action: 'use', src: fresh });
  assert.deepEqual(playbackRecovery({
    download: 'pending', streamUrl: stream, currentSrc: stream, reloads: 0,
  }), { action: 'retry' });
  assert.deepEqual(playbackRecovery({
    download: 'done', fileUrl: file, currentSrc: file, reloads: 2,
  }), { action: 'stay' });
});
