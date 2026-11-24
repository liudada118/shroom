'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { getCalibrationRuntime } = require('../util/calibrationRuntime')
const {
  FULL_PROCESSING_VERSION, processFullAlgorithmItem, hasFullAlgorithmResult, prepareFullAlgorithmHistory,
} = require('../util/fullAlgorithmProcessor')
const { ensureProcessedMatrixItem } = require('../util/pressureFrameProcessor')

const api = getCalibrationRuntime().api
const sensors = [
  { key: 'endi-sit', type: 'endi-23x23', rows: 23, cols: 23 },
  { key: 'endi-back', type: 'new-backrest-32x25', rows: 32, cols: 25 },
]

function rotate(matrix, count) {
  let result = matrix.map(row => row.slice())
  for (let i = 0; i < count; i++) result = result[0].map((_, col) => result.map(row => row[col]).reverse())
  return result
}

function input(sensor, value) {
  return {
    algorithmPhysicalFrame: Array.from({ length: sensor.rows }, (_, row) => (
      Array.from({ length: sensor.cols }, (_, col) => value == null ? (row * 17 + col * 11) % 220 : value)
    )),
    algorithmTimestampMs: 0, algorithmStreamId: `pressure-grid-${sensor.key}`,
  }
}

for (const sensor of sensors) {
  test(`${sensor.key}: each pressure cell is an unchanged formula value in canonical ADC coordinates at every rotation`, () => {
    const frame = input(sensor)
    const before = structuredClone(frame)
    const output = api.calculateSensorFrame({ physical: frame.algorithmPhysicalFrame, timestampMs: 0 }, sensor.type)
    for (let rotation = 0; rotation < 4; rotation++) {
      const item = processFullAlgorithmItem(sensor.key, { ...frame, algorithmRotation: rotation }, new Map())
      const turns = rotation + (sensor.key === 'endi-sit' ? 2 : 0)
      const expected = rotate(output.pointPressureKPa, turns)
      assert.deepEqual(item.pressureArr, expected.flat())
      assert.deepEqual(item.rawAdcArr, rotate(output.sourceMatrix, turns).flat())
      assert.equal(item.matrixMeta.width, expected[0].length)
      assert.equal(item.matrixMeta.height, expected.length)
      assert.equal(item.pressureDisplayAvailable, true)
      assert.equal(item.pressureDisplayReason, null)
      assert.equal(item.pressureUnit, 'kPa')
      assert.deepEqual(item.algorithmMetrics.forceMetrics, output.forceMetrics)
      assert.deepEqual(item.algorithmMetrics.areaMetrics, output.areaMetrics)
      assert.deepEqual(item.algorithmMetrics.pressureMetrics, output.pressureMetrics)
      assert.ok(item.forceArr.every(value => value === null))
      assert.ok(item.pointAreaArr.every(value => value === null))
      assert.equal(hasFullAlgorithmResult(item), true)
      const changedView = ensureProcessedMatrixItem(sensor.key, { ...item, algorithmRotation: (rotation + 1) % 4 })
      assert.deepEqual(changedView.pressureArr, rotate(output.pointPressureKPa, (rotation + 1) % 4 + (sensor.key === 'endi-sit' ? 2 : 0)).flat())
      assert.deepEqual(changedView.algorithmMetrics.forceMetrics, output.forceMetrics)
    }
    assert.deepEqual(frame, before)
  })

  test(`${sensor.key}: acquired empty pressure is valid zero data and unavailable calibration remains a gap`, () => {
    const empty = processFullAlgorithmItem(sensor.key, input(sensor, 0), new Map())
    assert.equal(empty.pressureDisplayAvailable, true)
    assert.ok(empty.pressureArr.every(value => value === 0))
    const missing = processFullAlgorithmItem(sensor.key, { algorithmTimestampMs: 0 }, new Map())
    assert.equal(missing.pressureDisplayAvailable, false)
    assert.ok(missing.pressureArr.every(value => value === null))
    assert.equal(hasFullAlgorithmResult(missing), true)
  })
}

