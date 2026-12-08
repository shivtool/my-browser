const { contextBridge, ipcRenderer } = require('electron');

// subscribe to a main->renderer channel; returns an unsubscribe function
function listen(channel, cb) {
  const handler = (_e, val) => cb(val);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('electronAPI', {
  // Window controls
  minimize: () => ipcRenderer.send('minimize-window'),
  maximize: () => ipcRenderer.send('maximize-window'),
  close: () => ipcRenderer.send('close-window'),
  fullscreen: () => ipcRenderer.send('fullscreen-window'),
  isMaximized: () => ipcRenderer.invoke('is-maximized'),

  // Events from main
  onWindowMaximized: (cb) => listen('window-maximized', cb),
  onOpenTab: (cb) => listen('open-tab', cb),       // links/popups from pages -> new tab
  onShortcut: (cb) => listen('shortcut', cb),      // shortcuts pressed while a page has focus
  onUpdateStatus: (cb) => listen('update-status', cb),

  // Data
  getBookmarks: () => ipcRenderer.invoke('get-bookmarks'),
  saveBookmarks: (data) => ipcRenderer.invoke('save-bookmarks', data),
  getHistory: () => ipcRenderer.invoke('get-history'),
  saveHistory: (data) => ipcRenderer.invoke('save-history', data),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (data) => ipcRenderer.invoke('save-settings', data),
  getAppVersion: () => ipcRenderer.invoke('get-app-version'),
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  getSavedPasswords: () => ipcRenderer.invoke('get-saved-passwords'),
  deleteSavedPassword: (origin, username) => ipcRenderer.invoke('delete-saved-password', origin, username),
  saveWebviewPassword: (credential) => ipcRenderer.invoke('save-webview-password', credential),

  // Open external (main validates the protocol)
  openExternal: (url) => ipcRenderer.send('open-external', url)
});
