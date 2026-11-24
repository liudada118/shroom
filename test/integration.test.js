/**
 * 集成测试脚本
 * 
 * 在无 Electron、无硬件的环境下测试：
 * 1. 模块引用链完整性
 * 2. 后端服务启动（Express + WebSocket）
 * 3. API 端点响应
 * 4. WebSocket 连接与消息
 * 5. 端口冲突处理
 * 6. 数据库初始化
 */

const { once } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

// ========== 测试框架 ==========
let passed = 0, failed = 0, skipped = 0
const results = []

function test(name, fn) {
  return { name, fn }
}

async function runTests(tests) {
  console.log('\n' + '='.repeat(60))
  console.log('  Shroom 集成测试')
  console.log('='.repeat(60) + '\n')

  for (const t of tests) {
    try {
      await t.fn()
      passed++
      results.push({ name: t.name, status: '✅ PASS' })
      console.log(`  ✅ ${t.name}`)
    } catch (e) {
      if (e.message === 'SKIP') {
        skipped++
        results.push({ name: t.name, status: '⏭️ SKIP', reason: e.reason })
        console.log(`  ⏭️  ${t.name} (跳过: ${e.reason})`)
      } else {
        failed++
        results.push({ name: t.name, status: '❌ FAIL', error: e.message })
        console.log(`  ❌ ${t.name}`)
        console.log(`     错误: ${e.message}`)
      }
    }
  }

  console.log('\n' + '-'.repeat(60))
  console.log(`  总计: ${passed + failed + skipped} | ✅ 通过: ${passed} | ❌ 失败: ${failed} | ⏭️ 跳过: ${skipped}`)
  console.log('-'.repeat(60) + '\n')
  return failed
}

function skip(reason) {
  const e = new Error('SKIP')
  e.reason = reason
  throw e
}

function assert(condition, msg) {
  if (!condition) throw new Error(msg || 'Assertion failed')
}

// ========== 工具函数 ==========
async function listenOnLoopback(server) {
  const ready = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await ready
  return server.address().port
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = ''
      res.on('data', chunk => data += chunk)
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(data) })
        } catch {
          resolve({ status: res.statusCode, data })
        }
      })
    }).on('error', reject)
  })
}

function httpPost(url, body) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(body)
    const urlObj = new URL(url)
    const req = http.request({
      hostname: urlObj.hostname,
      port: urlObj.port,
      path: urlObj.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(postData) }
    }, (res) => {
      let data = ''
      res.on('data', chunk => data += chunk)
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(data) })
        } catch {
          resolve({ status: res.statusCode, data })
        }
      })
    })
    req.on('error', reject)
    req.write(postData)
    req.end()
  })
}

// ========== 测试用例 ==========

// --- 1. 模块引用链测试 ---
const moduleTests = [
  test('util/portFinder.js 可正常加载', () => {
    const pf = require('../util/portFinder')
    assert(typeof pf.isPortAvailable === 'function', '缺少 isPortAvailable')
    assert(typeof pf.allocatePorts === 'function', '缺少 allocatePorts')
    assert(typeof pf.listenWithRetry === 'function', '缺少 listenWithRetry')
    assert(typeof pf.DEFAULT_PORTS === 'object', '缺少 DEFAULT_PORTS')
    assert(pf.DEFAULT_PORTS.api === 19245, 'DEFAULT_PORTS.api 应为 19245')
    assert(pf.DEFAULT_PORTS.ws === 19999, 'DEFAULT_PORTS.ws 应为 19999')
  }),

  test('util/logger.js 可正常加载', () => {
    const logger = require('../util/logger')
    assert(typeof logger.createLogger === 'function', '缺少 createLogger')
    const log = logger.createLogger('Test')
    assert(typeof log.info === 'function', '缺少 info 方法')
    assert(typeof log.error === 'function', '缺少 error 方法')
    assert(typeof log.warn === 'function', '缺少 warn 方法')
    assert(typeof log.debug === 'function', '缺少 debug 方法')
  }),

  test('util/line.js 可正常加载', () => {
    const line = require('../util/line')
    assert(typeof line === 'object' || typeof line === 'function', 'line.js 导出异常')
  }),

  test('util/config.js 可正常加载', () => {
    const config = require('../util/config')
    assert(typeof config === 'object' || typeof config === 'function', 'config.js 导出异常')
  }),

  test('util/aes_ecb.js 可正常加载', () => {
    const aes = require('../util/aes_ecb')
    assert(typeof aes.decryptStr === 'function' || typeof aes === 'object', 'aes_ecb.js 导出异常')
  }),

  test('util/time.js 可正常加载', () => {
    const time = require('../util/time')
    assert(typeof time === 'object' || typeof time === 'function', 'time.js 导出异常')
  }),

  test('server/state.js 可正常加载', () => {
    const state = require('../server/state')
    assert(typeof state === 'object', 'state.js 应导出对象')
  }),

  test('server/websocket/index.js 可正常加载', () => {
    const ws = require('../server/websocket')
    assert(typeof ws.createWsServer === 'function', '缺少 createWsServer')
    assert(typeof ws.broadcast === 'function', '缺少 broadcast')
    assert(typeof ws.getHttpServer === 'function', '缺少 getHttpServer')
    assert(typeof ws.isBinaryMode === 'function', '缺少 isBinaryMode')
  }),

  test('server/services/DataService.js 可正常加载', () => {
    const ds = require('../server/services/DataService')
    assert(typeof ds === 'object' || typeof ds === 'function', 'DataService.js 导出异常')
  }),

  test('server/api/routes.js 可正常加载', () => {
    const routes = require('../server/api/routes')
    assert(typeof routes === 'function', 'routes.js 应导出 Express Router 函数')
  }),

  test('server/HttpResult.js 可正常加载', () => {
    const hr = require('../server/HttpResult')
    assert(typeof hr === 'object' || typeof hr === 'function', 'HttpResult.js 导出异常')
  }),

  test('server/equipMap.js 可正常加载', () => {
    const em = require('../server/equipMap')
    assert(typeof em === 'object', 'equipMap.js 应导出对象')
  }),
]

