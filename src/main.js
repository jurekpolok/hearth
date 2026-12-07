import { app, BrowserWindow, dialog, globalShortcut, Menu, powerSaveBlocker } from 'electron';
import { execFile } from 'node:child_process';
import { startServer } from './server.js';
import { syncLoginItem } from './autostart.js';

app.setName('Hearth');
app.setAppUserModelId('app.hearth.screen');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

const packaged = app.isPackaged;
const windowed = !packaged || process.argv.includes('--windowed');
const gotLock = app.requestSingleInstanceLock();

let win = null;
let server = null;
let blocker = null;
let crashes = 0;

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });

  app.whenReady().then(open).catch((error) => {
    console.error(error);
    dialog.showErrorBox('Hearth', error.message || 'Hearth could not start.');
    app.quit();
  });
}

function login(openAtLogin) {
  syncLoginItem({
    openAtLogin,
    packaged,
    execPath: process.execPath,
    setLoginItemSettings: (settings) => app.setLoginItemSettings(settings),
  });
}

function setDisplayPower(blackout) {
  const previous = blocker;
  blocker = powerSaveBlocker.start(blackout ? 'prevent-app-suspension' : 'prevent-display-sleep');
  if (previous != null) powerSaveBlocker.stop(previous);
  if (!blackout && previous != null && process.platform === 'darwin') {
    execFile('/usr/bin/caffeinate', ['-u', '-t', '5'], (error) => {
      if (error) console.error('Hearth could not wake the display.', error.message);
    });
  }
}

async function open() {
  const menu = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
  ];
  if (windowed) {
    menu.push({
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { role: 'togglefullscreen' },
      ],
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
  setDisplayPower(false);

  const host = {
    packaged,
    setOpenAtLogin: login,
    setBlackout: setDisplayPower,
    ...(process.platform === 'darwin' ? {
      makePhotoThumbnail(file, target) {
        return new Promise((resolve, reject) => {
          execFile('/usr/bin/sips', ['-s', 'format', 'jpeg', '-Z', '320', file, '--out', target],
            { timeout: 8000 }, (error) => error ? reject(error) : resolve());
        });
      },
    } : {}),
    quit() { app.quit(); },
    setFullScreen(on) {
      if (!win || win.isDestroyed()) return;
      win.setFullScreen(Boolean(on));
      if (!windowed) win.setKiosk(Boolean(on));
    },
    isFullScreen() {
      return Boolean(win && !win.isDestroyed() && (win.isFullScreen() || win.isKiosk()));
    },
  };

  server = await startServer({ dataDir: app.getPath('userData'), host });
  login(server.library.openAtLogin);
  globalShortcut.register('CommandOrControl+Shift+Q', () => app.quit());

  win = new BrowserWindow({
    width: 1280,
    height: 720,
    minWidth: 960,
    minHeight: 540,
    backgroundColor: '#000000',
    title: 'Hearth',
    show: false,
    fullscreen: !windowed,
    kiosk: !windowed,
    frame: windowed,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('render-process-gone', () => {
    crashes += 1;
    if (crashes > 3 || !win || win.isDestroyed()) return;
    win.loadURL(tvUrl()).catch(() => {});
  });
  win.webContents.on('will-navigate', (event, url) => guard(event, url));
  win.webContents.on('will-redirect', (event, url) => guard(event, url));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await win.loadURL(tvUrl());
  const state = server.publicState();
  console.log(`Hearth    ${tvUrl()}`);
  console.log(`Join      ${state.joinUrl}`);
}

function tvUrl() {
  return `http://127.0.0.1:${server.port}/tv`;
}

function guard(event, url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    event.preventDefault();
    return;
  }
  const localHost = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  if (!localHost || parsed.port !== String(server.port)) event.preventDefault();
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (blocker != null && powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
});

let closing = false;
app.on('before-quit', (event) => {
  if (closing || !server) return;
  event.preventDefault();
  closing = true;
  server.close().catch(() => {}).finally(() => app.quit());
});

app.on('window-all-closed', () => {
  app.quit();
});
