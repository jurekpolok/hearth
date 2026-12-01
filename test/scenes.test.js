import assert from 'node:assert/strict';
import test from 'node:test';
import { activeScenes, presentScene, screensaverItems, SCENES, sceneById } from '../src/public/scenes.js';

test('built-in scenes play only when nothing else is set', () => {
  const builtin = SCENES.map(presentScene);
  assert.equal(builtin.length, 5);
  assert.equal(sceneById('teal').title, 'Field · teal');
  assert.equal(builtin[0].pageUrl, '/scenes/arcs.html');
  const own = [{ id: 'photo', playable: true, audioOnly: false, screensaver: true }];
  assert.deepEqual(activeScenes(own, builtin), own);
  assert.equal(activeScenes([], builtin).length, 5);
  assert.deepEqual(activeScenes([{ playable: false }, { playable: true, audioOnly: true }], builtin).map((item) => item.id), builtin.map((item) => item.id));
  assert.deepEqual(activeScenes(own, builtin, 'scene:dunes').map((item) => item.sceneId), ['dunes']);
  assert.deepEqual(activeScenes(own, builtin, 'item:photo'), own);
  assert.deepEqual(activeScenes(own, builtin, 'scene:missing'), own);
  assert.equal(activeScenes([], builtin, 'item:gone').length, 5);
  const library = screensaverItems({
    stage: 'audio', idle: false, playlist: null, screensavers: [], scenes: builtin, saverPick: 'scene:cross',
  });
  assert.deepEqual(library.map((item) => item.sceneId), ['cross']);
  const playlistScene = screensaverItems({
    stage: 'audio', idle: false,
    playlist: { saverPick: 'scene:teal', items: [] },
    screensavers: [], scenes: builtin, saverPick: 'scene:cross',
  });
  assert.deepEqual(playlistScene.map((item) => item.sceneId), ['teal']);
});
