const { app, BrowserWindow, ipcMain, shell, Menu, clipboard, dialog, safeStorage } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');

// Chromium-level autoplay policy
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Read ad-skipper script once at startup
const adSkipperCode = (() => {
  try {
    return fs.readFileSync(path.join(__dirname, 'ad-skipper.js'), 'utf8');
  } catch (e) {
    return '';
  }
})();

let mainWindow = null;

// ── Storage ──────────────────────────────────────────────────
const dataFile = (name) => path.join(app.getPath('userData'), name);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

function readJSON(file, fallback, valid) {
  try {
    if (fs.existsSync(file)) {
      const v = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!valid || valid(v)) return v;
    }
  } catch (e) {}
  return fallback;
}

// Atomic write: a crash mid-write can no longer corrupt the file
function writeJSON(file, data) {
  try {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
    fs.renameSync(tmp, file);
    return true;
  } catch (e) { return false; }
}

function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

// ── Window ───────────────────────────────────────────────────
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 820,
    minWidth: 800,
    minHeight: 600,
    frame: false,
    backgroundColor: '#0f0f0f',
    show: false,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: true,
      preload: path.join(__dirname, 'preload.js'),
      spellcheck: true,
      backgroundThrottling: true,
    }
  });

  mainWindow.loadFile('index.html');
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.on('maximize',   () => sendToRenderer('window-maximized', true));
  mainWindow.on('unmaximize', () => sendToRenderer('window-maximized', false));

  // The shell UI must never navigate away or open windows (e.g. a dropped file/link)
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // Harden <webview>: no preload / node access for web pages
  mainWindow.webContents.on('will-attach-webview', (e, webPreferences, params) => {
    webPreferences.preload = path.join(__dirname, 'webview-preload.js');
    delete webPreferences.preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = false;
    webPreferences.backgroundThrottling = true;
    if (params.src && !/^(https?:|file:|about:)/i.test(params.src)) e.preventDefault();
  });
}

