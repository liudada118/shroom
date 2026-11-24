'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { getExportFieldOptions, buildCsvPlaybackData, validateImportedCsv, dbLoadCsv, dbGetData } = require('../util/db')
const { FULL_BACKREST_DISPLAY_LAYOUT, processFullAlgorithmItem, hasFullAlgorithmResult } = require('../util/fullAlgorithmProcessor')
const csv = require('csv-parser')
const XLSX = require('xlsx')

test('exports offer the calibrated pressure fields and separate raw ADC in both former metric modes', async () => {
  for (const mode of ['force', 'pressure']) {
    const result = await getExportFieldOptions({ exportOptions: { metricMode: mode } })
    assert.deepEqual(result.fields, [
      { value: 'timestamp', label: '时间戳' },
      { value: 'elapsed_seconds', label: '秒数(s)' },
      { value: 'max_pressure', label: '最大压强(N/cm²)' },
      { value: 'max_pressure_coord', label: '最大压强坐标' },
      { value: 'avg_pressure', label: '平均压强(N/cm²)' },
      { value: 'contact_area', label: '受力面积(cm²)' },
      { value: 'pressure_data', label: '压强数据(N/cm²)' },
      { value: 'point_count', label: '有效点数' },
      { value: 'total_pressure_n', label: '压力总和(N)' },
      { value: 'real_data', label: '原始ADC数据' },
      { value: 'matrix_width', label: '矩阵宽度' },
      { value: 'matrix_height', label: '矩阵高度' },
    ])
  }
})

function csvRow(prefix, values, force, area) {
  return {
    时间戳: '100', '秒数(s)': '0',
    [`${prefix}原始ADC数据`]: JSON.stringify(values),
    [`${prefix}总压力(N)`]: String(force),
    [`${prefix}受力面积(cm²)`]: String(area),
    [`${prefix}换算压强(kPa)`]: '999', // Conversion must use the declared force and area.
  }
}

test('ADC CSV replay retains raw low values and computes global pressure from saved force and area', () => {
  for (const [prefix, key, length, width, height] of [
    ['坐垫', 'endi-sit', 2116, 46, 46], ['靠背', 'endi-back', 3200, 64, 50],
  ]) {
    const values = Array.from({ length }, (_, i) => i % 31)
    const replay = buildCsvPlaybackData([csvRow(prefix, values, 100, 200)])
    const item = JSON.parse(replay.rows[0].data)[key]
    assert.deepEqual(item.rawAdcArr, values)
    assert.deepEqual(item.arr, values)
    assert.equal(item.matrixMeta.width, width)
    assert.equal(item.matrixMeta.height, height)
    assert.deepEqual(replay.forceArr[key], [100])
    assert.deepEqual(replay.areaArr[key], [200])
    assert.deepEqual(replay.pressureArr[key], [5])
    assert.equal(item.algorithmMetrics.version, 'unknown')
    assert.equal(item.algorithmMetrics.source, 'csv-saved-force-area')
    assert.equal(item.processing.formulaFile, null)
  }
})

test('zero-area saved data never produces an infinite or fabricated pressure', () => {
  const replay = buildCsvPlaybackData([csvRow('坐垫', Array(2116).fill(0), 0, 0)])
  assert.deepEqual(replay.forceArr['endi-sit'], [0])
  assert.deepEqual(replay.areaArr['endi-sit'], [0])
  assert.deepEqual(replay.pressureArr['endi-sit'], [null])
})

test('downsampled history keeps pressure consistent with its displayed force and area', () => {
  const first = csvRow('坐垫', Array(2116).fill(10), 100, 100)
  const second = csvRow('坐垫', Array(2116).fill(10), 300, 1000)
  const rows = Array.from({ length: 501 }, (_, index) => ({
    ...(index % 2 ? second : first), 时间戳: String(100 + index),
  }))
  const replay = buildCsvPlaybackData(rows)
  assert.equal(replay.forceArr['endi-sit'][0], 200)
  assert.equal(replay.areaArr['endi-sit'][0], 550)
  assert.equal(replay.pressureArr['endi-sit'][0], 10 * 200 / 550)
})

