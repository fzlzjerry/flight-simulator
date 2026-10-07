/**
 * Desktop app (Electron): the game in its own window, no browser around it.
 *
 * Electron is Chromium, so rendering runs through the same WebGL → ANGLE → Metal path as Chrome and costs the same per
 * frame. What the desktop app adds: every key reaches the game (the menu below claims no ⌘ chord the game uses — ⌘W
 * is the radar cue, ⌘C automatic flares, ⌘X periodic flares), no browser UI, no background throttling, a confirm before
 * a flight is closed, and a double-clickable app (npm run desktop:pack).
 *
 *   npm run desktop        build, then run the built game
 *   npm run desktop:dev    the Vite dev server's page (start `npm run dev` first): edits reload live
 *   options: --uncapped    no frame-rate cap (benchmarking: frames beyond the display's refresh are never shown)
 */
const { app, BrowserWindow, Menu, dialog, net, protocol, ipcMain, screen: displays } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dev = process.argv.includes('--dev');
const uncapped = process.argv.includes('--uncapped') || process.env.FLIGHTSIM_UNCAPPED === '1';
const DIST = path.join(__dirname, '..', 'dist');
let relay = null;
let hosting = null;
let quitting = false;

function trustedRenderer(event) {
  const url = event.senderFrame?.url ?? '';
  return event.senderFrame === event.sender.mainFrame && (dev ? url.startsWith('http://localhost:5173/') : url.startsWith('app://game/'));
}
async function stopHosting() {
  if (hosting) await hosting;
  const server = relay; relay = null;
  if (server) await server.close();
}
ipcMain.handle('flight:host', async (event) => {
  if (!trustedRenderer(event)) throw new Error('Game window required');
  const { startRelay, lanAddresses } = require('./relay.cjs');
  if (!relay && !hosting) {
    hosting = startRelay(8787).catch((error) => { if (error.code === 'EADDRINUSE') return startRelay(0); throw error; })
      .then((server) => { relay = server; }).finally(() => { hosting = null; });
  }
  if (hosting) await hosting;
  return { port: relay.port, addresses: lanAddresses() };
});
ipcMain.handle('flight:stop-hosting', async (event) => {
  if (!trustedRenderer(event)) throw new Error('Game window required');
  await stopHosting();
});

app.setName('Jet Flight Simulator');
// a game window: never throttled when covered or in the background, GPU rasterisation of the HUD canvas
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
if (uncapped) {
  app.commandLine.appendSwitch('disable-frame-rate-limit');
  app.commandLine.appendSwitch('disable-gpu-vsync');
}

// the built game is served from app://game/ — a standard, secure origin (module workers, fetch, localStorage), which
// file:// is not
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

function serveDist() {
  protocol.handle('app', (request) => {
    const { pathname } = new URL(request.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(pathname === '/' ? '/index.html' : pathname)));
    // inside dist/ only (a bare prefix test also let through a sibling folder named dist-something)
    if (!file.startsWith(DIST + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

/** An app menu that leaves the game its keys: no ⌘W close, ⌘C copy, ⌘X cut, ⌘R reload or zoom shortcuts. */
function buildMenu() {
  const template = [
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
    {
      label: 'View',
      submenu: [
        { role: 'togglefullscreen', accelerator: 'Ctrl+Cmd+F' },
        { label: 'Reload', accelerator: 'Alt+Cmd+R', click: (_item, win) => win?.webContents.reload() },
        { label: 'Developer Tools', accelerator: 'Alt+Cmd+I', click: (_item, win) => win?.webContents.toggleDevTools() },
      ],
    },
    // no ⌘M / ⌘W accelerators: those keys belong to the game (M is the menu, ⌘W the radar cue)
    { label: 'Window', submenu: [{ label: 'Minimize', click: (_item, win) => win?.minimize() }, { role: 'zoom' }, { type: 'separator' }, { label: 'Close Window', click: (_item, win) => win?.close() }] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const area = displays.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: Math.round(area.width * 0.9),
    height: Math.round(area.height * 0.9),
    backgroundColor: '#000000',
    title: 'Jet Flight Simulator',
    show: false,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.cjs') },
  });
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });
  // the page guards a flight with beforeunload (Electron would otherwise refuse to close silently): ask
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Leave', 'Stay'],
      defaultId: 1,
      cancelId: 1,
      message: 'Leave the flight?',
      detail: 'The flight in progress will end.',
    });
    if (choice === 0) event.preventDefault();
  });
  // pinch / ⌘+ zoom would rescale the HUD
  win.webContents.setVisualZoomLevelLimits(1, 1);
  // the window shows the game and nothing else: a file dropped on it, or a link, would navigate it away (and a flight
  // with it); new windows are refused
  const home = dev ? 'http://localhost:5173/' : 'app://game/';
  win.webContents.on('will-navigate', (event, url) => { if (!url.startsWith(home)) event.preventDefault(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void win.loadURL(home);
  return win;
}

app.whenReady().then(() => {
  if (!dev) serveDist();
  buildMenu();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  if (quitting || !relay && !hosting) return;
  event.preventDefault(); quitting = true;
  void stopHosting().finally(() => app.quit());
});