// ── IPC (registered ONCE; previously inside createWindow -> crashed on macOS re-activate) ──
function registerIpc() {
  const win = () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow : null);
  const trusted = (e) => !!win() && e.sender === win().webContents;

  ipcMain.on('minimize-window', (e) => { if (trusted(e)) win().minimize(); });
  ipcMain.on('maximize-window', (e) => {
    if (!trusted(e)) return;
    win().isMaximized() ? win().unmaximize() : win().maximize();
  });
  ipcMain.on('close-window', (e) => { if (trusted(e)) win().close(); });
  ipcMain.on('fullscreen-window', (e) => { if (trusted(e)) win().setFullScreen(!win().isFullScreen()); });
  ipcMain.handle('is-maximized', (e) => trusted(e) && win().isMaximized());

  ipcMain.handle('get-bookmarks', (e) => trusted(e) ? readJSON(dataFile('bookmarks.json'), [], Array.isArray) : []);
  ipcMain.handle('save-bookmarks', (e, d) => trusted(e) && Array.isArray(d) && writeJSON(dataFile('bookmarks.json'), d));

  ipcMain.handle('get-history', (e) => trusted(e) ? readJSON(dataFile('history.json'), [], Array.isArray) : []);
  ipcMain.handle('save-history', (e, d) => trusted(e) && Array.isArray(d) && writeJSON(dataFile('history.json'), d.slice(0, 500)));

  ipcMain.handle('get-settings', (e) => {
    if (!trusted(e)) return { ...DEFAULT_SETTINGS };
    const s = readJSON(dataFile('settings.json'), {}, isObj);
    if (s.searchEngine && !s.engine) s.engine = s.searchEngine;   // migrate old key
    delete s.searchEngine;
    return { ...DEFAULT_SETTINGS, ...s };
  });
  ipcMain.handle('save-settings', (e, d) => trusted(e) && isObj(d) && writeJSON(dataFile('settings.json'), d));

  ipcMain.handle('get-app-version', (e) => trusted(e) ? {
    app: app.getVersion(),
    electron: process.versions.electron
  } : null);
  ipcMain.handle('check-for-updates', async (e) => {
    if (!trusted(e)) return { success: false, error: 'Request not allowed' };
    if (!app.isPackaged) return { success: false, error: 'Updates are available in the installed app' };
    try {
      await autoUpdater.checkForUpdates();
      return { success: true };
    } catch (err) {
      console.error('Update check failed:', err);
      return { success: false, error: 'Could not check for updates. Please try again later.' };
    }
  });
  ipcMain.handle('get-saved-passwords', (e) => {
    if (!trusted(e)) return { success: false, error: 'Request not allowed' };
    try {
      return { success: true, passwords: readSavedPasswords().map(({ origin, username }) => ({ origin, username })) };
    } catch (err) {
      console.error('Could not read saved passwords:', err);
      return { success: false, error: err.message };
    }
  });
  ipcMain.handle('delete-saved-password', (e, origin, username) => {
    if (!trusted(e) || !isHttpsOrigin(origin) || typeof username !== 'string') return { success: false, error: 'Invalid request' };
    try {
      const passwords = readSavedPasswords().filter((item) => item.origin !== origin || item.username !== username);
      writeSavedPasswords(passwords);
      return { success: true };
    } catch (err) {
      console.error('Could not delete saved password:', err);
      return { success: false, error: err.message };
    }
  });
  ipcMain.handle('save-webview-password', (e, credential) => {
    if (!trusted(e) || !isObj(credential) || !isHttpsOrigin(credential.origin) ||
        typeof credential.username !== 'string' || typeof credential.password !== 'string' ||
        credential.username.length > 512 || credential.password.length > 4096 ||
        !credential.password || credential.password.includes('\u0000')) {
      return { success: false, error: 'Invalid password entry' };
    }
    const settings = readJSON(dataFile('settings.json'), {}, isObj);
    if (settings.savePasswords === false) return { success: false, error: 'Password saving is turned off' };
    try {
      const passwords = readSavedPasswords();
      let username = credential.username;
      let index = passwords.findIndex((item) => item.origin === credential.origin && item.username === username);
      if (!username) {
        const matching = passwords.map((item, itemIndex) => ({ item, itemIndex }))
          .filter(({ item }) => item.origin === credential.origin);
        if (matching.length === 1) {
          username = matching[0].item.username;
          index = matching[0].itemIndex;
        }
      }
      const entry = { origin: credential.origin, username, password: credential.password };
      if (index >= 0) passwords[index] = entry;
      else passwords.push(entry);
      writeSavedPasswords(passwords.slice(-500));
      return { success: true };
    } catch (err) {
      console.error('Could not save password:', err);
      return { success: false, error: err.message };
    }
  });

  ipcMain.handle('get-webview-passwords', (e, origin) => {
    if (!isTrustedWebview(e, origin)) return [];
    const settings = readJSON(dataFile('settings.json'), {}, isObj);
    if (settings.savePasswords === false) return [];
    try {
      return readSavedPasswords().filter((item) => item.origin === origin);
    } catch (err) {
      console.error('Could not retrieve passwords for autofill:', err);
      return [];
    }
  });

  // Only safe protocols may be handed to the OS
  ipcMain.on('open-external', (e, url) => {
    if (!trusted(e)) return;
    try {
      const u = new URL(String(url));
      if (['http:', 'https:', 'mailto:'].includes(u.protocol)) shell.openExternal(u.href);
    } catch (err) {}
  });
}
const DEFAULT_SETTINGS = { theme: 'dark', engine: 'google', savePasswords: true };

function isHttpsOrigin(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && url.origin === value;
  } catch (e) {
    return false;
  }
}

function readSavedPasswords() {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure password storage is unavailable');
  const file = dataFile('passwords.dat');
  if (!fs.existsSync(file)) return [];
  const encrypted = fs.readFileSync(file, 'utf8');
  const data = JSON.parse(safeStorage.decryptString(Buffer.from(encrypted, 'base64')));
  if (!Array.isArray(data)) throw new Error('Saved password data is invalid');
  return data;
}

function writeSavedPasswords(passwords) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure password storage is unavailable');
  const encrypted = safeStorage.encryptString(JSON.stringify(passwords)).toString('base64');
  const file = dataFile('passwords.dat');
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, encrypted, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function isTrustedWebview(e, origin) {
  if (!e.sender || e.sender.getType() !== 'webview' || !isHttpsOrigin(origin)) return false;
  try {
    return new URL(e.sender.getURL()).origin === origin;
  } catch (err) {
    return false;
  }
}

function isYouTubeUrl(value) {
  try {
    const host = new URL(value).hostname;
    return host === 'youtube.com' || host.endsWith('.youtube.com');
  } catch (e) {
    return false;
  }
}

// ── Webview behaviour: new tabs, shortcuts, context menu ─────
const FWD_KEYS = new Set(['t','w','r','l','d','f','h','b','=','+','-','0','tab','1','2','3','4','5','6','7','8','9']);

