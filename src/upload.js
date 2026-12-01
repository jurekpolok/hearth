import fs from 'node:fs';
import path from 'node:path';

export function readUpload(req, tmpDir) {
  const type = req.headers['content-type'] || '';
  const match = type.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!match) return Promise.reject(Object.assign(new Error('Choose a file.'), { status: 400 }));
  const boundary = `--${match[1] || match[2]}`;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 200 * 1024 * 1024) {
        reject(Object.assign(new Error('That file is too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      try {
        resolve(parseMultipart(Buffer.concat(chunks), boundary, tmpDir));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function parseMultipart(buffer, boundary, tmpDir) {
  const marker = Buffer.from(boundary);
  const fields = {};
  let file = null;
  let cursor = buffer.indexOf(marker);
  if (cursor < 0) return { fields, file };
  cursor += marker.length;
  while (cursor < buffer.length) {
    if (buffer.subarray(cursor, cursor + 2).toString() === '--') break;
    if (buffer.subarray(cursor, cursor + 2).toString() === '\r\n') cursor += 2;
    const headerEnd = buffer.indexOf('\r\n\r\n', cursor);
    if (headerEnd < 0) break;
    const headers = buffer.subarray(cursor, headerEnd).toString('utf8');
    const bodyStart = headerEnd + 4;
    const next = buffer.indexOf(marker, bodyStart);
    if (next < 0) break;
    let bodyEnd = next - 2;
    if (buffer.subarray(bodyEnd, bodyEnd + 2).toString() !== '\r\n') bodyEnd = next;
    const disposition = /content-disposition:[^\r\n]*/i.exec(headers)?.[0] || '';
    const name = /name="([^"]*)"/.exec(disposition)?.[1];
    const filename = /filename="([^"]*)"/.exec(disposition)?.[1];
    const body = buffer.subarray(bodyStart, bodyEnd);
    if (filename != null && name) {
      fs.mkdirSync(tmpDir, { recursive: true });
      const dest = path.join(tmpDir, `up-${Date.now()}-${Math.random().toString(16).slice(2)}`);
      fs.writeFileSync(dest, body);
      file = { dest, filename, mime: /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1] || '' };
    } else if (name) {
      fields[name] = body.toString('utf8');
    }
    cursor = next + marker.length;
  }
  return { fields, file };
}
