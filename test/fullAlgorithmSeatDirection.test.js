'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const csv = require('csv-parser')
const { state } = require('../server/state')
const { buildProcessedFrame, loadPersistedDataDirection, saveDataDirection } = require('../server/services/DataService')
const { dbLoadCsv, buildCsvPlaybackData } = require('../util/db')
const { ensureProcessedMatrixItem } = require('../util/pressureFrameProcessor')
const {
  FULL_BACKREST_DISPLAY_LAYOUT,
  prepareFullAlgorithmHistory,
  resetFullAlgorithmSessions,
  processFullAlgorithmItem,
  upgradeFullAlgorithmItem,
} = require('../util/fullAlgorithmProcessor')
const { endiBack1024, endiSit1024 } = require('../util/line')

const seatKey = 'endi-sit'
const backKey = 'endi-back'
const width = 46
const baselineDirection = { left: true, up: true, rotateDegree: 270 }
const backBaselineDirection = { left: false, up: true, rotateDegree: 0 }
const identity = { left: true, up: true, rotateDegree: 0 }
const raw = Array.from({ length: 1024 }, (_, index) => {
  const y = Math.floor(index / 32)
  const x = index % 32
  return y >= 3 && y < 12 && x >= 2 && x < 9 ? 90 + y * 6 + x : 0
})
const backRaw = Array.from({ length: 1024 }, (_, index) => {
  const y = Math.floor(index / 32)
  const x = index % 32
  return y >= 18 && y < 24 && x >= 6 && x < 13 ? 110 + index % 48 : 0
})

function mirrorHorizontal(grid, cols = width) {
  return grid.map((_, index) => grid[index + cols - 1 - 2 * (index % cols)])
}

function mirrorVertical(grid, cols = width) {
  const rows = grid.length / cols
  return grid.map((_, index) => grid[(rows - 1 - Math.floor(index / cols)) * cols + index % cols])
}

function rotateClockwise(grid, cols = width) {
  const rows = grid.length / cols
  return grid.map((_, index) => grid[(rows - 1 - index % rows) * cols + Math.floor(index / rows)])
}

function makeFrame(key, direction, samples, line) {
  state.dataDirection = { byKey: { [key]: direction } }
  return buildProcessedFrame({
    [key]: {
      arr: line(samples),
      algorithmRawFrame: samples,
      rawFrame: { received_at: 100, frame_id: 1, port: 'test-surface-direction' },
    },
  })[key]
}

const makeSeatFrame = direction => makeFrame(seatKey, direction, raw, endiSit1024)
const makeBackFrame = direction => makeFrame(backKey, direction, backRaw, endiBack1024)

test('live seat changes apply once to ADC, calibrated pressure and its mask, keeping native recognition state', (t) => {
  const previous = state.dataDirection
  t.after(() => { state.dataDirection = previous; resetFullAlgorithmSessions() })
  const base = makeSeatFrame(baselineDirection)
  const canonical = processFullAlgorithmItem(seatKey, { algorithmRawFrame: raw, algorithmTimestampMs: 100 }, new Map())
  assert.deepEqual(base.seatDisplayDirection, identity)
  assert.deepEqual(base.rawAdcArr, canonical.rawAdcArr)
  assert.deepEqual(base.pressureArr, canonical.pressureArr)
  assert.ok(base.pressureArr.some(value => value > 0))
  assert.notDeepEqual(mirrorHorizontal(base.pressureArr), base.pressureArr)
  assert.notDeepEqual(mirrorVertical(base.pressureArr), base.pressureArr)
  assert.notDeepEqual(rotateClockwise(base.pressureArr), base.pressureArr)

  for (const [direction, marker, transform] of [
    [{ ...baselineDirection, left: false }, { ...identity, left: false }, mirrorHorizontal],
    [{ ...baselineDirection, left: false, up: false }, { ...identity, left: false, up: false }, grid => mirrorVertical(mirrorHorizontal(grid))],
    [{ ...baselineDirection, up: false }, { ...identity, up: false }, mirrorVertical],
    [{ ...baselineDirection, rotateDegree: 0 }, { ...identity, rotateDegree: 90 }, rotateClockwise],
    [{ ...baselineDirection, left: false, rotateDegree: 0 }, { ...identity, left: false, rotateDegree: 90 }, grid => mirrorHorizontal(rotateClockwise(grid))],
    [baselineDirection, identity, grid => grid],
  ]) {
    const item = makeSeatFrame(direction)
    assert.deepEqual(item.seatDisplayDirection, marker)
    for (const field of ['arr', 'rawAdcArr', 'pressureArr', 'calibrationValidMask']) assert.deepEqual(item[field], transform(base[field]), field)
    assert.deepEqual(item.algorithmRawFrame, raw)
    assert.deepEqual(item.calibrationAdcArr, base.calibrationAdcArr)
    assert.deepEqual(item.algorithmMetrics, base.algorithmMetrics)
  }
})