test('V21 complete history without recorded cell pressure keeps acquired F/A, version and SHA instead of rerunning native input', () => {
  const sensor = sensors[0]
  const old = processFullAlgorithmItem(sensor.key, input(sensor), new Map())
  old.processing = { ...old.processing, version: 'backend-force-area-v21-legacy-display-orientation' }
  old.pressureArr = old.pressureArr.map(() => null)
  for (const field of ['pressureDisplayAvailable', 'pressureDisplayReason', 'pressureDisplaySource', 'pressureDisplayOrientation', 'pressureUnit']) delete old[field]
  old.algorithmMetrics = {
    ...old.algorithmMetrics,
    version: '2.11.0', identity: 'acquired-v211-identity', checksum: 'acquired-v211-sha',
    forceMetrics: { forceN: 321.123 }, areaMetrics: { areaCm2: 123.45 },
  }
  old.processing.algorithmVersion = '2.11.0'
  old.processing.algorithmIdentity = 'acquired-v211-identity'
  old.processing.algorithmChecksum = 'acquired-v211-sha'
  old.processing.formulaFile = 'seatBackrestPressure_v2.11.0.js'
  const before = structuredClone(old)
  const result = prepareFullAlgorithmHistory([{ timestamp: 0, data: { [sensor.key]: old } }])
  const saved = result[0].data[sensor.key]
  assert.equal(saved.processing.version, FULL_PROCESSING_VERSION)
  assert.equal(saved.processing.upgradedFrom, 'backend-force-area-v21-legacy-display-orientation')
  assert.equal(saved.pressureDisplayAvailable, false)
  assert.equal(saved.pressureDisplayReason, 'historical_point_pressure_not_recorded')
  assert.ok(saved.pressureArr.every(value => value === null))
  assert.equal(saved.algorithmMetrics.forceMetrics, old.algorithmMetrics.forceMetrics)
  assert.equal(saved.algorithmMetrics.areaMetrics, old.algorithmMetrics.areaMetrics)
  assert.equal(saved.algorithmMetrics.summary.forceN, 321.123)
  assert.equal(saved.algorithmMetrics.summary.areaCm2, 123.45)
  assert.equal(saved.algorithmMetrics.version, '2.11.0')
  assert.equal(saved.algorithmMetrics.identity, 'acquired-v211-identity')
  assert.equal(saved.algorithmMetrics.checksum, 'acquired-v211-sha')
  assert.equal(saved.processing.algorithmChecksum, 'acquired-v211-sha')
  assert.deepEqual(saved.rawAdcArr, old.rawAdcArr)
  assert.equal(prepareFullAlgorithmHistory(result), result)
  assert.deepEqual(old, before)
})

test('saved exact pressure grids survive schema normalization and invalid recorded grids remain unavailable without replacing F/A', () => {
  const sensor = sensors[1]
  const item = processFullAlgorithmItem(sensor.key, input(sensor), new Map())
  const rows = [{ timestamp: 0, data: { [sensor.key]: item } }]
  assert.equal(prepareFullAlgorithmHistory(rows), rows)
  const invalid = { ...item, pressureArr: item.pressureArr.slice() }
  invalid.pressureArr[5] = -1
  assert.equal(hasFullAlgorithmResult(invalid), false)
  const restored = ensureProcessedMatrixItem(sensor.key, invalid)
  assert.equal(restored.pressureDisplayAvailable, false)
  assert.ok(restored.pressureArr.every(value => value === null))
  assert.equal(restored.algorithmMetrics.forceMetrics, item.algorithmMetrics.forceMetrics)
  assert.equal(restored.algorithmMetrics.areaMetrics, item.algorithmMetrics.areaMetrics)
  assert.equal(restored.algorithmMetrics.checksum, item.algorithmMetrics.checksum)
})
