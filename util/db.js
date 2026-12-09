const sqlite3 = require("sqlite3").verbose();
const csv = require("csv-parser");
const createCsvWriter = require("csv-writer").createObjectCsvWriter;
const XLSX = require("xlsx");
const fs = require('fs');
const os = require('os');
const path = require('path');
const constantObj = require("./config");
const {
  PROCESSING_VERSION,
  MATRIX_CONFIG,
  ensureProcessedMatrixItem,
  prepareFullAlgorithmHistory,
} = require('./pressureFrameProcessor');
const {
  FULL_PROCESSING_VERSION, FULL_RAW_DISPLAY_ORIENTATION, FULL_ADC_PREPROCESSING, FULL_DISTRIBUTION,
  FULL_ALGORITHM_CONTRACT, isFullAlgorithmMetrics, getPressureChartMetrics,
  getLegacyBackrestLayout, transposeBackrestSelection,
} = require('./fullAlgorithmProcessor');

// ─── 传感器点位配置 ──────────────────────────────────────
const pointConfig = {
  'endi-back': { pointWidthDistance: 13, pointHeightDistance: 10, width: 50, height: 64 },
  'endi-sit': { pointWidthDistance: 10, pointHeightDistance: 10, width: 46, height: 46 },
  'carY-back': { pointWidthDistance: 10, pointHeightDistance: 19, width: 32, height: 32 },
  'carY-sit': { pointWidthDistance: 15, pointHeightDistance: 15, width: 32, height: 32 },
  'car-back': { pointWidthDistance: 10, pointHeightDistance: 10, width: 32, height: 32 },
  'car-sit': { pointWidthDistance: 10, pointHeightDistance: 10, width: 32, height: 32 },
};

const CSV_IMPORT_INVALID_MESSAGE = '数据有误'
const PRESSURE_UNIT = 'software_unit'
const validImportMatrixLengths = new Set([
  ...Object.values(pointConfig).map((config) => config.width * config.height),
  4096,
])

// Coordinates are zero-based (row, column), including selected-area offsets.
function indexToCoord(index, width, selection) {
  if (!Number.isInteger(index) || index < 0 || width <= 0) return ''
  const col = index % width + (selection?.xStart ?? 0)
  const row = Math.floor(index / width) + (selection?.yStart ?? 0)
  return `(${row}, ${col})`
}

// ─── 工具函数 ────────────────────────────────────────────

/**
 * 计算数组的统计指标（压力、面积、最大值、最小值、平均值）
 */
function colArrData(arr) {
  if (!arr.length) {
    return { press: 0, area: 0, max: 0, min: 0, aver: 0, maxIndex: '' }
  }
  const press = arr.reduce((a, b) => a + b, 0)
  const area = arr.filter((a) => a > 0).length
  const max = Math.max(...arr)
  const maxIndex = arr.indexOf(max)
  const positiveArr = arr.filter((a) => a > 0)
  const min = positiveArr.length ? Math.min(...positiveArr) : 0
  const aver = area > 0 ? Number((press / area).toFixed(1)) : 0
  return { press, area, max, min, aver, maxIndex }
}

function normalizeMetricValues(values, length) {
  return Array.from({ length }, (_, index) => {
    const value = Number(values?.[index])
    return Number.isFinite(value) && value > 0 ? value : 0
  })
}

function metricOrNull(value) {
  return value == null || !Number.isFinite(Number(value)) ? null : Number(value)
}

function accumulateMetric(total, value) {
  return total == null || value == null ? null : total + value
}

function averageMetric(total, count) {
  return total == null || !count ? null : total / count
}

function pressureBucketAverage(pressure, force, area, count, useForceArea) {
  if (!useForceArea) return averageMetric(pressure, count)
  return force !== null && area !== null && area > 0 ? 10 * force / area : null
}

function getCanonicalMetricStats(key, item = {}, pointAreaCm2 = 1, options = {}) {
  const processedItem = options.precomputed ? item : ensureProcessedMatrixItem(key, item)
  const length = Array.isArray(processedItem.arr) ? processedItem.arr.length : 0
  const pressureValues = normalizeMetricValues(processedItem.pressureArr, length)
  const forceValues = normalizeMetricValues(processedItem.forceArr, length)
  const validMaskSource = Array.isArray(processedItem.calibrationValidMask)
    && processedItem.calibrationValidMask.length === length
    ? processedItem.calibrationValidMask
    : Array.isArray(processedItem.calibrationAdcArr)
      && processedItem.calibrationAdcArr.length === length
      ? processedItem.calibrationAdcArr
      : processedItem.arr
  const calibrationValidMask = Array.from({ length }, (_, index) => (
    Number(validMaskSource?.[index]) > 0 ? 1 : 0
  ))
  const calibrationValidCount = calibrationValidMask.reduce((sum, value) => sum + value, 0)
  let pressureActiveCount = 0
  let forceActiveCount = 0
  let pressureTotal = 0
  let forceTotal = 0
  let pressureMax = 0
  let forceMax = 0
  let pressureMaxIndex = ''
  let forceMaxIndex = ''
  let pressureMin = 0

  for (let index = 0; index < length; index++) {
    const pressure = pressureValues[index]
    const force = forceValues[index]
    pressureTotal += pressure
    forceTotal += force
    if (pressure > 0) pressureActiveCount++
    if (force > 0) forceActiveCount++
    if (pressure > pressureMax) {
      pressureMax = pressure
      pressureMaxIndex = index
    }
    if (force > forceMax) {
      forceMax = force
      forceMaxIndex = index
    }
    if (pressure > 0 && (pressureMin === 0 || pressure < pressureMin)) pressureMin = pressure
  }

  const matrixPressureMax = pressureMax
  const matrixForceMax = forceMax
  const matrixPressureAverage = calibrationValidCount ? pressureTotal / calibrationValidCount : 0
  const matrixForceAverage = calibrationValidCount ? forceTotal / calibrationValidCount : 0

  const result = {
    processedItem,
    pressureValues,
    forceValues,
    calibrationValidMask,
    calibrationValidCount,
    pressureTotal,
    forceTotal,
    pressureMax,
    forceMax,
    matrixPressureMax,
    matrixForceMax,
    pressureMaxIndex,
    forceMaxIndex,
    pressureMin,
    pressureAverage: matrixPressureAverage,
    forceAverage: matrixForceAverage,
    matrixPressureAverage,
    matrixForceAverage,
    pressureActiveCount,
    forceActiveCount,
    activeCount: forceActiveCount,
    pressureEffectiveArea: pressureActiveCount * (Number(pointAreaCm2) || 1),
    forceEffectiveArea: forceActiveCount * (Number(pointAreaCm2) || 1),
    effectiveArea: forceActiveCount * (Number(pointAreaCm2) || 1),
    pointAreaValues: Array.isArray(processedItem.pointAreaArr) ? processedItem.pointAreaArr : null,
    forceDistributionAvailable: processedItem.forceDistributionAvailable !== false,
    algorithmUnavailable: processedItem.algorithmMetrics?.status === 'unavailable',
  }
  if (Array.isArray(processedItem.pointAreaArr)) {
    const area = processedItem.pointAreaArr.reduce((sum, value) => sum + (Number(value) || 0), 0)
    result.pressureEffectiveArea = area
    result.forceEffectiveArea = area
    result.effectiveArea = area
  }
  const algorithm = processedItem.algorithmMetrics
  if (isFullAlgorithmMetrics(algorithm)) {
    const summary = algorithm.summary || {}
    const metric = (key) => algorithm.status === 'unavailable' ? null : metricOrNull(summary[key])
    const forceN = metric('forceN')
    const areaCm2 = metric('areaCm2')
    const pressureKPa = forceN !== null && areaCm2 !== null && areaCm2 > 0 ? 10 * forceN / areaCm2 : null
    return {
      ...result,
      pressureTotal: pressureKPa,
      forceTotal: forceN,
      pressureMax: null,
      maximumPressureDisplayKPa: null,
      forceMax: null,
      pressureAverage: pressureKPa,
      pressureMin: null,
      forceAverage: null,
      pressureEffectiveArea: areaCm2,
      forceEffectiveArea: areaCm2,
      effectiveArea: areaCm2,
      pressureMethod: 'force-over-area',
      activeCount: metric('activePointCount'),
      pressureActiveCount: metric('activePointCount'),
      forceActiveCount: metric('activePointCount'),
      algorithmMetricsSource: 'seat-backrest-force-area',
    }
  }
  if (processedItem.forceDistributionAvailable === false) {
    result.forceTotal = null
    result.forceMax = null
    result.forceAverage = null
  }
  return result
}

function getExportGrid(item, field) {
  const values = item[field]
  if (!Array.isArray(values) || values.length !== item.arr.length || !values.some(Number.isFinite)) return null
  return values.map(value => Number.isFinite(value) && value >= 0 ? value : null)
}

function summarizeExportPressureGrid(values) {
  if (!values?.some(Number.isFinite)) return { max: null, aver: null, count: null, maxIndex: null }
  let max = 0
  let maxIndex = null
  let total = 0
  let count = 0
  values.forEach((value, index) => {
    if (!Number.isFinite(value) || value <= 0) return
    total += value
    count++
    if (value > max) {
      max = value
      maxIndex = index
    }
  })
  return { max, aver: count ? total / count : 0, count, maxIndex }
}

function getExportPressureDetails(stats, pressureGrid) {
  const grid = summarizeExportPressureGrid(pressureGrid)
  if (!stats.algorithmMetricsSource) return grid
  const algorithm = stats.processedItem.algorithmMetrics
  if (algorithm.status === 'unavailable') return grid
  const diagnostics = getPressureChartMetrics(algorithm.pressureMetrics)
  const summary = algorithm.summary || {}
  return {
    max: diagnostics.maxPressureKPa ?? metricOrNull(summary.maxPressureKPa) ?? grid.max,
    aver: diagnostics.algorithmAveragePressureKPa ?? metricOrNull(summary.algorithmAveragePressureKPa) ?? grid.aver,
    count: diagnostics.activePointCount ?? metricOrNull(summary.activePointCount) ?? grid.count,
    maxIndex: grid.maxIndex,
  }
}

function getExportMetricStats(stats, pressureGrid) {
  const item = stats.processedItem
  const grid = pressureGrid === undefined
    ? (item.pressureDisplayAvailable === false ? null : getExportGrid(item, 'pressureArr'))
    : pressureGrid
  const details = getExportPressureDetails(stats, grid)
  return { ...details, total: metricOrNull(stats.forceTotal) }
}

function isAllDigits(str) {
  return /^\d+$/.test(str) && str.includes('.') && str.length === 15;
}

function normalizeSelectJson(select) {
  if (select === undefined || select === null) return null;
  if (typeof select === 'string') return select;
  try { return JSON.stringify(select); } catch { return String(select); }
}

function uniquePaths(paths) {
  const seen = new Set()
  const result = []

  for (const value of paths) {
    if (!value) continue
    const normalized = path.resolve(String(value))
    if (seen.has(normalized)) continue
    seen.add(normalized)
    result.push(normalized)
  }

  return result
}