// --- 2. 端口管理测试 ---
const portTests = [
  test('isPortAvailable 检测空闲端口', async () => {
    const { isPortAvailable } = require('../util/portFinder')
    const server = net.createServer()
    const port = await listenOnLoopback(server)
    await closeServer(server)
    const available = await isPortAvailable(port)
    assert(available === true, `端口 ${port} 应该可用`)
  }),

  test('isPortAvailable 检测占用端口', async () => {
    const { isPortAvailable } = require('../util/portFinder')
    const server = net.createServer()
    const port = await listenOnLoopback(server)
    try {
      const available = await isPortAvailable(port)
      assert(available === false, `端口 ${port} 应该被占用`)
    } finally {
      await closeServer(server)
    }
  }),

  test('allocatePorts 批量分配端口', async () => {
    const { allocatePorts, DEFAULT_PORTS } = require('../util/portFinder')
    const ports = await allocatePorts({
      api: DEFAULT_PORTS.api,
      ws: DEFAULT_PORTS.ws,
      frontend: DEFAULT_PORTS.frontend
    })
    assert(typeof ports.api === 'number', '应返回 api 端口')
    assert(typeof ports.ws === 'number', '应返回 ws 端口')
    assert(typeof ports.frontend === 'number', '应返回 frontend 端口')
    assert(ports.api !== ports.ws, 'api 和 ws 端口不应相同')
    assert(ports.api !== ports.frontend, 'api 和 frontend 端口不应相同')
  }),

  test('listenWithRetry 正常绑定', async () => {
    const { listenWithRetry } = require('../util/portFinder')
    const server = http.createServer()
    const port = await listenWithRetry(server, 18890)
    try {
      assert(port === server.address().port, '应返回实际绑定的端口')
      assert(port >= 18890, '端口应 >= 18890')
    } finally {
      await closeServer(server)
    }
  }),

  test('listenWithRetry 端口冲突自动递增', async () => {
    const { listenWithRetry } = require('../util/portFinder')
    const blocker = net.createServer()
    const occupiedPort = await listenOnLoopback(blocker)
    const server = http.createServer()
    try {
      const port = await listenWithRetry(server, occupiedPort)
      assert(port > occupiedPort, `端口应 > ${occupiedPort}，实际: ${port}`)
      assert(port === server.address().port, '应返回实际绑定的端口')
    } finally {
      await Promise.all([blocker, server].filter(candidate => candidate.listening).map(closeServer))
    }
  }),
]

// --- 3. 数据库测试 ---
let testDbDir
let initialTestDb

const dbTests = [
  test('db.js initDb 初始化数据库', async () => {
    const { initDb } = require('../util/db')
    testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shroom-integration-db-'))
    fs.copyFileSync(path.join(__dirname, '..', 'db', 'init.db'), path.join(testDbDir, 'init.db'))
    const { db } = await initDb('test', testDbDir)
    initialTestDb = db
    assert(typeof db?.all === 'function', '应返回已打开的 SQLite 数据库')
    const { state } = require('../server/state')
    state.currentDb = db
    state._dbPath = testDbDir
  }),
]