test('the new ADC export headers pass the existing CSV import validator', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shroom-force-area-export-'))
  const file = path.join(directory, 'roundtrip.csv')
  const row = csvRow('坐垫', Array(2116).fill(23), 100, 200)
  const quote = value => `"${String(value).replace(/"/g, '""')}"`
  fs.writeFileSync(file, `${Object.keys(row).map(quote).join(',')}\n${Object.values(row).map(quote).join(',')}\n`, 'utf8')
  try {
    assert.equal((await validateImportedCsv(file)).valid, true)
  } finally {
    fs.unlinkSync(file)
    fs.rmdirSync(directory)
  }
})

function readCsv(filePath) {
  const rows = []
  return new Promise((resolve, reject) => fs.createReadStream(filePath)
    .pipe(csv({ mapHeaders: ({ header }) => header.replace(/^\uFEFF/, '') }))
    .on('data', row => rows.push(row)).on('end', () => resolve(rows)).on('error', reject))
}

test('CSV and XLSX export upright backrest grids and preserve the original archive', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shroom-calibrated-export-'))
  t.after(() => {
    for (const file of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, file))
    fs.rmdirSync(directory)
  })
  const key = 'endi-back'
  const size = { matrix_key: key, width: 50, height: 64, point_count: 3200 }
  const physical = Array.from({ length: 32 }, (_, y) => Array.from({ length: 25 }, (_, x) => (
    Math.round(140 * Math.exp(-(((y - 18) / 3) ** 2 + ((x - 10) / 3) ** 2) / 2))
  )))
  const cases = [
    { format: 'csv', archiveKey: key, portrait: false, useSavedSelection: true, legacyFlip: true },
    { format: 'xlsx', archiveKey: 'back', portrait: false, useSavedSelection: false },
    { format: 'csv', archiveKey: key, portrait: true, useSavedSelection: false },
    { format: 'csv', archiveKey: key, portrait: false, useSavedSelection: false, legacyFlip: true, uprightSelection: true },
  ]
  for (const [caseIndex, { format, archiveKey, portrait, useSavedSelection, legacyFlip, uprightSelection }] of cases.entries()) {
    const frame = processFullAlgorithmItem(key, {
      algorithmPhysicalFrame: physical,
      algorithmTimestampMs: 0,
      ...(portrait ? { backrestDisplayLayout: FULL_BACKREST_DISPLAY_LAYOUT } : {}),
      ...(legacyFlip ? { seatDisplayDirection: { left: false, up: true, rotateDegree: 0 } } : {}),
    }, new Map())
    const { width, height } = frame.matrixMeta
    assert.deepEqual([width, height], portrait ? [50, 64] : [64, 50])
    const exportGrid = values => {
      if (portrait) return values
      const transposed = Array.from({ length: width }, (_, x) => (
        Array.from({ length: height }, (_, y) => values[y * width + x])
      )).flat()
      return legacyFlip ? transposed.reverse() : transposed
    }
    const grid = exportGrid(frame.pressureArr)
    const adc = exportGrid(frame.rawAdcArr)
    const { avgPressureKPa, maxPressureKPa, pointPressureCount } = frame.algorithmMetrics.pressureMetrics
    const maxIndex = grid.indexOf(Math.max(...grid))
    const col = maxIndex % size.width
    const rowIndex = Math.floor(maxIndex / size.width)
    assert.equal(grid.filter(value => value === grid[maxIndex]).length, 1)
    const xStart = Math.min(col, size.width - 2)
    const yStart = Math.min(rowIndex, size.height - 3)
    const xEnd = xStart + 2
    const yEnd = yStart + 3
    const sourceBox = legacyFlip
      ? { xStart: width - yEnd, xEnd: width - yStart, yStart: height - xEnd, yEnd: height - xStart, width, height }
      : { xStart: yStart, xEnd: yEnd, yStart: xStart, yEnd: xEnd, width, height }
    const box = portrait || uprightSelection
      ? { xStart, xEnd, yStart, yEnd, width: size.width, height: size.height }
      : sourceBox
    const indices = Array.from({ length: 3 }, (_, dy) => [(yStart + dy) * size.width + xStart, (yStart + dy) * size.width + xStart + 1]).flat()
    const selection = { [archiveKey]: { regions: [box] } }
    const savedData = JSON.stringify({ [archiveKey]: frame })
    const storedRows = [{ timestamp: 100, data: savedData }]
    const db = {
      all(_sql, _params, callback) { callback(null, storedRows) },
      get(_sql, _params, callback) { callback(null, useSavedSelection ? { select_json: JSON.stringify(selection) } : null) },
    }
    const options = {
      db, params: [`aligned-${format}-${caseIndex}`], file: 'endi', customDownloadPath: directory,
      selectJson: useSavedSelection ? undefined : selection,
    }
    const [result] = await dbLoadCsv({ ...options, exportOptions: { format } })
    assert.equal((await validateImportedCsv(result.filePath)).valid, true)
    const rows = format === 'csv' ? await readCsv(result.filePath) : (() => {
      const workbook = XLSX.readFile(result.filePath)
      return XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: '' })
    })()
    const row = rows[0]
    assert.equal(Number(row['靠背最大压强(N/cm²)']), Number((maxPressureKPa / 10).toFixed(3)))
    assert.equal(Number(row['靠背平均压强(N/cm²)']), Number((avgPressureKPa / 10).toFixed(3)))
    assert.equal(Number(row.靠背有效点数), pointPressureCount)
    assert.equal(row.靠背最大压强坐标, `(${rowIndex}, ${col})`)
    assert.equal(Number(row['靠背压力总和(N)']), frame.algorithmMetrics.summary.forceN)
    assert.equal(Number(row['靠背受力面积(cm²)']), frame.algorithmMetrics.summary.areaCm2)
    assert.equal(Number(row.靠背矩阵宽度), 50)
    assert.equal(Number(row.靠背矩阵高度), 64)
    assert.deepEqual(JSON.parse(row.靠背原始ADC数据), adc)
    assert.deepEqual(JSON.parse(row['靠背压强数据(N/cm²)']), grid.map(value => Number((value / 10).toFixed(3))))
    assert.deepEqual(JSON.parse(row.靠背框选1原始ADC数据), indices.map(index => adc[index]))
    assert.deepEqual(JSON.parse(row['靠背框选1压强数据(N/cm²)']), indices.map(index => Number((grid[index] / 10).toFixed(3))))
    assert.equal(row.靠背框选1最大压强坐标, `(${rowIndex}, ${col})`)
    assert.equal(row['靠背框选1压力总和(N)'], '')
    assert.equal(row['靠背框选1受力面积(cm²)'], '')

    const replay = JSON.parse(buildCsvPlaybackData(rows).rows[0].data)[key]
    assert.ok(hasFullAlgorithmResult(replay))
    assert.deepEqual(replay.matrixMeta, size)
    assert.deepEqual(replay.rawAdcArr, adc)
    assert.deepEqual(replay.pressureArr.map(value => Number(value.toFixed(2))), grid)
    assert.equal(replay.algorithmMetrics.pressureMetrics.pointPressureCount, pointPressureCount)
    assert.equal((await dbGetData({ db, params: options.params })).rows[0].data, savedData)

    if (format === 'csv' && !portrait) {
      const [pressureOnly] = await dbLoadCsv({ ...options, params: [`pressure-only-${caseIndex}`], exportOptions: { format, fields: ['pressure_data'] } })
      assert.equal((await validateImportedCsv(pressureOnly.filePath)).valid, true)
      const restored = JSON.parse(buildCsvPlaybackData(await readCsv(pressureOnly.filePath)).rows[0].data)[key]
      assert.deepEqual(restored.matrixMeta, size)
      assert.equal(restored.pressureDisplayAvailable, true)
      assert.equal(restored.rawDisplayAvailable, false)
      assert.deepEqual(restored.pressureArr.map(value => Number(value.toFixed(2))), grid)
      assert.equal(restored.algorithmMetrics.summary.forceN, null)
    }
  }
})