function ensureWritableDir(dirPath) {
  if (!dirPath) {
    throw new Error('Download directory is empty')
  }

  fs.mkdirSync(dirPath, { recursive: true })
  const probeFile = path.join(dirPath, `.write-test-${process.pid}-${Date.now()}.tmp`)
  fs.writeFileSync(probeFile, 'ok')
  fs.rmSync(probeFile, { force: true })
  return dirPath
}

function resolveWritableDownloadDir({ customDownloadPath, dataPath, isPackaged }) {
  const homeDir = os.homedir()
  const candidates = uniquePaths([
    customDownloadPath,
    path.join(homeDir, 'Desktop'),
    path.join(homeDir, 'Downloads'),
    path.join(homeDir, 'Documents'),
    isPackaged ? (dataPath || path.resolve('resources/data')) : path.join(__dirname, '..', 'data')
  ])

  let lastError = null
  for (const candidate of candidates) {
    try {
      return ensureWritableDir(candidate)
    } catch (err) {
      lastError = err
    }
  }

  throw new Error(`No writable download directory available${lastError ? `: ${lastError.message}` : ''}`)
}

function sanitizeFileNameSegment(value) {
  const normalized = String(value ?? '').trim()
  const sanitized = normalized
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()

  return sanitized || 'export'
}

function toPublicExportName(value) {
  return sanitizeFileNameSegment(String(value ?? '').replace(/endi/ig, 'car'))
}

function buildExportRecordName(param) {
  let value = String(param ?? '').trim()
  if (isAllDigits(value)) {
    value = timeStampTo_Date(Number(value))
  }
  return toPublicExportName(value)
}

function buildExportFileStem(param, aliasFromDb) {
  const recordName = buildExportRecordName(param)
  const aliasName = aliasFromDb ? sanitizeFileNameSegment(aliasFromDb) : ''
  if (aliasName && aliasName !== recordName) {
    return `${aliasName}_${recordName}`
  }
  return recordName
}

function buildCsvBaseName(file, key) {
  const keyText = toPublicExportName(key ?? '')
  const normalizedFile = toPublicExportName(file || 'export')
  const segments = keyText.split('-').filter(Boolean)
  const part = segments[segments.length - 1]

  if (part === 'back' || part === 'sit') {
    const systemPrefix = segments.length > 1 ? segments.slice(0, -1).join('-') : normalizedFile
    return sanitizeFileNameSegment(`${systemPrefix}-${part}`)
  }

  if (keyText) {
    return sanitizeFileNameSegment(keyText)
  }

  return normalizedFile
}

function sortExportKeys(keys) {
  const getRank = (key) => {
    if (/-back$/.test(key) || key === 'back') return 0
    if (/-sit$/.test(key) || key === 'sit') return 1
    return 2
  }

  return [...keys].sort((a, b) => {
    const rankDiff = getRank(a) - getRank(b)
    if (rankDiff !== 0) return rankDiff
    return String(a).localeCompare(String(b))
  })
}

function inferExportMatrixSize(key, data, item = {}) {
  if (item.matrixMeta?.width && item.matrixMeta?.height) {
    return { width: item.matrixMeta.width, height: item.matrixMeta.height }
  }
  if (pointConfig[key]) {
    return { width: pointConfig[key].width, height: pointConfig[key].height }
  }

  const length = Array.isArray(data) ? data.length : 0
  const side = Math.sqrt(length)
  if (Number.isInteger(side) && side > 0) {
    return { width: side, height: side }
  }

  return { width: length, height: 1 }
}

function normalizeExportDirection(direction) {
  const rotateDegree = ((Math.round(Number(direction?.rotateDegree ?? direction?.rotate_degree) / 90) * 90) % 360 + 360) % 360 || 0
  const normalized = {
    left: direction?.left !== false,
    up: direction?.up !== false,
    rotateDegree,
    rotate_degree: rotateDegree,
  }
  if (rotateDegree) normalized.data_direction = `rotate${rotateDegree}`
  else if (!normalized.left && !normalized.up) normalized.data_direction = 'both'
  else if (!normalized.left) normalized.data_direction = 'horizontal'
  else if (!normalized.up) normalized.data_direction = 'vertical'
  else normalized.data_direction = 'none'
  return normalized
}

// ─── Promise 包装的 DB 操作 ──────────────────────────────

function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err)
      else resolve({ changes: this.changes, lastID: this.lastID })
    })
  })
}

function dbAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err)
      else resolve(rows)
    })
  })
}

function dbGet(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err)
      else resolve(row || null)
    })
  })
}

// ─── 数据库初始化 ────────────────────────────────────────

async function ensureRemarksTable(db) {
  await dbRun(
    db,
    `CREATE TABLE IF NOT EXISTS remarks (
      date TEXT PRIMARY KEY,
      alias TEXT,
      remark TEXT,
      select_json TEXT,
      updated_at INTEGER
    )`
  )
}

async function ensureSelectionTemplatesTable(db) {
  await dbRun(
    db,
    `CREATE TABLE IF NOT EXISTS selection_templates (
      template_id TEXT PRIMARY KEY,
      template_name TEXT NOT NULL,
      device_type TEXT,
      display_type TEXT,
      matrix_width INTEGER,
      matrix_height INTEGER,
      template_json TEXT NOT NULL,
      created_at INTEGER,
      updated_at INTEGER
    )`
  )
  await dbRun(db, 'CREATE INDEX IF NOT EXISTS idx_selection_templates_updated_at ON selection_templates(updated_at DESC)')
}

function legacyGenDb(file, filePath) {
  let db
  if (fs.existsSync(file)) {
    db = new sqlite3.Database(file);
  } else {
    console.log(`[DB] Database not found, creating from template: ${file}`)
    const data = fs.readFileSync(`${filePath}/init.db`);
    fs.writeFileSync(file, data);
    db = new sqlite3.Database(file);
  }
  // 启用 WAL 模式：提升写入性能，支持读写并发
  db.run('PRAGMA journal_mode = WAL;')
  db.run('PRAGMA synchronous = NORMAL;')
  ensureRemarksTable(db);
  ensureSelectionTemplatesTable(db);
  return db;
}

function openDb(file) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, (err) => {
      if (err) reject(err)
      else resolve(db)
    })
  })
}

function closeDb(db) {
  return new Promise((resolve, reject) => {
    if (!db) {
      resolve()
      return
    }
    db.close((err) => {
      if (err) reject(err)
      else resolve()
    })
  })
}

function makeCorruptDbError(message) {
  const err = new Error(message)
  err.code = 'SQLITE_CORRUPT'
  return err
}

async function validateDb(db, file) {
  const rows = await dbAll(db, 'PRAGMA quick_check;')
  const issues = rows
    .map((row) => row.quick_check || row.integrity_check || Object.values(row)[0])
    .filter(Boolean)

  if (!issues.length || (issues.length === 1 && issues[0] === 'ok')) {
    return
  }

  throw makeCorruptDbError(`Database integrity check failed for ${path.basename(file)}: ${issues[0]}`)
}

async function configureDb(db) {
  await dbRun(db, 'PRAGMA journal_mode = WAL;')
  await dbRun(db, 'PRAGMA synchronous = NORMAL;')
  await ensureRemarksTable(db)
  await ensureSelectionTemplatesTable(db)
}