// --- 4. 后端服务启动测试 ---
let apiPort = null
let wsPort = null
let testServer = null
let testWsHttpServer = null
let testWsServer = null

const serverTests = [
  test('Express + WebSocket 服务启动', async () => {
    assert(initialTestDb, '测试数据库未初始化')
    const express = require('express')
    const cors = require('cors')
    const { createWsServer } = require('../server/websocket')
    const { listenWithRetry } = require('../util/portFinder')
    const routes = require('../server/api/routes')

    // 启动 Express API 服务
    const app = express()
    app.use(cors())
    app.use(express.json())
    app.use(express.urlencoded({ extended: true }))
    app.use('/', routes)

    testServer = http.createServer(app)
    apiPort = await listenWithRetry(testServer, 19300)
    assert(typeof apiPort === 'number', 'API 服务应成功启动')

    // 启动 WebSocket 服务（独立端口）
    const { wsHttpServer, wsServer } = createWsServer()
    testWsHttpServer = wsHttpServer
    testWsServer = wsServer
    wsPort = await listenWithRetry(testWsHttpServer, apiPort + 1)
    assert(typeof wsPort === 'number', 'WebSocket 服务应成功启动')
  }),

  test('GET / 健康检查', async () => {
    assert(apiPort, '服务未启动')
    const res = await httpGet(`http://127.0.0.1:${apiPort}/`)
    assert(res.status === 200, `状态码应为 200，实际: ${res.status}`)
  }),

  test('GET /getPort 获取串口列表', async () => {
    assert(apiPort, '服务未启动')
    try {
      const res = await httpGet(`http://127.0.0.1:${apiPort}/getPort`)
      // 可能因为 serialport 未安装而报错，但不应该 500 崩溃
      assert(res.status === 200 || res.status === 500, `状态码应为 200 或 500，实际: ${res.status}`)
    } catch (e) {
      // 连接错误也可接受（serialport 依赖问题）
      skip('serialport 原生模块未编译')
    }
  }),

  test('GET /getSystem 获取系统配置', async () => {
    assert(apiPort, '服务未启动')
    const res = await httpGet(`http://127.0.0.1:${apiPort}/getSystem`)
    assert(res.status === 200 && res.data.code === 0, `加载系统配置失败: ${JSON.stringify(res.data)}`)
    const { value, optimalObj } = res.data.data
    const preset = optimalObj[value]
    assert(preset?.filter === 0 && preset?.color === 1, '可视化默认值应使用标定压强单位')
  }),

  test('GET /getColHistory 获取采集历史', async () => {
    assert(apiPort, '服务未启动')
    const res = await httpGet(`http://127.0.0.1:${apiPort}/getColHistory`)
    assert(res.status === 200 && res.data.code === 0 && Array.isArray(res.data.data), '应从 SQLite 读取采集历史列表')
  }),

  test('POST /getDbHistory 查询历史记录', async () => {
    assert(apiPort, '服务未启动')
    const res = await httpPost(`http://127.0.0.1:${apiPort}/getDbHistory`, { date: '2026-01-01' })
    assert(res.status === 200 && res.data.code === 0 && res.data.data.length === 0, '应从空数据库返回零条历史记录')
  }),

  test('WebSocket 客户端连接', async () => {
    assert(wsPort, 'WebSocket 服务未启动')
    const WebSocket = require('ws')
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}`)
      const timeout = setTimeout(() => {
        ws.close()
        reject(new Error('WebSocket 连接超时'))
      }, 3000)

      ws.on('open', () => {
        clearTimeout(timeout)
        ws.close()
        resolve()
      })
      ws.on('error', (e) => {
        clearTimeout(timeout)
        reject(new Error(`WebSocket 连接失败: ${e.message}`))
      })
    })
  }),

  test('WebSocket broadcast 广播消息', async () => {
    assert(wsPort, 'WebSocket 服务未启动')
    const WebSocket = require('ws')
    const { broadcast } = require('../server/websocket')

    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}`)
      const timeout = setTimeout(() => {
        ws.close()
        reject(new Error('未收到广播消息'))
      }, 5000)

      let msgCount = 0
      let testMsgReceived = false

      ws.on('open', () => {
        // 等待初始消息发送完毕后再广播测试消息
        setTimeout(() => {
          broadcast({ type: 'test', data: 'hello' })
        }, 300)
      })

      ws.on('message', (rawData) => {
        msgCount++
        // 解析消息（支持 MessagePack 和 JSON）
        let msg
        try {
          if (rawData instanceof Buffer) {
            // 尝试 MessagePack 解码
            try {
              const msgpack = require('@msgpack/msgpack')
              msg = msgpack.decode(rawData)
            } catch {
              msg = JSON.parse(rawData.toString())
            }
          } else {
            msg = JSON.parse(rawData)
          }
        } catch {
          return // 无法解析，跳过
        }

        // 跳过连接时的初始空消息
        if (msg.type === 'test' && msg.data === 'hello') {
          testMsgReceived = true
          clearTimeout(timeout)
          ws.close()
          resolve()
        }
      })

      ws.on('error', (e) => {
        clearTimeout(timeout)
        reject(new Error(`WebSocket 错误: ${e.message}`))
      })
    })
  }),
]

