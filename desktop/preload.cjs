const { contextBridge, ipcRenderer } = require('electron');
// 启动页桥接：主进程轮询后端状态，经此推给 splash.html 渲染
contextBridge.exposeInMainWorld('zuoxiSplash', {
  onStep: (cb) => ipcRenderer.on('splash', (_e, data) => cb(data))
});
// 桌面版桥接：页面里的「检查更新」交给主进程（GitHub Releases → 下载安装包），
// 页面自身不再走 run.bat 式的 web 更新流程
contextBridge.exposeInMainWorld('zuoxiDesktop', {
  checkUpdate: () => ipcRenderer.invoke('desktop-check-update'),
  getVersion: () => ipcRenderer.invoke('desktop-get-version')
});