function removeSidecarFiles(file) {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${file}${suffix}`
    if (fs.existsSync(sidecar)) {
      fs.rmSync(sidecar, { force: true })
    }
  }
}

function createDbFromTemplate(file, filePath) {
  const templateFile = path.join(filePath, 'init.db')
  if (!fs.existsSync(templateFile)) {
    throw new Error(`Database template not found: ${templateFile}`)
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  removeSidecarFiles(file)
  fs.copyFileSync(templateFile, file)
}

function backupCorruptDb(file, filePath) {
  const backupDir = path.join(filePath, 'corrupt-backups')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const movedFiles = []

  fs.mkdirSync(backupDir, { recursive: true })

  for (const suffix of ['', '-wal', '-shm']) {
    const source = `${file}${suffix}`
    if (!fs.existsSync(source)) continue

    const target = path.join(backupDir, `${path.basename(file)}.${stamp}${suffix}`)
    fs.renameSync(source, target)
    movedFiles.push(target)
  }

  return { backupDir, movedFiles }
}

async function genDb(file, filePath) {
  if (!fs.existsSync(file)) {
    console.log(`[DB] Database not found, creating from template: ${file}`)
    createDbFromTemplate(file, filePath)
  }

  try {
    const db = await openDb(file)
    try {
      await validateDb(db, file)
      await configureDb(db)
      return { db, recovered: false }
    } catch (err) {
      await closeDb(db).catch(() => {})
      throw err
    }
  } catch (err) {
    if (err.code !== 'SQLITE_CORRUPT') {
      throw err
    }

    console.warn(`[DB] Corruption detected in ${file}, recreating from template`)
    const recovery = backupCorruptDb(file, filePath)
    createDbFromTemplate(file, filePath)

    const db = await openDb(file)
    try {
      await configureDb(db)
      return { db, recovered: true, ...recovery }
    } catch (recoveryErr) {
      await closeDb(db).catch(() => {})
      throw recoveryErr
    }
  }
}

/**
 * 初始化数据库
 * @param {string} fileStr - 当前系统名
 * @param {string} filePath - 数据库目录路径
 * @returns {{ db: sqlite3.Database, db1: sqlite3.Database|undefined }}
 */
const initDb = async (fileStr, filePath) => {
  console.log(`${filePath}/${fileStr}.db`)
  return genDb(`${filePath}/${fileStr}.db`, filePath)
}

// ─── 数据查询 ────────────────────────────────────────────

// ─── [PERF-PLAYBACK-OPT] 开始 ──────────────────────────────────
// 长时录制（如 30 分钟 5 万+ 帧）回放卡死优化。如需回滚此优化：
//   直接还原本函数到 git 历史中的版本（删除 PERF-PLAYBACK-OPT 标记区段，
//   恢复原 dbGetData 与 /getDbHistory response 中的 rows 字段即可）。
const PLAYBACK_CHART_TARGET_POINTS = 500

function getAlgorithmAveragePressure(item) {
  return item?.algorithmMetrics?.status === 'complete'
    ? getPressureChartMetrics(item.algorithmMetrics.pressureMetrics).algorithmAveragePressureKPa
    : null
}

/**
 * 获取历史数据并计算压力/面积统计
 * 核心优化：每行只解析一次 JSON，避免重复 JSON.parse
 * [PERF-PLAYBACK-OPT] pressArr/areaArr 在长录制下按 bucket 降采样到约 500 点，
 * 防止前端 echarts 一次性绘制几万点导致卡死。回放本身仍按原始帧逐帧推送，不丢精度。
 */
async function dbGetData({ db, params }) {
  const rows = prepareFullAlgorithmHistory(await dbAll(db, "SELECT * FROM matrix WHERE date=? ORDER BY timestamp ASC, rowid ASC", params))

  if (!rows.length) {
    return {
      length: 0,
      pressArr: {},
      areaArr: {},
      pressureArr: {},
      algorithmPressureArr: {},
      forceArr: {},
      pressureAreaArr: {},
      forceAreaArr: {},
      rows: [],
    }
  }

  const length = rows.length
  // 只解析第一行获取 key 列表
  const firstData = JSON.parse(rows[0].data)
  const keyArr = Object.keys(firstData).filter(k => k && k !== 'null' && k !== 'undefined')

  // [PERF-PLAYBACK-OPT] bucket 大小：当帧数 ≤ 500 时不降采样（bucket=1）；否则按比例聚合
  const bucketSize = Math.max(1, Math.ceil(length / PLAYBACK_CHART_TARGET_POINTS))

  const pressureValue = {}
  const algorithmPressureValue = {}
  const forceValue = {}
  const pressureAreaValue = {}
  const forceAreaValue = {}
  const pressureBucket = {}
  const algorithmPressureBucket = {}
  const forceBucket = {}
  const pressureAreaBucket = {}
  const forceAreaBucket = {}
  const bucketCount = {}
  const forceAreaKeys = new Set()
  keyArr.forEach((key) => {
    pressureValue[key] = []
    algorithmPressureValue[key] = []
    forceValue[key] = []
    pressureAreaValue[key] = []
    forceAreaValue[key] = []
    pressureBucket[key] = 0
    algorithmPressureBucket[key] = 0
    forceBucket[key] = 0
    pressureAreaBucket[key] = 0
    forceAreaBucket[key] = 0
    bucketCount[key] = 0
  })

  for (let i = 0; i < rows.length; i++) {
    // 每行只解析一次 JSON
    const dataObj = JSON.parse(rows[i].data)

    for (const key of keyArr) {
      const item = dataObj[key]
      if (!item || !item.arr) continue
      const pointInfo = pointConfig[key]
      const pointAreaCm2 = pointInfo
        ? pointInfo.pointWidthDistance * pointInfo.pointHeightDistance / 100
        : 1
      const metricStats = getCanonicalMetricStats(key, item, pointAreaCm2)
      if (metricStats.pressureMethod === 'force-over-area') forceAreaKeys.add(key)

      // [PERF-PLAYBACK-OPT] 累加到当前 bucket
      pressureBucket[key] = accumulateMetric(pressureBucket[key], metricStats.pressureTotal)
      algorithmPressureBucket[key] = accumulateMetric(algorithmPressureBucket[key], getAlgorithmAveragePressure(item))
      forceBucket[key] = accumulateMetric(forceBucket[key], metricStats.forceTotal)
      pressureAreaBucket[key] = accumulateMetric(pressureAreaBucket[key], metricStats.pressureEffectiveArea)
      forceAreaBucket[key] = accumulateMetric(forceAreaBucket[key], metricStats.forceEffectiveArea)
      bucketCount[key]++

      // bucket 满了，写出平均值
      if (bucketCount[key] >= bucketSize) {
        pressureValue[key].push(pressureBucketAverage(pressureBucket[key], forceBucket[key], pressureAreaBucket[key], bucketCount[key], forceAreaKeys.has(key)))
        algorithmPressureValue[key].push(averageMetric(algorithmPressureBucket[key], bucketCount[key]))
        forceValue[key].push(averageMetric(forceBucket[key], bucketCount[key]))
        pressureAreaValue[key].push(averageMetric(pressureAreaBucket[key], bucketCount[key]))
        forceAreaValue[key].push(averageMetric(forceAreaBucket[key], bucketCount[key]))
        pressureBucket[key] = 0
        algorithmPressureBucket[key] = 0
        forceBucket[key] = 0
        pressureAreaBucket[key] = 0
        forceAreaBucket[key] = 0
        bucketCount[key] = 0
      }
    }
  }

  // [PERF-PLAYBACK-OPT] flush 剩余不满一个 bucket 的尾部
  for (const key of keyArr) {
    if (bucketCount[key] > 0) {
      pressureValue[key].push(pressureBucketAverage(pressureBucket[key], forceBucket[key], pressureAreaBucket[key], bucketCount[key], forceAreaKeys.has(key)))
      algorithmPressureValue[key].push(averageMetric(algorithmPressureBucket[key], bucketCount[key]))
      forceValue[key].push(averageMetric(forceBucket[key], bucketCount[key]))
      pressureAreaValue[key].push(averageMetric(pressureAreaBucket[key], bucketCount[key]))
      forceAreaValue[key].push(averageMetric(forceAreaBucket[key], bucketCount[key]))
    }
  }

  return {
    length,
    pressArr: forceValue,
    areaArr: forceAreaValue,
    areaUnit: 'cm2',
    pressureArr: pressureValue,
    algorithmPressureArr: algorithmPressureValue,
    forceArr: forceValue,
    pressureAreaArr: pressureAreaValue,
    forceAreaArr: forceAreaValue,
    rows,
  }
}
// ─── [PERF-PLAYBACK-OPT] 结束 ──────────────────────────────────

// 下载参数与 CSV/XLSX 表头跟随界面语言；默认中文，与历史文件保持一致。
const EXPORT_FIELD_ENGLISH_TITLES = {
  timestamp: 'Timestamp',
  elapsed_seconds: 'Elapsed (s)',
  max_pressure: 'Max Pressure (N/cm²)',
  max_pressure_coord: 'Max Pressure Coordinate',
  avg_pressure: 'Average Pressure (N/cm²)',
  contact_area: 'Contact Area (cm²)',
  pressure_data: 'Pressure Data (N/cm²)',
  point_count: 'Valid Points',
  total_pressure_n: 'Total Force (N)',
  real_data: 'Raw ADC Data',
  matrix_width: 'Matrix Width',
  matrix_height: 'Matrix Height',
}

function normalizeExportLanguage(language) {
  return String(language || '').toLowerCase().startsWith('en') ? 'en' : 'zh'
}

function getExportFieldTitle(field, language) {
  return normalizeExportLanguage(language) === 'en'
    ? (EXPORT_FIELD_ENGLISH_TITLES[field.id] || field.title)
    : field.title
}

function getExportKeyLabel(key, language = 'zh') {
  const text = String(key || '').toLowerCase()
  const english = normalizeExportLanguage(language) === 'en'
  if (text === 'back' || text.endsWith('-back')) return english ? 'Back' : '靠背'
  if (text === 'sit' || text.endsWith('-sit')) return english ? 'Seat' : '坐垫'
  return String(key || (english ? 'Data' : '数据'))
}

function getExportKeyFieldId(key, field) {
  return `${key}_${field}`
}

const EXPORT_BASE_FIELDS = [
  { id: 'max_pressure', title: '最大压强(N/cm²)' },
  { id: 'max_pressure_coord', title: '最大压强坐标' },
  { id: 'avg_pressure', title: '平均压强(N/cm²)' },
  { id: 'contact_area', title: '受力面积(cm²)' },
  { id: 'pressure_data', title: '压强数据(N/cm²)' },
  { id: 'point_count', title: '有效点数' },
  { id: 'total_pressure_n', title: '压力总和(N)' },
  { id: 'real_data', title: '原始ADC数据' },
]

const EXPORT_MATRIX_SHAPE_FIELDS = [
  { id: 'matrix_width', title: '矩阵宽度' },
  { id: 'matrix_height', title: '矩阵高度' },
]

const EXPORT_FIXED_FIELDS = [
  { id: 'timestamp', title: '时间戳' },
  { id: 'elapsed_seconds', title: '秒数(s)' },
]

function formatExportDecimal(value, digits = 3) {
  return Number.isFinite(value) ? value.toFixed(digits) : ''
}

function buildSingleKeyExportHeaders(key, options = {}) {
  const { suffix = '', selectionIndex = 0, language = 'zh' } = options
  const english = normalizeExportLanguage(language) === 'en'
  const baseLabel = getExportKeyLabel(key, language)
  const label = selectionIndex > 0
    ? `${baseLabel}${english ? ` Selection ${selectionIndex}` : `框选${selectionIndex}`}`
    : baseLabel
  const idPrefix = suffix ? `${key}_${suffix}` : key
  const fields = suffix ? EXPORT_BASE_FIELDS : [...EXPORT_BASE_FIELDS, ...EXPORT_MATRIX_SHAPE_FIELDS]
  return fields.map((field) => ({
    id: getExportKeyFieldId(idPrefix, field.id),
    title: `${label}${english ? ' ' : ''}${getExportFieldTitle(field, language)}`,
  }))
}

function buildExportHeadersForKeys(keys, selectionMap = {}, options = {}) {
  const { language = 'zh' } = options
  const headers = [...EXPORT_FIXED_FIELDS].map((field) => ({
    id: field.id,
    title: getExportFieldTitle(field, language),
  }))
  sortExportKeys(keys).forEach((key) => {
    headers.push(...buildSingleKeyExportHeaders(key, { language }))
    const selectionCount = Math.min(4, Math.max(0, Number(selectionMap[key] || 0)))
    for (let index = 1; index <= selectionCount; index++) {
      headers.push(...buildSingleKeyExportHeaders(key, {
        suffix: `selection_${index}`,
        selectionIndex: index,
        language,
      }))
    }
  })
  return headers
}

function normalizeExportOptions(options = {}) {
  const format = String(options.format || 'csv').toLowerCase() === 'xlsx' ? 'xlsx' : 'csv'
  const fields = Array.isArray(options.fields)
    ? options.fields.map((field) => String(field || '').trim()).filter(Boolean)
    : []
  return { format, fields, language: normalizeExportLanguage(options.language) }
}

function filterExportHeaders(headers, fields) {
  if (!Array.isArray(fields) || !fields.length) return headers
  const selected = new Set(fields)
  const filtered = headers.filter((header) => {
    if (selected.has(header.id)) return true
    return [...EXPORT_BASE_FIELDS, ...EXPORT_MATRIX_SHAPE_FIELDS].some((field) => {
      return selected.has(field.id) && header.id.endsWith(`_${field.id}`)
    })
  })
  const matrixPrefixes = new Set(filtered.flatMap(({ id }) => {
    const field = id.match(/^(.*?)_(pressure_data|real_data)$/)
    return field ? [field[1].replace(/_selection_\d+$/, '')] : []
  }))
  if (matrixPrefixes.size) {
    const fieldIds = new Set(filtered.map(({ id }) => id))
    return headers.filter(({ id }) => fieldIds.has(id) || id === 'timestamp'
      || [...matrixPrefixes].some(prefix => id === `${prefix}_matrix_width` || id === `${prefix}_matrix_height`))
  }
  return filtered.length ? filtered : headers
}

function recordsForHeaders(records, headers) {
  const ids = headers.map((header) => header.id)
  return records.map((record) => {
    const next = {}
    ids.forEach((id) => {
      const value = record[id] === undefined || record[id] === null ? '' : record[id]
      next[id] = ['timestamp', 'back_device_mac', 'sit_device_mac'].includes(id) ? String(value) : value
    })
    return next
  })
}

async function writeXlsxFile(filePath, headers, records) {
  const rows = recordsForHeaders(records, headers)
  const sheetRows = [
    headers.map((header) => header.title),
    ...rows.map((row) => headers.map((header) => row[header.id])),
  ]
  const workbook = XLSX.utils.book_new()
  const worksheet = XLSX.utils.aoa_to_sheet(sheetRows)
  worksheet['!cols'] = headers.map((header) => ({ wch: Math.min(60, Math.max(10, String(header.title).length + 2)) }))
  XLSX.utils.book_append_sheet(workbook, worksheet, 'data')
  XLSX.writeFile(workbook, filePath, { bookType: 'xlsx' })
}

async function getExportFieldOptions({ exportOptions = {} } = {}) {
  const language = normalizeExportLanguage(exportOptions.language)
  const headers = [...EXPORT_FIXED_FIELDS, ...EXPORT_BASE_FIELDS, ...EXPORT_MATRIX_SHAPE_FIELDS]
  return {
    fields: headers.map((header) => ({ value: header.id, label: getExportFieldTitle(header, language) })),
    defaultFields: headers.map((header) => header.id),
  }
}

function isExportSelectionRegion(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    Number.isFinite(Number(value.xStart)) &&
    Number.isFinite(Number(value.xEnd)) &&
    Number.isFinite(Number(value.yStart)) &&
    Number.isFinite(Number(value.yEnd))
  )
}

function normalizeExportSelectionRegion(region, { width, height }) {
  if (!isExportSelectionRegion(region)) return null
  const xStart = Math.max(0, Math.min(width, Math.floor(Number(region.xStart))))
  const xEnd = Math.max(xStart, Math.min(width, Math.ceil(Number(region.xEnd))))
  const yStart = Math.max(0, Math.min(height, Math.floor(Number(region.yStart))))
  const yEnd = Math.max(yStart, Math.min(height, Math.ceil(Number(region.yEnd))))
  if (xEnd <= xStart || yEnd <= yStart || width <= 0 || height <= 0) return null
  return { ...region, xStart, xEnd, yStart, yEnd, width, height }
}

function collectExportSelectionRegions(raw) {
  if (!raw) return []
  if (isExportSelectionRegion(raw)) return [raw]
  if (Array.isArray(raw)) return raw.flatMap((item) => collectExportSelectionRegions(item))
  if (typeof raw !== 'object') return []

  const directArray = raw.selections || raw.selectionList || raw.regions || raw.regionList || raw.boxes || raw.areas || raw.list
  if (Array.isArray(directArray)) return collectExportSelectionRegions(directArray)

  return Object.values(raw).flatMap((value) => collectExportSelectionRegions(value))
}

function getExportSelectionRegions(selectOverride, key, data, item = {}, legacyLayout = getLegacyBackrestLayout(key, item)) {
  if (!selectOverride || typeof selectOverride !== 'object') return []
  const shortKey = String(key || '').split('-').pop()
  const candidates = [
    selectOverride[key],
    shortKey ? selectOverride[shortKey] : null,
    key.includes('-') ? selectOverride[key.replace(/^[^-]+-/, '')] : null,
  ]
  const regions = candidates.flatMap((candidate) => collectExportSelectionRegions(candidate))
  const sourceSize = inferExportMatrixSize(key, data, item)
  const portraitSize = legacyLayout ? { width: legacyLayout.height, height: legacyLayout.width } : null
  const seen = new Set()
  return regions
    .map((region) => {
      // A selection drawn in the current playback view already uses portrait coordinates.
      if (portraitSize && Number(region.width) === portraitSize.width && Number(region.height) === portraitSize.height) {
        return normalizeExportSelectionRegion(region, portraitSize)
      }
      const normalized = normalizeExportSelectionRegion(region, sourceSize)
      return legacyLayout && normalized ? transposeBackrestSelection(normalized, legacyLayout) : normalized
    })
    .filter(Boolean)
    .filter((region) => {
      const signature = `${region.xStart}:${region.yStart}:${region.xEnd}:${region.yEnd}:${region.width}:${region.height}`
      if (seen.has(signature)) return false
      seen.add(signature)
      return true
    })
    .slice(0, 4)
}

function sliceSelectionData(data, region) {
  const result = []
  if (!Array.isArray(data) || !region) return null
  for (let y = region.yStart; y < region.yEnd; y++) {
    for (let x = region.xStart; x < region.xEnd; x++) {
      const value = data[y * region.width + x]
      result.push(Number.isFinite(value) ? value : null)
    }
  }
  return result
}

function getSelectionCountMap(selectOverride, keys, firstData) {
  const map = {}
  if (!selectOverride || typeof selectOverride !== 'object') return map
  keys.forEach((key) => {
    const data = firstData?.[key]?.arr || []
    map[key] = getExportSelectionRegions(selectOverride, key, data, firstData?.[key]).length
  })
  return map
}

function transposeExportGrid(grid, { width, height, reverseAxes }) {
  if (!grid) return null
  const count = width * height
  return Array.from({ length: count }, (_, index) => {
    const source = (index % height) * width + Math.floor(index / height)
    return grid[reverseAxes ? count - 1 - source : source]
  })
}

function writeExportMetrics(target, prefix, metrics, pressureGrid, rawGrid, size, region) {
  const write = (key, value) => { target[getExportKeyFieldId(prefix, key)] = value }
  write('max_pressure', metrics.max === null ? '' : formatExportDecimal(metrics.max / 10))
  write('max_pressure_coord', indexToCoord(metrics.maxIndex, size.width, region))
  write('avg_pressure', metrics.aver === null ? '' : formatExportDecimal(metrics.aver / 10))
  write('contact_area', metrics.area)
  write('pressure_data', pressureGrid?.some(Number.isFinite)
    ? JSON.stringify(pressureGrid.map(value => value === null ? null : Number(formatExportDecimal(value / 10))))
    : '')
  write('point_count', metrics.count)
  write('total_pressure_n', formatExportDecimal(metrics.total))
  write('real_data', rawGrid?.some(Number.isFinite) ? JSON.stringify(rawGrid) : '')
  if (!region) {
    write('matrix_width', size.width)
    write('matrix_height', size.height)
  }
}

// ─── CSV 导出 ────────────────────────────────────────────

/**
 * 单条记录导出为 CSV
 * 核心优化：每行只解析一次 JSON，消除内层循环中的重复 JSON.parse
 * 多矩阵系统（carY/endi）分别导出 back 和 sit 两个独立 CSV 文件
 */
function dbload(db, param, file, isPackaged, selectJson, customDownloadPath, dataPath, exportOptions = {}) {
  return new Promise((resolve, reject) => {
    dbAll(db, "SELECT * FROM matrix WHERE date=? ORDER BY timestamp ASC, rowid ASC", [param]).then(async (storedRows) => {
      const rows = prepareFullAlgorithmHistory(storedRows)
      if (!rows.length) {
        resolve({})
        return
      }

      const firstData = JSON.parse(rows[0].data)
      // 过滤掉无效 key（如 "null"、"undefined"）
      const keyArr = Object.keys(firstData).filter(k => k && k !== 'null' && k !== 'undefined' && Array.isArray(firstData[k]?.arr))

      // 预处理 selectJson
      let selectOverride = selectJson
      if (typeof selectOverride === 'string') {
        try { selectOverride = JSON.parse(selectOverride) } catch { selectOverride = null }
      }

      // 如果没有外部传入的 selectJson，从 remarks 表读取该批次的框选信息
      if (!selectOverride) {
        try {
          const remarkRow = await dbGet(db, 'SELECT select_json FROM remarks WHERE date = ?', [param])
          if (remarkRow && remarkRow.select_json) {
            try { selectOverride = JSON.parse(remarkRow.select_json) } catch { selectOverride = null }
          }
        } catch (e) {
          // remarks 表可能不存在，忽略错误
        }
      }
      const selectionCountMap = getSelectionCountMap(selectOverride, keyArr, firstData)
      const normalizedExportOptions = normalizeExportOptions(exportOptions)

      // 根据前几帧 timestamp 自动推算帧率
      let detectedHz = 12 // 默认帧率
      if (rows.length >= 2) {
        const sampleCount = Math.min(rows.length, 10)
        const totalMs = rows[sampleCount - 1].timestamp - rows[0].timestamp
        if (totalMs > 0) {
          detectedHz = Math.round((sampleCount - 1) * 1000 / totalMs)
          if (detectedHz < 1) detectedHz = 1
        }
      }

      // 合并导出：同一历史帧只写一行，靠背/坐垫分别落到同一行的中文字段组。
      const csvDataRows = []
      const remarkRow = await getRemark({ db, params: [param] })
      const aliasFromDb = remarkRow?.alias

      for (let i = 0; i < rows.length; i++) {
        const rowData = JSON.parse(rows[i].data)
        const elapsedMs = Number(rows[i].timestamp) - Number(rows[0].timestamp)
        const frameEntry = {
          timestamp: rows[i].timestamp,
          elapsed_seconds: Number.isFinite(elapsedMs)
            ? Math.max(0, elapsedMs / 1000).toFixed(3)
            : (i / detectedHz).toFixed(3),
        }
        let hasFrameMatrixData = false

        for (let j = 0; j < keyArr.length; j++) {
          const key = keyArr[j]
          const item = rowData[key]
          if (!item) continue
          if (!Array.isArray(item.arr)) continue

          const pointInfo = pointConfig[key]
          const pointArea = pointInfo ? pointInfo.pointWidthDistance * pointInfo.pointHeightDistance : null
          const pointAreaCm2 = pointInfo ? pointArea / 100 : 1
          const canonicalStats = getCanonicalMetricStats(key, item, pointAreaCm2)
          const processedItem = canonicalStats.processedItem
          const sourceSize = inferExportMatrixSize(key, processedItem.arr, processedItem)
          const legacyLayout = getLegacyBackrestLayout(key, processedItem)
          const size = legacyLayout ? { width: legacyLayout.height, height: legacyLayout.width } : sourceSize
          const toExportOrder = grid => legacyLayout ? transposeExportGrid(grid, legacyLayout) : grid
          const pressureGrid = processedItem.pressureDisplayAvailable === false
            ? null : toExportOrder(getExportGrid(processedItem, 'pressureArr'))
          const rawGrid = processedItem.rawDisplayAvailable === false
            ? null : toExportOrder(getExportGrid(processedItem, 'rawAdcArr'))
          const metrics = getExportMetricStats(canonicalStats, pressureGrid)
          metrics.area = metricOrNull(canonicalStats.effectiveArea)
          writeExportMetrics(frameEntry, key, metrics, pressureGrid, rawGrid, size)

          const regions = getExportSelectionRegions(selectOverride, key, processedItem.arr, processedItem, legacyLayout)
          regions.forEach((region, index) => {
            const width = region.xEnd - region.xStart
            const height = region.yEnd - region.yStart
            const selectedPressure = sliceSelectionData(pressureGrid, region)
            const selectedRaw = sliceSelectionData(rawGrid, region)
            const fullSurface = width === size.width && height === size.height
            let selectionMetrics = metrics
            if (!fullSurface) {
              selectionMetrics = { ...summarizeExportPressureGrid(selectedPressure), area: null, total: null }
              if (!canonicalStats.algorithmMetricsSource) {
                const pointAreas = sliceSelectionData(toExportOrder(canonicalStats.pointAreaValues), region)
                const forces = sliceSelectionData(toExportOrder(getExportGrid(processedItem, 'forceArr')), region)
                if (pointAreas?.every(Number.isFinite)) selectionMetrics.area = pointAreas.reduce((a, b) => a + b, 0)
                else if (selectionMetrics.count !== null) selectionMetrics.area = selectionMetrics.count * pointAreaCm2
                if (canonicalStats.forceDistributionAvailable && forces?.every(Number.isFinite)) {
                  selectionMetrics.total = forces.reduce((a, b) => a + b, 0)
                }
              }
            }
            writeExportMetrics(frameEntry, `${key}_selection_${index + 1}`, selectionMetrics,
              selectedPressure, selectedRaw, { width, height }, region)
          })
          hasFrameMatrixData = true
        }

        if (hasFrameMatrixData) {
          csvDataRows.push(frameEntry)
        }
      }

      const safeName = buildExportFileStem(param, aliasFromDb)

      let csvPath
      if (customDownloadPath) {
        csvPath = customDownloadPath
      } else if (isPackaged) {
        csvPath = dataPath || path.resolve('resources/data')
      } else {
        csvPath = __dirname + "/../data"
      }
      if (!fs.existsSync(csvPath)) {
        fs.mkdirSync(csvPath, { recursive: true })
      }

      // 写入单个 CSV 文件的辅助函数
      async function writeSingleCsv(filePath, headers, records) {
        const csvWriter = createCsvWriter({ path: filePath, header: headers })
        await csvWriter.writeRecords(records)
        // 确保 UTF-8 BOM
        const content = fs.readFileSync(filePath)
        const hasBom = content.length >= 3 && content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf
        if (!hasBom) {
          fs.writeFileSync(filePath, Buffer.concat([Buffer.from('\ufeff'), content]))
        }
        console.log('[DB] CSV export success:', filePath)
      }

      try {
        const csvBaseName = buildCsvBaseName(file)
        const fileExt = normalizedExportOptions.format === 'xlsx' ? 'xlsx' : 'csv'
        const exportFilePath = path.join(csvPath, `${csvBaseName}_${safeName}.${fileExt}`)
        const headers = filterExportHeaders(buildExportHeadersForKeys(keyArr, selectionCountMap, { language: normalizedExportOptions.language }), normalizedExportOptions.fields)
        const records = [...csvDataRows]
        if (normalizedExportOptions.format === 'xlsx') {
          await writeXlsxFile(exportFilePath, headers, records)
        } else {
          await writeSingleCsv(exportFilePath, headers, records)
        }
        resolve({ [param]: 'success', filePath: exportFilePath, filePaths: [exportFilePath], format: normalizedExportOptions.format })
      } catch (err) {
        console.error('[DB] data export failed:', err)
        reject(err)
      }
    }).catch(reject)
  })
}

function dbloadSafe(db, param, file, isPackaged, selectJson, customDownloadPath, dataPath, exportOptions = {}) {
  const writablePath = resolveWritableDownloadDir({
    customDownloadPath,
    dataPath,
    isPackaged
  })

  return dbload(db, param, file, isPackaged, selectJson, writablePath, dataPath, exportOptions)
}

/**
 * 构建 CSV 表头（保留中文表头）
 */
function buildCsvHeaders(keyArr, file) {
  const handArr = []
  for (let j = 0; j < keyArr.length; j++) {
    const key = keyArr[j]
    if (j === 0) {
      handArr.push({ id: "sec", title: "sec(s)" })
      handArr.push({ id: "time", title: "time" })
    }

    const res = key.replace(/endi/g, "car")
    handArr.push(
      { id: `${key}max`, title: `${res} ` + '\u539f\u59cb\u6700\u5927\u538b\u5f3a(Kpa)' },
      { id: `${key}maxCoord`, title: `${res} ` + '\u539f\u59cb\u6700\u5927\u538b\u5f3a\u5750\u6807' },
      { id: `${key}aver`, title: `${res} ` + '\u539f\u59cb\u5e73\u5747\u538b\u5f3a(Kpa)' },
      { id: `${key}pressureArea`, title: `${res} ` + '\u539f\u59cb\u53d7\u529b\u9762\u79ef(cm\u00b2)' },
      { id: `${key}realData`, title: `${res} ` + '\u539f\u59cb\u6570\u636e' },
      { id: `${key}selectMax`, title: `${res} ` + '\u6846\u9009\u533a\u57df1\u6700\u5927\u538b\u5f3a' },
      { id: `${key}selectMaxCoord`, title: `${res} ` + '\u6846\u9009\u533a\u57df1\u6700\u5927\u538b\u5f3a\u5750\u6807' },
      { id: `${key}selectAver`, title: `${res} ` + '\u6846\u9009\u533a\u57df1\u5e73\u5747\u538b\u5f3a' },
      { id: `${key}selectArea`, title: `${res} ` + '\u6846\u9009\u533a\u57df1\u53d7\u529b\u9762\u79ef' },
      { id: `${key}selectData`, title: `${res} ` + '\u6846\u9009\u533a\u57df1\u539f\u59cb\u6570\u636e' },
    )
    if (key === 'endi-back' || key === 'endi-sit') {
      handArr.push(
        { id: `${key}point`, title: `${res} Points` },
        { id: `${key}pressTotal`, title: `${res} Pressure Total (N)` },
      )
    }
  }
  return handArr
}

/**
 * 批量导出 CSV
 */
async function dbLoadCsv({ db, params, file, isPackaged, selectJson, customDownloadPath, dataPath, exportOptions }) {
  const promises = params.map((param) => dbloadSafe(db, param, file, isPackaged, selectJson, customDownloadPath, dataPath, exportOptions))
  const results = await Promise.all(promises)
  return results
}

// ─── 数据删除 ────────────────────────────────────────────

async function deleteDbData({ db, params }) {
  const promises = params.map(async (param) => {
    await dbRun(db, 'DELETE FROM matrix WHERE date = ?', [param])
    await dbRun(db, 'DELETE FROM remarks WHERE date = ?', [param]).catch(() => {})
    return { [param]: 'success' }
  })
  return Promise.all(promises)
}

// ─── 数据重命名 ──────────────────────────────────────────

async function changeDbName({ db, params }) {
  await dbRun(db, 'UPDATE matrix SET "date" = ? WHERE "date" = ?', params)
  await dbRun(db, 'UPDATE remarks SET "date" = ? WHERE "date" = ?', params).catch(() => {})
  return { success: true }
}

async function changeDbDataName({ db, params }) {
  await dbRun(db, 'UPDATE matrix SET "date" = ? WHERE "date" = ?', params)
  await dbRun(db, 'UPDATE remarks SET "date" = ? WHERE "date" = ?', params).catch(() => {})
  return { success: true }
}

// ─── 备注管理 ────────────────────────────────────────────

async function upsertRemark({ db, params }) {
  const { date, alias, remark, select } = params || {}
  const selectJsonStr = normalizeSelectJson(select)
  const now = Date.now()
  const sql = `
    INSERT INTO remarks (date, alias, remark, select_json, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(date) DO UPDATE SET
      alias = COALESCE(excluded.alias, remarks.alias),
      remark = COALESCE(excluded.remark, remarks.remark),
      select_json = COALESCE(excluded.select_json, remarks.select_json),
      updated_at = excluded.updated_at
  `
  await dbRun(db, sql, [date, alias ?? null, remark ?? null, selectJsonStr, now])
  return { date, alias, remark, select: selectJsonStr, updated_at: now }
}

async function getRemark({ db, params }) {
  return dbGet(db, 'SELECT date, alias, remark, select_json as "select", updated_at FROM remarks WHERE date = ?', params)
}

async function deleteRemarkByDate({ db, params }) {
  await dbRun(db, 'DELETE FROM remarks WHERE date = ?', params)
  return { success: true }
}

// ─── 框选模板管理 ────────────────────────────────────────

function normalizeSelectionTemplateRow(row) {
  if (!row) return null
  try {
    const template = JSON.parse(row.template_json || '{}')
    return {
      ...template,
      templateId: template.templateId || row.template_id,
      templateName: template.templateName || row.template_name,
      deviceType: template.deviceType || row.device_type,
      displayType: template.displayType || row.display_type,
      matrixWidth: template.matrixWidth ?? row.matrix_width,
      matrixHeight: template.matrixHeight ?? row.matrix_height,
      createdAt: template.createdAt || row.created_at,
      updatedAt: template.updatedAt || row.updated_at,
    }
  } catch {
    return null
  }
}

async function listSelectionTemplates({ db }) {
  await ensureSelectionTemplatesTable(db)
  const rows = await dbAll(
    db,
    `SELECT template_id, template_name, device_type, display_type, matrix_width, matrix_height, template_json, created_at, updated_at
     FROM selection_templates
     ORDER BY updated_at DESC, created_at DESC`
  )
  return rows.map(normalizeSelectionTemplateRow).filter(Boolean)
}

async function replaceSelectionTemplates({ db, templates }) {
  await ensureSelectionTemplatesTable(db)
  const safeTemplates = Array.isArray(templates) ? templates.filter(Boolean) : []
  const now = Date.now()

  await dbRun(db, 'BEGIN TRANSACTION')
  try {
    await dbRun(db, 'DELETE FROM selection_templates')
    for (const template of safeTemplates) {
      const templateId = String(template.templateId || template.id || `selection-template-${now}`).trim()
      const templateName = String(template.templateName || template.name || '').trim()
      if (!templateId || !templateName) continue
      const createdAt = Number(template.createdAt) || now
      const updatedAt = Number(template.updatedAt) || createdAt
      const matrixWidth = Number(template.matrixWidth)
      const matrixHeight = Number(template.matrixHeight)
      const normalized = {
        ...template,
        templateId,
        templateName,
        createdAt,
        updatedAt,
      }
      await dbRun(
        db,
        `INSERT INTO selection_templates
          (template_id, template_name, device_type, display_type, matrix_width, matrix_height, template_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          templateId,
          templateName,
          normalized.deviceType || null,
          normalized.displayType || null,
          Number.isFinite(matrixWidth) ? matrixWidth : null,
          Number.isFinite(matrixHeight) ? matrixHeight : null,
          JSON.stringify(normalized),
          createdAt,
          updatedAt,
        ]
      )
    }
    await dbRun(db, 'COMMIT')
  } catch (err) {
    await dbRun(db, 'ROLLBACK').catch(() => {})
    throw err
  }

  return listSelectionTemplates({ db })
}