test('saved seat direction survives loading and historical reuse without a second flip', (t) => {
  const previous = { direction: state.dataDirection, directionPath: state._dataDirectionPath }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shroom-seat-direction-'))
  state._dataDirectionPath = path.join(directory, 'direction.json')
  t.after(() => {
    state.dataDirection = previous.direction
    state._dataDirectionPath = previous.directionPath
    resetFullAlgorithmSessions()
    fs.unlinkSync(path.join(directory, 'direction.json'))
    fs.rmdirSync(directory)
  })

  const direction = { ...baselineDirection, up: false }
  saveDataDirection({ byKey: { [seatKey]: direction } })
  state.dataDirection = { byKey: { [seatKey]: baselineDirection } }
  const saved = loadPersistedDataDirection().byKey[seatKey]
  assert.deepEqual({ left: saved.left, up: saved.up, rotateDegree: saved.rotateDegree }, direction)
  const item = makeSeatFrame(saved)
  assert.deepEqual(item.seatDisplayDirection, { ...identity, up: false })
  const rows = [{ timestamp: 100, data: JSON.stringify({ [seatKey]: item }) }]
  assert.equal(prepareFullAlgorithmHistory(rows), rows)
  assert.deepEqual(ensureProcessedMatrixItem(seatKey, item).pressureArr, item.pressureArr)

  // Rebuild saved grids without acquisition inputs and keep their orientation.
  const older = { ...item, processing: { ...item.processing, adcPreprocessing: 'legacy-value' } }
  delete older.algorithmRawFrame
  delete older.algorithmRawSourceFrame
  const rebuilt = upgradeFullAlgorithmItem(seatKey, older)
  assert.deepEqual(rebuilt.rawAdcArr, item.rawAdcArr)
  assert.deepEqual(rebuilt.pressureArr, item.pressureArr)
  assert.deepEqual(rebuilt.seatDisplayDirection, item.seatDisplayDirection)

  const rotated = upgradeFullAlgorithmItem(seatKey, { ...older, algorithmRotation: 0 })
  const rotatedFromNative = processFullAlgorithmItem(seatKey, {
    algorithmRawFrame: raw,
    algorithmTimestampMs: 100,
    algorithmRotation: 0,
    seatDisplayDirection: item.seatDisplayDirection,
  }, new Map())
  assert.deepEqual(rotated.rawAdcArr, rotatedFromNative.rawAdcArr)
  assert.deepEqual(rotated.pressureArr, rotatedFromNative.pressureArr)

  const baseline = processFullAlgorithmItem(seatKey, { algorithmRawFrame: raw, algorithmTimestampMs: 100 }, new Map())
  const oldRows = [{ timestamp: 100, data: JSON.stringify({ [seatKey]: { ...baseline, dataDirection: saved } }) }]
  assert.equal(prepareFullAlgorithmHistory(oldRows), oldRows)
  assert.equal(JSON.parse(oldRows[0].data)[seatKey].seatDisplayDirection, undefined)
})

test('live backrest is portrait and horizontal flips mirror columns without changing row coordinates', (t) => {
  const previous = state.dataDirection
  t.after(() => { state.dataDirection = previous; resetFullAlgorithmSessions() })
  const base = makeBackFrame(backBaselineDirection)
  const oldDisplay = processFullAlgorithmItem(backKey, { algorithmRawFrame: backRaw, algorithmTimestampMs: 100 }, new Map())
  const transpose = grid => Array.from({ length: 3200 }, (_, index) => grid[(index % 50) * 64 + Math.floor(index / 50)])
  assert.equal(base.backrestDisplayLayout, FULL_BACKREST_DISPLAY_LAYOUT)
  assert.deepEqual(base.seatDisplayDirection, identity)
  assert.deepEqual(base.rawAdcArr, transpose(oldDisplay.rawAdcArr))
  assert.deepEqual(base.pressureArr, transpose(oldDisplay.pressureArr))
  assert.deepEqual(base.algorithmMetrics, oldDisplay.algorithmMetrics)
  assert.ok(base.pressureArr.some(value => value > 0))
  assert.notDeepEqual(mirrorHorizontal(base.pressureArr, 50), base.pressureArr)

  for (const [settings, marker, transform] of [
    [{ left: true }, { ...identity, left: false }, grid => mirrorHorizontal(grid, 50)],
    [{ up: false }, { ...identity, up: false }, grid => mirrorVertical(grid, 50)],
    [{ left: true, rotateDegree: 90 }, { ...identity, left: false }, grid => mirrorHorizontal(grid, 50)],
    [{ rotateDegree: 180 }, { ...identity, rotateDegree: 180 }, grid => grid.slice().reverse()],
    [{}, identity, grid => grid],
  ]) {
    const item = makeBackFrame({ ...backBaselineDirection, ...settings })
    assert.deepEqual(item.seatDisplayDirection, marker)
    assert.deepEqual(item.matrixMeta, { matrix_key: backKey, width: 50, height: 64, point_count: 3200 })
    for (const field of ['arr', 'rawAdcArr', 'pressureArr', 'calibrationValidMask']) assert.deepEqual(item[field], transform(base[field]), field)
    assert.deepEqual(item.algorithmRawFrame, backRaw)
    assert.deepEqual(item.calibrationAdcArr, base.calibrationAdcArr)
    assert.deepEqual(item.algorithmMetrics, base.algorithmMetrics)
  }
  const rows = [{ timestamp: 100, data: JSON.stringify({ [backKey]: oldDisplay }) }]
  assert.equal(prepareFullAlgorithmHistory(rows), rows)
})

