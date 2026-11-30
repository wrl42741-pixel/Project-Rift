const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('discordAuth', {
  login: () => ipcRenderer.invoke('discord-login-start'),
  getUser: () => ipcRenderer.invoke('discord-user-get'),
  logout: () => ipcRenderer.invoke('discord-logout'),
  onSuccess: (callback) => {
    ipcRenderer.on('discord-login-success', (_event, user) => callback(user));
  },
  onError: (callback) => {
    ipcRenderer.on('discord-login-error', (_event, message) => callback(message));
  }
});

contextBridge.exposeInMainWorld('gameLauncher', {
  selectBuild: () => ipcRenderer.invoke('select-build-folder'),
  launchGame: (buildPath, username) => ipcRenderer.invoke('launch-fortnite', buildPath, username),
  openFolder: (buildPath) => ipcRenderer.invoke('open-build-folder', buildPath),
  hostServer: (buildPath) => ipcRenderer.invoke('host-server', buildPath)
});