// ─── CSV 读取 ────────────────────────────────────────────

function normalizeCsvHeader(header) {
  return String(header ?? '').replace(/^\uFEFF/, '').trim()
}

function isSpreadsheetImportFile(file) {
  return /\.(xlsx|xls)$/i.test(String(file || ''))
}

function normalizeImportedRow(row = {}, file = '') {
  const normalized = {}
  Object.entries(row || {}).forEach(([key, value]) => {
    const header = normalizeCsvHeader(key)
    if (header) normalized[header] = value
  })
  return { ...normalized, file }
}

function readXlsxRows(file) {
  const workbook = XLSX.readFile(file, { cellDates: false })
  const sheetName = workbook.SheetNames[0]
  if (!sheetName) return []
  const worksheet = workbook.Sheets[sheetName]
  return XLSX.utils.sheet_to_json(worksheet, { defval: '', raw: true })
    .map((row) => normalizeImportedRow(row, file))
}

function isEmptyCsvValue(value) {
  return value === undefined || value === null || String(value).trim() === ''
}

// 压强/压力模式导出的数据列带单位后缀（如「坐垫压强数据(kPa)」「坐垫压力数据(N)」），
// 表头判定与前缀提取都必须先剥掉单位，否则自家导出的文件反过来导入会被判为缺少必需表头。
const CSV_UNIT_SUFFIX_PATTERN = /[（(]\s*(?:kpa|n|cm²|cm2|n\s*\/\s*cm(?:²|2|\^2))\s*[）)]\s*$/i
const CSV_CALIBRATED_PRESSURE_PATTERN = /压强数据[（(]\s*n\s*\/\s*cm(?:²|2|\^2)\s*[）)]$/i
const CSV_METRIC_WORD_PATTERN = /(?:原始\s*ADC|压强|压力|pressure|force)\s*$/i

