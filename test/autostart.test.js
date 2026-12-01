import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { autostartFile, syncLoginItem } from '../src/autostart.js';

test('an unpackaged launch does not touch login items', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-auto-'));
  const calls = [];
  const result = syncLoginItem({
    openAtLogin: true,
    packaged: false,
    platform: 'darwin',
    home,
    setLoginItemSettings: (settings) => calls.push(settings),
  });
  assert.equal(result.applied, false);
  assert.equal(calls.length, 0);
  assert.equal(fs.existsSync(autostartFile(home)), false);
  fs.rmSync(home, { recursive: true, force: true });
});

test('linux writes one user autostart file and can remove it', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-auto-'));
  const on = syncLoginItem({
    openAtLogin: true,
    packaged: true,
    platform: 'linux',
    home,
    execPath: '/home/room/Hearth AppImage',
  });
  assert.equal(on.kind, 'desktop');
  const text = fs.readFileSync(autostartFile(home), 'utf8');
  assert.match(text, /Exec="\/home\/room\/Hearth AppImage"/);
  assert.match(text, /Name=Hearth/);
  const off = syncLoginItem({ openAtLogin: false, packaged: true, platform: 'linux', home });
  assert.equal(off.enabled, false);
  assert.equal(fs.existsSync(autostartFile(home)), false);
  fs.rmSync(home, { recursive: true, force: true });
});

test('mac and windows use the login-item setting', () => {
  const calls = [];
  const result = syncLoginItem({
    openAtLogin: true,
    packaged: true,
    platform: 'darwin',
    setLoginItemSettings: (settings) => calls.push(settings),
  });
  assert.equal(result.kind, 'login-item');
  assert.deepEqual(calls, [{ openAtLogin: true }]);
});
