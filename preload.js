// preload.js
const { contextBridge, ipcRenderer } = require('electron')

/**
 * 通过 contextBridge 安全地向渲染进程暴露 API
 * 渲染进程可通过 window.electronAPI 访问
 */
contextBridge.exposeInMainWorld('electronAPI', {
  // 平台信息
  platform: process.platform,

  // 文件路径获取
  getPath: (file) => file.path,

  // 选择文件夹对话框
  selectFolder: () => ipcRenderer.invoke('select-folder'),

  // 选择标定文件对话框
  selectCalibrationFile: () => ipcRenderer.invoke('select-calibration-file'),

  // 打开文件
  openPath: (filePath) => ipcRenderer.invoke('open-path', filePath),

  // 在文件管理器中显示文件
  showItemInFolder: (filePath) => ipcRenderer.invoke('show-item-in-folder', filePath),

  exportCurrentPagePdf: (options) => ipcRenderer.invoke('export-current-page-pdf', options),

  exportContrastData: (options) => ipcRenderer.invoke('export-contrast-data', options),
})
