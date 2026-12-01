import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { findBinary } from './ytdlp.js';

export function findSoffice() {
  if (process.env.HEARTH_SOFFICE && fs.existsSync(process.env.HEARTH_SOFFICE)) return process.env.HEARTH_SOFFICE;
  const extras = [
    '/Applications/LibreOffice.app/Contents/MacOS',
    '/usr/lib/libreoffice/program',
    '/usr/bin',
    'C:\\Program Files\\LibreOffice\\program',
    'C:\\Program Files (x86)\\LibreOffice\\program',
  ];
  const names = process.platform === 'win32' ? ['soffice.exe'] : ['soffice', 'libreoffice'];
  return findBinary(names, extras);
}

export function convertToPdf(soffice, input, outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const profile = path.join(outDir, '.lo-profile');
  const profileUrl = `file://${profile}`;
  return new Promise((resolve) => {
    const child = spawn(soffice, [
      `-env:UserInstallation=${profileUrl}`,
      '--headless',
      '--norestore',
      '--convert-to',
      'pdf',
      '--outdir',
      outDir,
      input,
    ], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    child.on('error', (error) => resolve({ ok: false, error: error.message }));
    child.on('close', (code) => {
      const pdf = fs.readdirSync(outDir).find((name) => name.toLowerCase().endsWith('.pdf') && !name.startsWith('.'));
      if (code === 0 && pdf) resolve({ ok: true, pdf: path.join(outDir, pdf) });
      else resolve({ ok: false, error: stderr || 'The deck could not be converted.' });
    });
  });
}