function stripCsvUnitSuffix(header) {
  return String(header ?? '').replace(CSV_UNIT_SUFFIX_PATTERN, '').trim()
}

function isOriginalDataColumn(header) {
  const normalized = normalizeCsvHeader(header)
  if (!normalized) return false
  if (/select\s*Data$/i.test(normalized) || /selectData$/i.test(normalized) || normalized.includes('框选')) return false
  const base = stripCsvUnitSuffix(normalized)
  return base === '数据' || /数据$/.test(base) || /realData$/i.test(base) || /\sData$/i.test(base) || /原始数据$/.test(base)
}

function getMetricPrefix(realDataHeader) {
  const normalized = stripCsvUnitSuffix(normalizeCsvHeader(realDataHeader))
  if (normalized === '数据') return ''
  if (/realData$/i.test(normalized)) {
    return normalized.replace(/realData$/i, '')
  }
  if (/\sData$/i.test(normalized)) {
    return normalized.replace(/\sData$/i, '').trim()
  }
  if (/数据$/.test(normalized)) {
    // 「坐垫压强数据」去掉「数据」后还剩计量词「压强」，一并去掉才是真正的传感面标签「坐垫」
    return normalized.replace(/\s*数据$/, '').replace(CSV_METRIC_WORD_PATTERN, '').trim()
  }
  return normalized.replace(/\s*原始数据$/, '').trim()
}