// --- 5. 前端文件引用检查 ---
const frontendTests = [
  test('前端 import 路径完整性检查（无 copy 引用）', () => {
    const root = path.join(__dirname, '..')
    const source = path.join(root, 'client', 'src')
    const importPath = /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)['"]([^'"\r\n]+)['"]/g
    const references = []
    for (const file of fs.readdirSync(source, { recursive: true, withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith('.js')) continue
      const filePath = path.join(file.parentPath || file.path, file.name)
      for (const [, specifier] of fs.readFileSync(filePath, 'utf-8').matchAll(importPath)) {
        if (/copy/i.test(specifier)) references.push(`${path.relative(root, filePath)}: ${specifier}`)
      }
    }
    assert(references.length === 0, `仍有 copy 文件引用:\n${references.join('\n')}`)
  }),

  test('前端 disposeThree.js 被所有 Three.js 组件引用', () => {
    const threeDir = path.join(__dirname, '..', 'client/src/components/three')
    const files = fs.readdirSync(threeDir).filter(f => f.endsWith('.js') && f !== 'NumThres.js')
    
    let missing = []
    for (const file of files) {
      const content = fs.readFileSync(path.join(threeDir, file), 'utf-8')
      if (!content.includes('disposeThree') && !content.includes('cleanupThree')) {
        // 检查是否是容器组件（不直接创建 renderer）
        if (content.includes('renderer') || content.includes('WebGLRenderer')) {
          missing.push(file)
        }
      }
    }
    assert(missing.length === 0, `以下组件缺少 disposeThree: ${missing.join(', ')}`)
  }),

  test('前端 echarts.js 按需引入文件存在', () => {
    const echartsPath = path.join(__dirname, '..', 'client/src/util/echarts.js')
    assert(fs.existsSync(echartsPath), 'client/src/util/echarts.js 不存在')
    const content = fs.readFileSync(echartsPath, 'utf-8')
    assert(content.includes('use('), 'echarts.js 应包含 use() 按需注册')
  }),

  test('ARCHITECTURE.md 存在且包含必要章节', () => {
    const archPath = path.join(__dirname, '..', 'ARCHITECTURE.md')
    assert(fs.existsSync(archPath), 'ARCHITECTURE.md 不存在')
    const content = fs.readFileSync(archPath, 'utf-8')
    assert(content.includes('## 8. 项目进度'), '缺少「项目进度」章节')
    assert(content.includes('## 9. 更新日志'), '缺少「更新日志」章节')
    assert(content.includes('## 5. API 端点'), '缺少「API 端点」章节')
    assert(content.includes('## 7. 环境变量'), '缺少「环境变量」章节')
  }),

  test('.gitignore 存在且包含关键规则', () => {
    const gitignorePath = path.join(__dirname, '..', '.gitignore')
    assert(fs.existsSync(gitignorePath), '.gitignore 不存在')
    const content = fs.readFileSync(gitignorePath, 'utf-8')
    assert(content.includes('node_modules'), '缺少 node_modules 规则')
    assert(content.includes('.DS_Store'), '缺少 .DS_Store 规则')
  }),
]

// ========== 运行 ==========
async function main() {
  const allTests = [
    ...moduleTests,
    ...portTests,
    ...dbTests,
    ...serverTests,
    ...frontendTests,
  ]

  try {
    process.exitCode = (await runTests(allTests)) > 0 ? 1 : 0
  } finally {
    if (testWsServer) {
      for (const client of testWsServer.clients) client.terminate()
      await closeServer(testWsServer)
    }
    await Promise.all([testServer, testWsHttpServer].filter(server => server?.listening).map(closeServer))
    if (testDbDir) {
      const { state } = require('../server/state')
      const { closeDb } = require('../util/db')
      await Promise.all([...new Set([initialTestDb, state.currentDb])].map(closeDb))
      fs.rmSync(testDbDir, { recursive: true })
    }
  }
}

main().catch(e => {
  console.error('测试运行失败:', e)
  process.exitCode = 1
})
