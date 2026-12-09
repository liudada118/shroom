/**
 * serialServer.js — 后端服务入口
 * 
 * 重构后的模块化架构：
 *   server/state.js           — 全局状态管理
 *   server/websocket/index.js — WebSocket 服务
 *   server/serial/SerialManager.js — 串口管理
 *   server/services/DataService.js — 数据处理服务
 *   server/api/routes.js      — API 路由
 */
const express = require('express')
const os = require('os')
const fs = require('fs')
const path = require('path')
const cors = require('cors')
const http = require('http')
const { listenWithRetry, DEFAULT_PORTS } = require('../util/portFinder')
const { initDb } = require('../util/db')
const { setCachePath } = require('../util/serialCache')
const { readEncryptedSystemConfig } = require('../util/systemConfig')

// ─── 模块导入 ────────────────────────────────────────────
const { state } = require('./state')
const { createWsServer, getHttpServer } = require('./websocket')
// SerialManager: no auto-reconnect, rescan is manual via /rescanPort
const routes = require('./api/routes')
const { loadPersistedDataDirection, migratePackagedUserPreferences } = require('./services/DataService')

// ─── Port配置 ────────────────────────────────────────────
let API_PORT = parseInt(process.env.API_PORT, 10) || DEFAULT_PORTS.api
let WS_PORT = parseInt(process.env.WS_PORT, 10) || DEFAULT_PORTS.ws

// ─── 环境变量 ────────────────────────────────────────────
let { isPackaged, appPath } = process.env
isPackaged = isPackaged === 'true'
const resourcesRoot = isPackaged
  ? (process.env.RESOURCES_PATH || (appPath ? path.resolve(appPath, '..') : path.resolve('resources')))
  : path.join(__dirname, '..')
const userDataRoot = process.env.USER_DATA_PATH || path.join(os.homedir(), '.shroom-seat')
const serialCachePath = process.env.SERIAL_CACHE_PATH || path.join(isPackaged ? userDataRoot : resourcesRoot, 'serial_cache.json')

setCachePath(serialCachePath)
console.log('[Server] Serial cache path:', serialCachePath)

function seedWritableDirectory(sourceDir, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true })
  if (!fs.existsSync(sourceDir)) return

  for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || entry.name === 'corrupt-backups') continue
    if (entry.name.endsWith('-wal') || entry.name.endsWith('-shm')) continue
    const sourcePath = path.join(sourceDir, entry.name)
    const targetPath = path.join(targetDir, entry.name)
    if (entry.isDirectory()) {
      seedWritableDirectory(sourcePath, targetPath)
    } else if (entry.isFile() && !fs.existsSync(targetPath)) {
      fs.copyFileSync(sourcePath, targetPath)
    }
  }
}

// ─── 路径配置 ────────────────────────────────────────────
let dbPath = path.join(__dirname, '..', 'db')
let csvPath = path.join(__dirname, '..', 'data')
let configPath = path.join(__dirname, '..', 'config.txt')

if (isPackaged) {
  // Signed resources are read-only seeds; runtime files belong in userData.
  dbPath = path.join(userDataRoot, 'db')
  csvPath = path.join(userDataRoot, 'data')
  seedWritableDirectory(path.join(resourcesRoot, 'db'), dbPath)
  seedWritableDirectory(path.join(resourcesRoot, 'data'), csvPath)
  const writableConfigPath = path.join(userDataRoot, 'config.txt')
  if (!fs.existsSync(writableConfigPath)) {
    fs.copyFileSync(configPath, writableConfigPath)
  }
  configPath = writableConfigPath
}

// ─── 配置文件读取 ─────────────────────────────────────────
const result = readEncryptedSystemConfig(configPath)
console.log('[Server] Config loaded:', Object.keys(result))

// ─── 初始化全局状态 ──────────────────────────────────────
state.file = result.value
state._dbPath = dbPath
state._dataPath = csvPath
state._isPackaged = isPackaged
state._configPath = configPath
state._defaultDownloadPath = process.env.DEFAULT_DOWNLOAD_PATH || null


// ─── Express 应用配置 ─────────────────────────────────────
const app = express()
app.use(cors())
app.use(express.json({ limit: '50mb' }))
app.use(express.urlencoded({ limit: '50mb', extended: true }))
app.use(routes)

// ─── 创建 WebSocket 服务 ─────────────────────────────────
createWsServer()

// ═══════════════════════════════════════════════════════════
//  启动服务（带Port冲突自动重试）
// ═══════════════════════════════════════════════════════════

async function startServer() {
  try {
    if (isPackaged && process.env.USER_PREFERENCE_MIGRATION === '1.1.8') {
      if (!await migratePackagedUserPreferences(userDataRoot)) {
        throw new Error('采集期间无法初始化用户操作偏好，请停止采集后重试')
      }
    }
    loadPersistedDataDirection()
    const calibration = require('../util/calibrationRuntime').getCalibrationRuntime()
    console.log(`[Server] Calibration ${calibration.version}: ${calibration.filePath} (SHA256 ${calibration.checksum})`)
    // 1. 启动 WebSocket HTTP 服务器
    const { db } = await initDb(state.file, dbPath)
    state.currentDb = db
    console.log('[Server] Database initialized:', dbPath)

    const wsHttpServer = getHttpServer()
    const actualWsPort = await listenWithRetry(wsHttpServer, WS_PORT, '0.0.0.0')
    if (actualWsPort !== WS_PORT) {
      console.log(`[Server] WebSocket port changed from ${WS_PORT} switched to ${actualWsPort}`)
      WS_PORT = actualWsPort
    }
    console.log(`[Server] WebSocket service started, port: ${WS_PORT}`)

    // 2. 启动 Express API 服务器
    const apiServer = http.createServer(app)
    const actualApiPort = await listenWithRetry(apiServer, API_PORT, '0.0.0.0')
    if (actualApiPort !== API_PORT) {
      console.log(`[Server] API port changed from ${API_PORT} switched to ${actualApiPort}`)
      API_PORT = actualApiPort
    }
    console.log(`[Server] API service started, port: ${API_PORT}`)

    // 3. 通知主进程actually using的Port
    process.send?.({ type: 'ready', apiPort: API_PORT, wsPort: WS_PORT })
    console.log(`[Server] All services started — API: ${API_PORT}, WS: ${WS_PORT}`)
  } catch (err) {
    console.error('[Server] Service startup failed:', err)
    process.send?.({ type: 'error', code: 'START_FAILED', message: err.message })
    process.exit(1)
  }
}

startServer()

// ─── 串口管理（无自动重连，用户手动触发 /rescanPort）─────────
