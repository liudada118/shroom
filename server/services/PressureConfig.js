const fs = require('fs')
const path = require('path')
const { state } = require('../state')
const {
  CALIBRATION_FILE_PREFIX, DEFAULT_CALIBRATION_FILE, DEFAULT_CALIBRATION_PROFILE,
  getCalibrationRuntime, getWritableCalibrationDirectory,
} = require('../../util/calibrationRuntime')

const DEFAULT_PRESSURE_CONFIG = {
  pressureFormulaFile: DEFAULT_CALIBRATION_FILE,
  pressureFormulaProfile: DEFAULT_CALIBRATION_PROFILE,
}

const MAX_CALIBRATION_FILE_SIZE = 10 * 1024 * 1024

function makeImportError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function getPressureConfigPath() {
  if (process.env.PRESSURE_CONFIG_PATH) return process.env.PRESSURE_CONFIG_PATH
  return path.join(state._dbPath || path.join(__dirname, '..', '..', 'db'), 'pressure_config.json')
}

// Keep the existing API. Selection follows the single prefixed file in
// calibration/, so a saved filename never pins an old algorithm version.
function normalizePressureConfig(_config = {}) {
  const runtime = getCalibrationRuntime()
  return { pressureFormulaFile: runtime.formulaFile, pressureFormulaProfile: runtime.formulaProfile }
}

function loadPressureConfig() {
  const runtime = getCalibrationRuntime()
  const config = { pressureFormulaFile: runtime.formulaFile, pressureFormulaProfile: runtime.formulaProfile }
  const configPath = getPressureConfigPath()
  if (!fs.existsSync(configPath)) {
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true })
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8')
    } catch (error) {
      console.warn('[PressureConfig] Config seed failed:', error.message)
    }
  }
  return {
    ...config, algorithmVersion: runtime.version,
    algorithmChecksum: runtime.checksum, algorithmPath: runtime.filePath,
  }
}

function savePressureConfig(config = {}) {
  const nextConfig = normalizePressureConfig(config)
  const configPath = getPressureConfigPath()
  fs.mkdirSync(path.dirname(configPath), { recursive: true })
  fs.writeFileSync(configPath, JSON.stringify(nextConfig, null, 2), 'utf8')
  return loadPressureConfig()
}

function listPressureFormulaFiles() {
  return [getCalibrationRuntime().formulaFile]
}

function loadPressureFormula() {
  return getCalibrationRuntime().api
}

/**
 * 从本地文件导入标定 JS：校验接口契约后复制到可写标定目录，旧文件移入 backups。
 * 只保留一个 seatBackrestPressure 前缀文件，与运行时发现规则一致。
 */
function importPressureFormulaFile({ sourcePath } = {}) {
  const source = String(sourcePath || '').trim()
  if (!source) throw makeImportError('CALIBRATION_SOURCE_REQUIRED', '未选择标定文件')
  let sourceStat
  try {
    sourceStat = fs.statSync(source)
  } catch {
    throw makeImportError('CALIBRATION_SOURCE_NOT_FOUND', `找不到标定文件: ${source}`)
  }
  if (!sourceStat.isFile()) throw makeImportError('CALIBRATION_SOURCE_NOT_FILE', `不是文件: ${source}`)
  if (!/\.js$/i.test(source)) throw makeImportError('CALIBRATION_SOURCE_NOT_JS', '标定文件必须是 .js 文件')
  if (sourceStat.size > MAX_CALIBRATION_FILE_SIZE) {
    throw makeImportError('CALIBRATION_SOURCE_TOO_LARGE', '标定文件超过 10 MB')
  }

  // 先按现有契约加载一次，接口不兼容时不改动当前标定。
  try {
    getCalibrationRuntime({ sourcePath: source })
  } catch (error) {
    throw makeImportError('CALIBRATION_INCOMPATIBLE', error.message)
  }

  const targetDirectory = getWritableCalibrationDirectory()
  fs.mkdirSync(targetDirectory, { recursive: true })
  const baseName = path.basename(source)
  const isCalibrationName = (name) => /^seatBackrestPressure.*\.js$/i.test(name)
  const targetName = isCalibrationName(baseName) ? baseName : `${CALIBRATION_FILE_PREFIX}_${baseName}`
  const targetPath = path.join(targetDirectory, targetName)
  const tempPath = path.join(targetDirectory, `.importing-${Date.now()}-${process.pid}.tmp`)

  // 先复制到临时文件，替换前出错也不会丢掉当前标定。
  fs.copyFileSync(source, tempPath)
  const backupDirectory = path.join(targetDirectory, 'backups', new Date().toISOString().replace(/[:.]/g, '-'))
  const replaced = []
  for (const entry of fs.readdirSync(targetDirectory, { withFileTypes: true })) {
    if (!entry.isFile() || !isCalibrationName(entry.name)) continue
    const existingPath = path.join(targetDirectory, entry.name)
    if (existingPath === targetPath) continue
    fs.mkdirSync(backupDirectory, { recursive: true })
    fs.renameSync(existingPath, path.join(backupDirectory, entry.name))
    replaced.push(entry.name)
  }
  if (fs.existsSync(targetPath)) {
    fs.mkdirSync(backupDirectory, { recursive: true })
    fs.renameSync(targetPath, path.join(backupDirectory, targetName))
    replaced.push(targetName)
  }
  fs.renameSync(tempPath, targetPath)

  return {
    ...loadPressureConfig(),
    formulaFiles: listPressureFormulaFiles(),
    importedFile: targetName,
    backupDirectory: replaced.length ? backupDirectory : '',
  }
}

module.exports = {
  DEFAULT_PRESSURE_CONFIG, MAX_CALIBRATION_FILE_SIZE, getPressureConfigPath, normalizePressureConfig,
  loadPressureConfig, savePressureConfig, listPressureFormulaFiles, loadPressureFormula,
  importPressureFormulaFile,
}