function isCalibratedExportColumn(headers, header) {
  if (CSV_CALIBRATED_PRESSURE_PATTERN.test(header)) return true
  if (!/原始\s*ADC数据$/i.test(header)) return false
  const prefix = getMetricPrefix(header)
  return headers.includes(`${prefix}矩阵宽度`) && headers.includes(`${prefix}矩阵高度`)
}

function hasImportMetricHeaders(headers, realDataHeader) {
  const normalizedHeaders = headers.map(normalizeCsvHeader)
  if (isCalibratedExportColumn(normalizedHeaders, realDataHeader)) return true
  const prefix = getMetricPrefix(realDataHeader)
  if (/原始\s*ADC数据/i.test(realDataHeader)) {
    return [`${prefix}总压力(N)`, `${prefix}受力面积(cm²)`, `${prefix}换算压强(kPa)`]
      .every((header) => normalizedHeaders.includes(header))
  }
  if (!prefix) {
    return normalizedHeaders.includes('数据') && [
      '最大压强(kPa)',
      '最大压强坐标',
      '平均压强(kPa)',
      '受力面积(cm²)',
    ].every((header) => normalizedHeaders.includes(header))
  }

  if (/realData$/i.test(realDataHeader)) {
    return [
      `${prefix}max`,
      `${prefix}maxCoord`,
      `${prefix}aver`,
      `${prefix}pressureArea`,
    ].every((header) => normalizedHeaders.includes(header))
  }

  if (/\sData$/i.test(realDataHeader)) {
    return [
      (header) => header.startsWith(`${prefix} `) && /Max/i.test(header),
      (header) => header.startsWith(`${prefix} `) && /Aver/i.test(header),
      (header) => header.startsWith(`${prefix} `) && /Area/i.test(header),
    ].every((tester) => normalizedHeaders.some(tester))
  }

  const hasPrefix = (header) => header.startsWith(`${prefix} `) || header.startsWith(prefix)
  const matches = (tester) => normalizedHeaders.some((header) => hasPrefix(header) && tester(header))
  return [
    (header) => /最大|Max/i.test(header),
    (header) => /平均|Aver/i.test(header),
    (header) => /面积|Area/i.test(header),
  ].every(matches)
}
function parseMatrixCsvValue(value) {
  if (Array.isArray(value)) {
    return value
  }

  const text = String(value ?? '').trim()
  if (!text || !text.startsWith('[') || !text.endsWith(']')) {
    return null
  }

  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : null
  } catch (err) {
    return null
  }
}

function isNumericMatrixValue(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value)
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return Number.isFinite(Number(value))
  }
  return false
}

function isValidMatrixCsvValue(value) {
  const matrix = parseMatrixCsvValue(value)
  if (!matrix || !validImportMatrixLengths.has(matrix.length)) {
    return false
  }
  return matrix.every(isNumericMatrixValue)
}

function analyzeImportHeaders(headers) {
  const normalizedHeaders = headers.map(normalizeCsvHeader).filter(Boolean)
  const secHeader = normalizedHeaders.find((header) => header === 'sec(s)' || header === 'sec')
  const timeHeader = normalizedHeaders.find((header) => header === 'time' || header === '时间' || header === 'timestamp' || header === '时间戳')
  const realDataColumns = normalizedHeaders
    .filter(isOriginalDataColumn)
    .filter((header) => hasImportMetricHeaders(normalizedHeaders, header))

  if (!timeHeader || !realDataColumns.length) {
    return { valid: false, reason: 'missing required headers' }
  }

  return { valid: true, secHeader, timeHeader, realDataColumns }
}

async function validateImportedCsv(file) {
  if (isSpreadsheetImportFile(file)) {
    try {
      const rows = readXlsxRows(file)
      const headers = Object.keys(rows[0] || {}).filter((header) => header !== 'file')
      const headerInfo = analyzeImportHeaders(headers)
      if (!headerInfo.valid) {
        return { valid: false, message: CSV_IMPORT_INVALID_MESSAGE, reason: headerInfo.reason || 'missing headers', rowCount: 0 }
      }

      let dataRowCount = 0
      for (const row of rows) {
        if (isSelectionImportRow(row)) {
          continue
        }
        const filledDataColumns = headerInfo.realDataColumns.filter((header) => !isEmptyCsvValue(row[header]))
        if (!filledDataColumns.length) {
          const hasNonRemarkValue = Object.entries(row).some(([key, value]) => key !== 'remark' && key !== '备注' && key !== 'file' && !isEmptyCsvValue(value))
          if (hasNonRemarkValue) {
            return { valid: false, message: CSV_IMPORT_INVALID_MESSAGE, reason: 'missing matrix data', rowCount: dataRowCount }
          }
          continue
        }

        if (headerInfo.secHeader && (isEmptyCsvValue(row[headerInfo.secHeader]) || !Number.isFinite(Number(row[headerInfo.secHeader])))) {
          return { valid: false, message: CSV_IMPORT_INVALID_MESSAGE, reason: 'invalid sec value', rowCount: dataRowCount }
        }

        if (isEmptyCsvValue(row[headerInfo.timeHeader])) {
          return { valid: false, message: CSV_IMPORT_INVALID_MESSAGE, reason: 'invalid time value', rowCount: dataRowCount }
        }

        const allColumnsValid = filledDataColumns.every((header) => isValidMatrixCsvValue(row[header]))
        if (!allColumnsValid) {
          return { valid: false, message: CSV_IMPORT_INVALID_MESSAGE, reason: 'invalid matrix data', rowCount: dataRowCount }
        }
        dataRowCount += 1
      }

      if (!dataRowCount) {
        return { valid: false, message: CSV_IMPORT_INVALID_MESSAGE, reason: 'missing data rows', rowCount: 0 }
      }
      return { valid: true, message: 'success', reason: '', rowCount: dataRowCount }
    } catch (err) {
      return { valid: false, message: CSV_IMPORT_INVALID_MESSAGE, reason: err.message, rowCount: 0 }
    }
  }

  return new Promise((resolve) => {
    let settled = false
    let headerInfo = null
    let dataRowCount = 0

    const settle = (valid, reason = '') => {
      if (settled) return
      settled = true
      resolve({
        valid,
        message: valid ? 'success' : CSV_IMPORT_INVALID_MESSAGE,
        reason,
        rowCount: dataRowCount,
      })
    }

    const fail = (reason, stream) => {
      if (settled) return
      if (stream && !stream.destroyed) {
        stream.destroy()
      }
      settle(false, reason)
    }

    const input = fs.createReadStream(file)
    const parser = csv({ mapHeaders: ({ header }) => normalizeCsvHeader(header) })

    input.on('error', (err) => settle(false, err.message))
    parser.on('error', (err) => settle(false, err.message))

    parser.on('headers', (headers) => {
      headerInfo = analyzeImportHeaders(headers)
      if (!headerInfo.valid) {
        fail(headerInfo.reason, input)
      }
    })

    parser.on('data', (row) => {
      if (settled || !headerInfo?.valid) return
      if (isSelectionImportRow(row)) return

      const filledDataColumns = headerInfo.realDataColumns.filter((header) => !isEmptyCsvValue(row[header]))
      if (!filledDataColumns.length) {
        const hasNonRemarkValue = Object.entries(row).some(([key, value]) => key !== 'remark' && !isEmptyCsvValue(value))
        if (hasNonRemarkValue) {
          fail('missing matrix data', input)
        }
        return
      }

      if (headerInfo.secHeader && (isEmptyCsvValue(row[headerInfo.secHeader]) || !Number.isFinite(Number(row[headerInfo.secHeader])))) {
        fail('invalid sec value', input)
        return
      }

      if (isEmptyCsvValue(row[headerInfo.timeHeader])) {
        fail('invalid time value', input)
        return
      }

      const allColumnsValid = filledDataColumns.every((header) => isValidMatrixCsvValue(row[header]))
      if (!allColumnsValid) {
        fail('invalid matrix data', input)
        return
      }

      dataRowCount += 1
    })

    parser.on('end', () => {
      if (settled) return
      if (!headerInfo?.valid) {
        settle(false, headerInfo?.reason || 'missing headers')
        return
      }
      if (!dataRowCount) {
        settle(false, 'missing data rows')
        return
      }
      settle(true)
    })

    input.pipe(parser)
  })
}