test('backrest flip persists across restart and marked grids survive older archive upgrades', (t) => {
  const previous = { direction: state.dataDirection, directionPath: state._dataDirectionPath }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shroom-back-direction-'))
  state._dataDirectionPath = path.join(directory, 'direction.json')
  t.after(() => {
    state.dataDirection = previous.direction
    state._dataDirectionPath = previous.directionPath
    resetFullAlgorithmSessions()
    fs.rmSync(directory, { recursive: true })
  })

  const direction = { ...backBaselineDirection, left: true }
  saveDataDirection({ byKey: { [backKey]: direction } })
  state.dataDirection = { byKey: { [backKey]: backBaselineDirection } }
  const saved = loadPersistedDataDirection().byKey[backKey]
  assert.deepEqual({ left: saved.left, up: saved.up, rotateDegree: saved.rotateDegree }, direction)

  const item = makeBackFrame({ ...saved, rotateDegree: 90 })
  const rows = [{ timestamp: 100, data: JSON.stringify({ [backKey]: item }) }]
  assert.equal(prepareFullAlgorithmHistory(rows), rows)

  const { algorithmRawFrame, algorithmRawSourceFrame, ...archived } = item
  archived.processing = { ...item.processing, adcPreprocessing: 'legacy-value' }
  const upgraded = upgradeFullAlgorithmItem(backKey, archived)
  for (const field of ['rawAdcArr', 'pressureArr', 'matrixMeta', 'seatDisplayDirection']) assert.deepEqual(upgraded[field], item[field])

  const rotated = upgradeFullAlgorithmItem(backKey, { ...archived, algorithmRotation: 0 })
  const fromNative = processFullAlgorithmItem(backKey, {
    algorithmRawFrame: backRaw,
    algorithmTimestampMs: 100,
    algorithmRotation: 0,
    backrestDisplayLayout: FULL_BACKREST_DISPLAY_LAYOUT,
    seatDisplayDirection: item.seatDisplayDirection,
  }, new Map())
  for (const field of ['rawAdcArr', 'pressureArr', 'matrixMeta']) assert.deepEqual(rotated[field], fromNative[field])
})

test('CSV pressure coordinates and raw cells follow each acquisition orientation once', async (t) => {
  const previous = state.dataDirection
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'shroom-seat-direction-export-'))
  t.after(() => {
    state.dataDirection = previous
    resetFullAlgorithmSessions()
    for (const file of fs.readdirSync(directory)) fs.unlinkSync(path.join(directory, file))
    fs.rmdirSync(directory)
  })
  const seat = makeSeatFrame({ ...baselineDirection, left: false, up: false })
  const back = makeBackFrame({ ...backBaselineDirection, left: true })
  const rows = [{ timestamp: 100, data: JSON.stringify({ [seatKey]: seat, [backKey]: back }) }]
  const database = {
    all(_sql, _params, callback) { callback(null, rows) },
    get(_sql, _params, callback) { callback(null, null) },
  }
  const [result] = await dbLoadCsv({ db: database, params: ['seat-direction'], file: 'endi', customDownloadPath: directory })
  const csvRows = []
  await new Promise((resolve, reject) => fs.createReadStream(result.filePath)
    .pipe(csv({ mapHeaders: ({ header }) => header.replace(/^\uFEFF/, '') }))
    .on('data', row => csvRows.push(row)).on('end', resolve).on('error', reject))
  const row = csvRows[0]
  const replay = JSON.parse(buildCsvPlaybackData(csvRows).rows[0].data)
  assert.deepEqual(replay[backKey].matrixMeta, { matrix_key: backKey, width: 50, height: 64, point_count: 3200 })
  for (const [key, title, item] of [[seatKey, '坐垫', seat], [backKey, '靠背', back]]) {
    const cols = item.matrixMeta.width
    const maxIndex = item.pressureArr.indexOf(Math.max(...item.pressureArr))
    assert.equal(row[`${title}最大压强坐标`], `(${Math.floor(maxIndex / cols)}, ${maxIndex % cols})`)
    assert.deepEqual(JSON.parse(row[`${title}原始ADC数据`]), item.rawAdcArr)
    assert.deepEqual(replay[key].rawAdcArr, item.rawAdcArr)
    assert.deepEqual(replay[key].pressureArr.map(value => Number(value.toFixed(2))), item.pressureArr)
  }
})
