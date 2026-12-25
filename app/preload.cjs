// What the game page may ask of the desktop app. Absent when the game runs in a normal browser.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('recoilApp', {
  settings: () => ipcRenderer.sendSync('settings:get'),
  set: (changes) => ipcRenderer.send('settings:set', changes),
  onChange: (callback) => { ipcRenderer.on('settings', (e, settings) => callback(settings)); },
  window: (action) => ipcRenderer.send('window', action),
  join: (address) => ipcRenderer.invoke('join', address),
});