async function getCsvData(file) {
  if (isSpreadsheetImportFile(file)) {
    return readXlsxRows(file)
  }

  const results = []
  return new Promise((resolve, reject) => {
    fs.createReadStream(file)
      .on("error", reject)
      .pipe(csv({ mapHeaders: ({ header }) => normalizeCsvHeader(header) }))
      .on("error", reject)
      .on("data", (data) => results.push({ ...data, file }))
      .on("end", () => resolve(results))
  })
}

// ─── 导出 ────────────────────────────────────────────────

function normalizeCsvMatrixKey(value) {
  const text = normalizeCsvHeader(value)
  if (!text) return ''
  if (text === '数据') return ''
  const normalized = text
    .replace(/\s*原始数据$/, '')
    .replace(/\s*数据$/, '')
    .replace(/realData$/i, '')
    .replace(/\sData$/i, '')
    .trim()
  const lower = normalized.toLowerCase()
  if (lower === 'back') return 'endi-back'
  if (lower === 'sit') return 'endi-sit'
  if (lower.endsWith('-back') || lower.endsWith('-sit')) return normalized
  if (normalized.includes('靠背')) return 'endi-back'
  if (normalized.includes('坐垫')) return 'endi-sit'
  return normalized
}

function getImportCell(row, names = []) {
  for (const name of names) {
    if (row[name] !== undefined) return row[name]
  }
  return ''
}

function getImportDataTarget(row = {}) {
  return normalizeCsvHeader(row.data_target || row.dataTarget || row['数据对象'] || row['数据来源'])
}

function isSelectionImportRow(row = {}) {
  return /框选|selection/i.test(getImportDataTarget(row))
}

function getImportMetricModeFromHeader(header) {
  const value = normalizeCsvHeader(header).toLowerCase()
  if (value.includes('原始adc')) return 'adc'
  if ((value.includes('压强') && value.includes('kpa')) || /pressure.*kpa/.test(value)) return 'pressure'
  if ((value.includes('压力') && /\(n\)|（n）/.test(value)) || value.includes('force')) return 'force'
  return ''
}

function getImportDeviceMac(row = {}, matrixKey = '') {
  const text = String(matrixKey || '').toLowerCase()
  if (text.includes('back')) {
    return row.back_device_mac || row.backDeviceMac || row['靠背MAC'] || row['靠背mac'] || ''
  }
  if (text.includes('sit')) {
    return row.sit_device_mac || row.sitDeviceMac || row['座椅MAC'] || row['座椅mac'] || row['坐垫MAC'] || row['坐垫mac'] || ''
  }
  return row.device_mac || row.deviceMac || row['设备MAC'] || ''
}

function inferImportMatrixKey(arr = []) {
  const length = Array.isArray(arr) ? arr.length : 0
  const exact = Object.entries(pointConfig).find(([, config]) => config.width * config.height === length)
  if (exact) return exact[0]
  if (length === 4096) return 'endi-sit'
  return 'endi-sit'
}

function isScientificTimestamp(value) {
  return /^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(normalizeCsvHeader(value))
}

function resolveImportMatrixKey(preferredKey, arr, frameData = {}) {
  const inferredKey = inferImportMatrixKey(arr)
  const normalizedKey = normalizeCsvMatrixKey(preferredKey) || inferredKey
  const key = normalizedKey && pointConfig[normalizedKey] ? normalizedKey : inferredKey
  if (!frameData[key]) return key
  if (inferredKey && inferredKey !== key && !frameData[inferredKey]) return inferredKey
  return ''
}

function getCsvRowMatrixEntries(row) {
  const entries = []
  const calibrated = new Map()
  if (isSelectionImportRow(row)) return entries
  const fallbackKey = normalizeCsvMatrixKey(row.matrix_key || row.device_type || row['矩阵标识'] || row['设备类型'] || getImportDataTarget(row))

  if (!isEmptyCsvValue(row.real_data)) {
    const arr = parseMatrixCsvValue(row.real_data)
    if (arr && fallbackKey) {
      entries.push({ key: fallbackKey, arr, metricMode: '' })
    }
  }

  const headers = Object.keys(row || {})
  headers.forEach((header) => {
    if (!isOriginalDataColumn(header) || isEmptyCsvValue(row[header])) return
    const arr = parseMatrixCsvValue(row[header])
    if (!arr) return
    if (isCalibratedExportColumn(headers, header)) {
      const prefix = getMetricPrefix(header)
      const entry = calibrated.get(prefix) || { key: normalizeCsvMatrixKey(prefix), prefix }
      const field = CSV_CALIBRATED_PRESSURE_PATTERN.test(header) ? 'calibratedPressure' : 'rawAdc'
      entry[field] = arr
      calibrated.set(prefix, entry)
      return
    }
    const key = fallbackKey || normalizeCsvMatrixKey(header) || inferImportMatrixKey(arr)
    if (!key || entries.some((entry) => entry.key === key)) return
    entries.push({ key, arr, metricMode: getImportMetricModeFromHeader(header) })
  })

  for (const entry of calibrated.values()) {
    const arr = entry.rawAdc || entry.calibratedPressure
    if (arr.length === 1024 && /^endi-(back|sit)$/.test(entry.key)) entry.key = entry.key.replace('endi-', 'car-')
    entries.push({ ...entry, arr, metricMode: 'calibrated-export' })
  }
  return entries
}

function buildCalibratedImportItem(row, key, entry) {
  const count = entry.arr.length
  const shape = inferExportMatrixSize(key, entry.arr)
  const widthValue = Number(row[`${entry.prefix}矩阵宽度`])
  const heightValue = Number(row[`${entry.prefix}矩阵高度`])
  const hasShape = Number.isInteger(widthValue) && Number.isInteger(heightValue)
    && widthValue > 0 && heightValue > 0 && widthValue * heightValue === count
  const width = hasShape ? widthValue : key === 'endi-back' ? 64 : shape.width
  const height = hasShape ? heightValue : key === 'endi-back' ? 50 : shape.height
  const missing = Array(count).fill(null)
  const isGrid = values => Array.isArray(values) && values.length === count
    && values.every(value => isNumericMatrixValue(value) && Number(value) >= 0)
  const rawDisplayAvailable = isGrid(entry.rawAdc)
  const pressureDisplayAvailable = isGrid(entry.calibratedPressure)
  const raw = rawDisplayAvailable ? entry.rawAdc.map(Number) : missing.slice()
  const pressureArr = pressureDisplayAvailable ? entry.calibratedPressure.map(value => Number(value) * 10) : missing.slice()
  const grid = summarizeExportPressureGrid(pressureDisplayAvailable ? pressureArr : null)
  const read = field => isNumericMatrixValue(row[`${entry.prefix}${field}`])
    ? metricOrNull(row[`${entry.prefix}${field}`]) : null
  const asKPa = value => value === null ? null : value * 10
  const forceN = read('压力总和(N)')
  const areaCm2 = read('受力面积(cm²)')
  const avgPressureKPa = asKPa(read('平均压强(N/cm²)')) ?? grid.aver
  const maxPressureKPa = asKPa(read('最大压强(N/cm²)')) ?? grid.max
  const pointPressureCount = read('有效点数') ?? grid.count
  const pressureMetrics = { avgPressureKPa, maxPressureKPa, pointPressureCount }
  const hasPhysicalData = [forceN, areaCm2, avgPressureKPa, maxPressureKPa, pointPressureCount].some(Number.isFinite)
  const rotation = key === 'endi-back' && width === 50 ? 0 : 3

  return {
    arr: raw.slice(), rawAdcArr: raw, rawDisplayAvailable,
    rawDisplaySource: 'csv-declared-raw-adc',
    pressureArr, pressureDisplayAvailable,
    pressureDisplayReason: pressureDisplayAvailable ? null : 'historical_point_pressure_not_recorded',
    pressureDisplaySource: 'calibration-point-pressure',
    pressureDisplayOrientation: FULL_RAW_DISPLAY_ORIENTATION, pressureUnit: 'kPa',
    forceArr: missing.slice(), pointAreaArr: missing.slice(), forceDistributionAvailable: false,
    calibrationValidMask: pressureArr.map(value => value > 0 ? 1 : 0),
    matrixMeta: { matrix_key: key, width, height, point_count: count },
    deviceMac: getImportDeviceMac(row, key), deviceType: key,
    algorithmMetrics: {
      contract: FULL_ALGORITHM_CONTRACT, version: 'unknown',
      status: hasPhysicalData ? 'complete' : 'unavailable',
      source: 'csv-saved-force-area', pressureMethod: 'force-over-area', displayRotation: rotation,
      forceMetrics: { forceN }, areaMetrics: { areaCm2 }, pressureMetrics,
      summary: {
        forceN, areaCm2, pressureMethod: 'force-over-area',
        averagePressureKPa: forceN !== null && areaCm2 > 0 ? 10 * forceN / areaCm2 : null,
        ...getPressureChartMetrics(pressureMetrics),
      },
    },
    processing: {
      version: FULL_PROCESSING_VERSION, adcPreprocessing: FULL_ADC_PREPROCESSING, pressureDistribution: FULL_DISTRIBUTION,
      formulaFile: null, formulaProfile: null, algorithmVersion: 'unknown', algorithmContract: FULL_ALGORITHM_CONTRACT,
      rawDisplayOrientation: FULL_RAW_DISPLAY_ORIENTATION, pressureMethod: 'force-over-area', importedMetric: true,
      algorithmOptions: { rotation },
    },
  }
}

function getCsvFrameGroupKey(row, rowIndex) {
  const frameIndex = normalizeCsvHeader(row.frame_index)
  if (frameIndex) return `frame:${frameIndex}`
  const timestampValue = getImportCell(row, ['timestamp', '时间戳'])
  if (isScientificTimestamp(timestampValue)) return `row:${rowIndex}`
  const timestamp = normalizeCsvHeader(timestampValue)
  if (timestamp) return `timestamp:${timestamp}`
  return `row:${rowIndex}`
}

function getCsvFrameTimestamp(row, rowIndex) {
  const timestampValue = getImportCell(row, ['timestamp', '时间戳'])
  const rawTimestamp = Number(timestampValue)
  if (Number.isFinite(rawTimestamp)) return rawTimestamp

  const parsedTime = Date.parse(getImportCell(row, ['time', '时间']))
  if (Number.isFinite(parsedTime)) return parsedTime + rowIndex

  return Date.now() + rowIndex
}

