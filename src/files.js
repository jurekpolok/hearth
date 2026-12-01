import path from 'node:path';

const NAME = /^(media|thumb|deck|page|source)\.[a-z0-9]{1,8}$/i;

export function resolveInside(root, id, name) {
  if (!/^[\w-]+$/.test(id) || !NAME.test(name)) return null;
  const base = path.resolve(root);
  const full = path.resolve(base, id, name);
  if (full !== path.join(base, id, name)) return null;
  if (!full.startsWith(base + path.sep)) return null;
  return full;
}

export function mediaType(filePath) {
  const types = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mkv': 'video/x-matroska',
    '.mov': 'video/quicktime',
    '.m4a': 'audio/mp4',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.wav': 'audio/wav',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.avif': 'image/avif',
    '.pdf': 'application/pdf',
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.ppt': 'application/vnd.ms-powerpoint',
  };
  return types[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

export function sniffImage(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8) return ['thumb.jpg', 'image/jpeg'];
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50) return ['thumb.png', 'image/png'];
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return ['thumb.webp', 'image/webp'];
  }
  if (buffer.length >= 6 && buffer.subarray(0, 3).toString() === 'GIF') return ['thumb.gif', 'image/gif'];
  if (buffer.length >= 16 && buffer.toString('ascii', 4, 8) === 'ftyp') {
    const end = Math.min(buffer.readUInt32BE(0), buffer.length, 256);
    const brand = buffer.toString('ascii', 8, 12);
    if (brand === 'avif' || brand === 'avis') return ['thumb.avif', 'image/avif'];
    for (let offset = 16; offset + 4 <= end; offset += 4) {
      const compatible = buffer.toString('ascii', offset, offset + 4);
      if (compatible === 'avif' || compatible === 'avis') return ['thumb.avif', 'image/avif'];
    }
  }
  return null;
}
