import assert from 'node:assert/strict';
import test from 'node:test';
import { friendlyHost, joinUrl, pickAddresses, prettyHost, rankAddress } from '../src/network.js';

test('rankAddress prefers a home LAN over docker bridges', () => {
  assert.equal(rankAddress('192.168.1.9'), 0);
  assert.equal(rankAddress('10.1.2.3'), 1);
  assert.equal(rankAddress('172.16.0.4'), 2);
  assert.equal(rankAddress('172.31.255.4'), 2);
  assert.equal(rankAddress('172.15.0.4'), 4);
  assert.equal(rankAddress('172.32.0.4'), 4);
  assert.equal(rankAddress('169.254.1.1'), 9);
});

test('pickAddresses drops link-local and internal addresses', () => {
  const found = pickAddresses({
    en0: [
      { family: 'IPv4', internal: false, address: '10.0.0.4' },
      { family: 'IPv4', internal: false, address: '192.168.1.20' },
      { family: 'IPv6', internal: false, address: 'fe80::1' },
      { family: 'IPv4', internal: true, address: '127.0.0.1' },
    ],
    bridge: [
      { family: 4, internal: false, address: '172.17.0.2' },
      { family: 'IPv4', internal: false, address: '169.254.1.1' },
    ],
  });
  assert.deepEqual(found, ['192.168.1.20', '10.0.0.4', '172.17.0.2']);
});

test('joinUrl carries the room code', () => {
  assert.equal(joinUrl(4737, '0042', '192.168.1.20'), 'http://192.168.1.20:4737/?code=0042');
  assert.equal(joinUrl(4737, '0042', null), 'http://127.0.0.1:4737/?code=0042');
  assert.equal(prettyHost().endsWith('.local'), false);
  assert.equal(prettyHost().length > 0, true);
});

test('friendly addresses are shown only when the name resolves to this computer', async () => {
  const addresses = ['192.168.1.20'];
  assert.equal(await friendlyHost(addresses, 'Living-Room.local', async () => [{ address: addresses[0] }]), 'living-room.local');
  assert.equal(await friendlyHost(addresses, 'Living-Room.local', async () => [{ address: '192.168.1.99' }]), null);
  assert.equal(await friendlyHost(addresses, 'Living-Room', async () => [{ address: addresses[0] }]), null);
});