function buildCsvPlaybackData(csvRows) {
  const groups = new Map()

  csvRows.forEach((row, rowIndex) => {
    const entries = getCsvRowMatrixEntries(row)
    if (!entries.length) return

    const groupKey = getCsvFrameGroupKey(row, rowIndex)
    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        frameIndex: Number(row.frame_index),
        timestamp: getCsvFrameTimestamp(row, rowIndex),
        data: {},
      })
    }

    const frame = groups.get(groupKey)
    entries.forEach((entry) => {
      const { key, arr, metricMode } = entry
      const numericArr = arr.map((value) => Number(value))
      const matrixKey = resolveImportMatrixKey(key, numericArr, frame.data)
      if (!matrixKey) return
      if (metricMode === 'calibrated-export') {
        frame.data[matrixKey] = buildCalibratedImportItem(row, matrixKey, entry)
        return
      }
      const matrixSize = inferExportMatrixSize(matrixKey, numericArr)
      const matrixItem = {
        arr: numericArr,
        matrixMeta: {
          matrix_key: matrixKey,
          width: Number(row.matrix_width) || matrixSize.width,
          height: Number(row.matrix_height) || matrixSize.height,
          point_count: numericArr.length,
        },
        dataDirection: normalizeExportDirection({
          left: row.data_direction_left === '' ? undefined : row.data_direction_left !== 'false',
          up: row.data_direction_up === '' ? undefined : row.data_direction_up !== 'false',
          rotateDegree: row.rotate_degree,
          data_direction: row.data_direction,
        }),
        deviceMac: getImportDeviceMac(row, matrixKey),
        deviceType: matrixKey,
        pressureUnit: row.pressure_unit || PRESSURE_UNIT,
      }
      if (metricMode === 'adc') {
        // This file carries saved global force/area and an ADC image, not native
        // wire ADC. Restore those declared values without recalibrating pixels.
        const prefix = matrixKey.includes('back') ? '靠背' : '坐垫'
        const saved = (names) => {
          const value = getImportCell(row, names)
          return isEmptyCsvValue(value) ? null : metricOrNull(value)
        }
        const forceN = saved([`${prefix}总压力(N)`, 'total_pressure_n'])
        const areaCm2 = saved([`${prefix}受力面积(cm²)`, 'contact_area'])
        const pressureKPa = forceN !== null && areaCm2 !== null && areaCm2 > 0 ? 10 * forceN / areaCm2 : null
        const missing = numericArr.map(() => null)
        const width = Number(row.matrix_width) || (matrixKey === 'endi-back' ? 64 : matrixSize.width)
        const height = Number(row.matrix_height) || (matrixKey === 'endi-back' ? 50 : matrixSize.height)
        Object.assign(matrixItem, {
          rawAdcArr: numericArr.slice(), rawDisplayAvailable: true,
          rawDisplaySource: 'csv-declared-raw-adc', forceDistributionAvailable: false,
          pressureArr: missing.slice(), forceArr: missing.slice(), pointAreaArr: missing.slice(),
          calibrationValidMask: numericArr.map((value) => value > 0 ? 1 : 0),
          matrixMeta: { matrix_key: matrixKey, width, height, point_count: numericArr.length },
          algorithmMetrics: {
            contract: FULL_ALGORITHM_CONTRACT, version: 'unknown',
            status: forceN !== null && areaCm2 !== null ? 'complete' : 'unavailable',
            source: 'csv-saved-force-area', pressureMethod: 'force-over-area',
            forceMetrics: { forceN }, areaMetrics: { areaCm2 }, pressureMetrics: null,
            summary: { forceN, areaCm2, averagePressureKPa: pressureKPa, pressureMethod: 'force-over-area',
              maxPressureKPa: null, maximumPressureDisplayKPa: null, activePointCount: null, forceMaxN: null, forceAverageN: null },
          },
          processing: {
            version: FULL_PROCESSING_VERSION, adcPreprocessing: FULL_ADC_PREPROCESSING, pressureDistribution: FULL_DISTRIBUTION,
            // A scalar/ADC CSV has no calibration module identity. Preserve
            // declared measurements without claiming the installed algorithm.
            formulaFile: null, formulaProfile: null, algorithmVersion: 'unknown',
            algorithmContract: FULL_ALGORITHM_CONTRACT,
            // CSV ADC is already in its declared display/export coordinates.
            rawDisplayOrientation: FULL_RAW_DISPLAY_ORIENTATION,
            pressureMethod: 'force-over-area', importedMetric: true, visualizationSource: 'csv-declared-raw-adc',
            algorithmOptions: { rotation: 3 },
          },
        })
      } else if (metricMode) {
        const pointInfo = pointConfig[matrixKey]
        const pointAreaCm2 = pointInfo
          ? pointInfo.pointWidthDistance * pointInfo.pointHeightDistance / 100
          : 1
        const forceScale = pointAreaCm2 * 0.1
        const metricValues = numericArr.map((value) => Number((Math.max(0, value || 0)).toFixed(1)))
        matrixItem.arr = new Array(metricValues.length).fill(0)
        matrixItem.pressureArr = metricMode === 'pressure'
          ? metricValues
          : metricValues.map((value) => Number((forceScale > 0 ? value / forceScale : 0).toFixed(1)))
        matrixItem.forceArr = metricMode === 'force'
          ? metricValues
          : metricValues.map((value) => Number((value * forceScale).toFixed(1)))
        matrixItem.processing = {
          version: PROCESSING_VERSION,
          importedMetric: true,
          metricMode,
          temporal: false,
          outputDigits: 1,
        }
      }
      frame.data[matrixKey] = matrixItem
    })
  })

  const storedRows = Array.from(groups.values())
    .filter((frame) => Object.keys(frame.data).length)
    .sort((a, b) => {
      const aIndex = Number.isFinite(a.frameIndex) ? a.frameIndex : Number.MAX_SAFE_INTEGER
      const bIndex = Number.isFinite(b.frameIndex) ? b.frameIndex : Number.MAX_SAFE_INTEGER
      if (aIndex !== bIndex) return aIndex - bIndex
      return a.timestamp - b.timestamp
    })
    .map((frame) => ({
      data: JSON.stringify(frame.data),
      timestamp: frame.timestamp,
      date: 'csv-import',
      select: '{}',
    }))

  const rows = prepareFullAlgorithmHistory(storedRows)

  if (!rows.length) {
    return {
      length: 0,
      pressArr: {},
      areaArr: {},
      pressureArr: {},
      algorithmPressureArr: {},
      forceArr: {},
      pressureAreaArr: {},
      forceAreaArr: {},
      rows: [],
    }
  }

  const firstData = JSON.parse(rows[0].data)
  const keyArr = Object.keys(firstData).filter(Boolean)
  const bucketSize = Math.max(1, Math.ceil(rows.length / PLAYBACK_CHART_TARGET_POINTS))
  const pressureArr = {}
  const algorithmPressureArr = {}
  const forceArr = {}
  const pressureAreaArr = {}
  const forceAreaArr = {}
  const pressureBucket = {}
  const algorithmPressureBucket = {}
  const forceBucket = {}
  const pressureAreaBucket = {}
  const forceAreaBucket = {}
  const bucketCount = {}
  const forceAreaKeys = new Set()

  keyArr.forEach((key) => {
    pressureArr[key] = []
    algorithmPressureArr[key] = []
    forceArr[key] = []
    pressureAreaArr[key] = []
    forceAreaArr[key] = []
    pressureBucket[key] = 0
    algorithmPressureBucket[key] = 0
    forceBucket[key] = 0
    pressureAreaBucket[key] = 0
    forceAreaBucket[key] = 0
    bucketCount[key] = 0
  })

  rows.forEach((row) => {
    const dataObj = JSON.parse(row.data)
    keyArr.forEach((key) => {
      const item = dataObj[key] || {}
      const pointInfo = pointConfig[key]
      const pointAreaCm2 = pointInfo
        ? pointInfo.pointWidthDistance * pointInfo.pointHeightDistance / 100
        : 1
      const metricStats = getCanonicalMetricStats(key, item, pointAreaCm2)
      if (metricStats.pressureMethod === 'force-over-area') forceAreaKeys.add(key)

      pressureBucket[key] = accumulateMetric(pressureBucket[key], metricStats.pressureTotal)
      algorithmPressureBucket[key] = accumulateMetric(algorithmPressureBucket[key], getAlgorithmAveragePressure(item))
      forceBucket[key] = accumulateMetric(forceBucket[key], metricStats.forceTotal)
      pressureAreaBucket[key] = accumulateMetric(pressureAreaBucket[key], metricStats.pressureEffectiveArea)
      forceAreaBucket[key] = accumulateMetric(forceAreaBucket[key], metricStats.forceEffectiveArea)
      bucketCount[key] += 1

      if (bucketCount[key] >= bucketSize) {
        pressureArr[key].push(pressureBucketAverage(pressureBucket[key], forceBucket[key], pressureAreaBucket[key], bucketCount[key], forceAreaKeys.has(key)))
        algorithmPressureArr[key].push(averageMetric(algorithmPressureBucket[key], bucketCount[key]))
        forceArr[key].push(averageMetric(forceBucket[key], bucketCount[key]))
        pressureAreaArr[key].push(averageMetric(pressureAreaBucket[key], bucketCount[key]))
        forceAreaArr[key].push(averageMetric(forceAreaBucket[key], bucketCount[key]))
        pressureBucket[key] = 0
        algorithmPressureBucket[key] = 0
        forceBucket[key] = 0
        pressureAreaBucket[key] = 0
        forceAreaBucket[key] = 0
        bucketCount[key] = 0
      }
    })
  })

  keyArr.forEach((key) => {
    if (bucketCount[key] > 0) {
      pressureArr[key].push(pressureBucketAverage(pressureBucket[key], forceBucket[key], pressureAreaBucket[key], bucketCount[key], forceAreaKeys.has(key)))
      algorithmPressureArr[key].push(averageMetric(algorithmPressureBucket[key], bucketCount[key]))
      forceArr[key].push(averageMetric(forceBucket[key], bucketCount[key]))
      pressureAreaArr[key].push(averageMetric(pressureAreaBucket[key], bucketCount[key]))
      forceAreaArr[key].push(averageMetric(forceAreaBucket[key], bucketCount[key]))
    }
  })

  return {
    length: rows.length,
    pressArr: forceArr,
    areaArr: forceAreaArr,
    areaUnit: 'cm2',
    pressureArr,
    algorithmPressureArr,
    forceArr,
    pressureAreaArr,
    forceAreaArr,
    rows,
  }
}

module.exports = {
  openDb,
  dbGet,
  dbRun,
  getCanonicalMetricStats,
  getExportMetricStats,
  initDb,
  closeDb,
  dbLoadCsv,
  getExportFieldOptions,
  ensureWritableDir,
  deleteDbData,
  dbGetData,
  getCsvData,
  buildCsvPlaybackData,
  changeDbDataName,
  changeDbName,
  upsertRemark,
  getRemark,
  deleteRemarkByDate,
  listSelectionTemplates,
  replaceSelectionTemplates,
  resolveWritableDownloadDir,
  validateImportedCsv,
}
