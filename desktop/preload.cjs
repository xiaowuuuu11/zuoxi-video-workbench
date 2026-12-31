const { contextBridge, ipcRenderer } = require('electron');
// 启动页桥接：主进程轮询后端状态，经此推给 splash.html 渲染
contextBridge.exposeInMainWorld('zuoxiSplash', {
  onStep: (cb) => ipcRenderer.on('splash', (_e, data) => cb(data))
});
