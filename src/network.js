import os from 'node:os';
import { lookup } from 'node:dns/promises';

export function rankAddress(ip) {
  if (ip.startsWith('169.254.')) return 9;
  if (ip.startsWith('192.168.')) return 0;
  if (ip.startsWith('10.')) return 1;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return 2;
  return 4;
}

export function pickAddresses(interfaces) {
  const found = [];
  for (const entries of Object.values(interfaces || {})) {
    for (const entry of entries || []) {
      const family = entry.family;
      const v4 = family === 'IPv4' || family === 4;
      if (!v4 || entry.internal) continue;
      if (!entry.address || rankAddress(entry.address) >= 9) continue;
      found.push(entry.address);
    }
  }
  return [...new Set(found)].sort((a, b) => rankAddress(a) - rankAddress(b) || a.localeCompare(b));
}

export function lanAddresses() {
  return pickAddresses(os.networkInterfaces());
}

export function joinUrl(port, code, address) {
  const host = address || '127.0.0.1';
  return `http://${host}:${port}/?code=${code}`;
}

export function prettyHost() {
  return os.hostname().replace(/\.local$/i, '') || 'this screen';
}

export async function friendlyHost(addresses, name = os.hostname(), resolve = lookup) {
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.local$/i.test(name) || !addresses.length) return null;
  try {
    const records = await resolve(name, { family: 4, all: true });
    return records.some(({ address }) => addresses.includes(address)) ? name.toLowerCase() : null;
  } catch {
    return null;
  }
}