app.on('web-contents-created', (_, contents) => {
  if (contents.getType() !== 'webview') return;

  const chromeVersion = process.versions.chrome;
  const userAgent = contents.getUserAgent()
    .replace(/\smy-browser\/[^\s]+/, '')
    .replace(/Chrome\/[\d.]+/, 'Chrome/' + chromeVersion)
    .replace(/\sElectron\/[^\s]+/, '');
  contents.setUserAgent(userAgent);

  // Keep the ad-skipping code off pages that do not need it.
  contents.on('dom-ready', () => {
    if (adSkipperCode && isYouTubeUrl(contents.getURL())) {
      contents.executeJavaScript(adSkipperCode).catch(() => {});
    }
  });

  // target=_blank / window.open -> new tab (real popups, e.g. OAuth, stay popups)
  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (disposition === 'new-window') {
      return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true } };
    }
    if (/^https?:/i.test(url)) sendToRenderer('open-tab', url);
    return { action: 'deny' };
  });

  // Browser shortcuts must work while focus is inside the page
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const k = String(input.key || '').toLowerCase();
    const ctrl = input.control || input.meta;
    const hit = (ctrl && !input.alt && FWD_KEYS.has(k)) ||
                ['f5', 'f11', 'f12'].includes(k) ||
                (input.alt && (k === 'arrowleft' || k === 'arrowright'));
    if (!hit) return;
    event.preventDefault();
    sendToRenderer('shortcut', { key: input.key, ctrlKey: !!input.control, metaKey: !!input.meta, shiftKey: !!input.shift, altKey: !!input.alt });
  });

  // Right-click menu inside pages
  contents.on('context-menu', (_e, p) => {
    const nh = contents.navigationHistory;
    const canBack = nh ? nh.canGoBack() : contents.canGoBack();
    const canFwd  = nh ? nh.canGoForward() : contents.canGoForward();
    const t = [];
    if (p.misspelledWord) {
      (p.dictionarySuggestions || []).slice(0, 5).forEach((s) =>
        t.push({ label: s, click: () => contents.replaceMisspelling(s) }));
      if (t.length) t.push({ type: 'separator' });
    }
    if (p.linkURL) {
      t.push({ label: 'Open Link in New Tab', click: () => sendToRenderer('open-tab', p.linkURL) },
             { label: 'Copy Link Address', click: () => clipboard.writeText(p.linkURL) },
             { type: 'separator' });
    }
    if (p.mediaType === 'image') {
      if (p.srcURL && /^https?:/i.test(p.srcURL)) t.push({ label: 'Open Image in New Tab', click: () => sendToRenderer('open-tab', p.srcURL) });
      t.push({ label: 'Copy Image', click: () => contents.copyImageAt(p.x, p.y) }, { type: 'separator' });
    }
    if (p.isEditable) {
      t.push({ role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy },
             { role: 'paste', enabled: p.editFlags.canPaste }, { role: 'selectAll' }, { type: 'separator' });
    } else if (p.selectionText) {
      t.push({ role: 'copy' }, { type: 'separator' });
    }
    t.push(
      { label: 'Back', enabled: canBack, click: () => (nh ? nh.goBack() : contents.goBack()) },
      { label: 'Forward', enabled: canFwd, click: () => (nh ? nh.goForward() : contents.goForward()) },
      { label: 'Reload', click: () => contents.reload() },
      { type: 'separator' },
      { label: 'Inspect Element', click: () => contents.inspectElement(p.x, p.y) }
    );
    Menu.buildFromTemplate(t).popup(mainWindow ? { window: mainWindow } : {});
  });
});

// ── App lifecycle ────────────────────────────────────────────
function setupMenu() {
  // Default menu has Ctrl+R / Ctrl+W accelerators that reload/close the *shell* when a page has focus
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else {
    Menu.setApplicationMenu(null);
  }
}

function setupAutoUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', (err) => {
    console.error('Auto-update failed:', err);
    sendToRenderer('update-status', { status: 'error' });
  });
  autoUpdater.on('update-available', (info) => sendToRenderer('update-status', {
    status: 'available',
    version: info.version
  }));
  autoUpdater.on('update-not-available', () => sendToRenderer('update-status', { status: 'current' }));
  autoUpdater.on('update-downloaded', async (info) => {
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: 'Shiv Browser update ready',
      message: 'Version ' + info.version + ' is ready to install.',
      detail: 'Restart Shiv Browser now to finish updating.',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1
    });
    if (result.response === 0) autoUpdater.quitAndInstall();
  });
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch((err) => console.error('Auto-update check failed:', err));
  }, 5000);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();   // second copy would race on the JSON data files
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    setupMenu();
    registerIpc();
    createWindow();
    setupAutoUpdates();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
