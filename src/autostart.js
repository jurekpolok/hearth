import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function autostartFile(home = os.homedir()) {
  return path.join(home, '.config', 'autostart', 'hearth.desktop');
}

function quoteExec(execPath) {
  if (!/[\s"]/.test(execPath)) return execPath;
  return `"${execPath.replace(/"/g, '\\"')}"`;
}

export function syncLoginItem({
  openAtLogin = false,
  packaged = false,
  execPath = process.execPath,
  platform = process.platform,
  home = os.homedir(),
  setLoginItemSettings,
} = {}) {
  if (!packaged) return { applied: false };
  if (platform === 'linux') {
    const file = autostartFile(home);
    if (!openAtLogin) {
      fs.rmSync(file, { force: true });
      return { applied: true, kind: 'desktop', file, enabled: false };
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `[Desktop Entry]
Type=Application
Version=1.0
Name=Hearth
Comment=A quiet screen for the room
Exec=${quoteExec(execPath)}
Terminal=false
Categories=AudioVideo;
X-GNOME-Autostart-enabled=true
`);
    return { applied: true, kind: 'desktop', file, enabled: true };
  }
  const settings = { openAtLogin: Boolean(openAtLogin) };
  setLoginItemSettings?.(settings);
  return { applied: true, kind: 'login-item', settings };
}
