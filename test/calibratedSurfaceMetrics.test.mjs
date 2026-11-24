import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { getCalibratedPressureGrid, getCalibratedSurfaceMetrics } from '../client/src/util/calibratedSurfaceMetrics.js'

const require = createRequire(import.meta.url)
const { processFullAlgorithmItem } = require('../util/fullAlgorithmProcessor.js')

for (const [key, rows, cols, peakRow] of [['endi-sit', 23, 23, 10], ['endi-back', 32, 25, 18]]) {
  test(`${key} uses recorded formula metrics and the pressure-weighted center in canonical coordinates`, () => {
    const physical = Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) => (
      Math.round(140 * Math.exp(-(((y - peakRow) / 3) ** 2 + ((x - 10) / 3) ** 2) / 2))
    )))
    const frame = processFullAlgorithmItem(key, { algorithmPhysicalFrame: physical, algorithmTimestampMs: 0 }, new Map())
    const { width, height } = frame.matrixMeta
    const { pressureMetrics, summary } = frame.algorithmMetrics
    const result = getCalibratedSurfaceMetrics(frame, width, height)
    const weight = frame.pressureArr.reduce((sum, value) => sum + value, 0)
    const x = frame.pressureArr.reduce((sum, value, index) => sum + (index % width) * value, 0)
    const y = frame.pressureArr.reduce((sum, value, index) => sum + Math.floor(index / width) * value, 0)

    assert.equal(result.forceN, summary.forceN)
    assert.equal(result.areaCm2, summary.areaCm2)
    assert.equal(result.averagePressure, pressureMetrics.avgPressureKPa * 0.1)
    assert.equal(result.maxPressure, pressureMetrics.maxPressureKPa * 0.1)
    assert.equal(result.activePointCount, pressureMetrics.pointPressureCount)
    assert.ok(Math.abs(result.center.x - x / weight / (width - 1)) < 1e-12)
    assert.ok(Math.abs(result.center.y - y / weight / (height - 1)) < 1e-12)
  })
}

test('old frames with formula diagnostics still expose their summaries without inventing a center', () => {
  const frame = {
    rawAdcArr: [200, 100, 0, 30],
    pressureArr: [10, 20, 10, 0],
    pressureDisplayAvailable: false,
    algorithmMetrics: {
      status: 'complete',
      pressureMethod: 'force-over-area',
      summary: { forceN: 400, areaCm2: 100 },
      pressureMetrics: { avgPressureKPa: 12, maxPressureKPa: 20, pointPressureCount: 3 },
    },
  }
  assert.deepEqual(getCalibratedPressureGrid(frame, 2, 2), [null, null, null, null])
  const result = getCalibratedSurfaceMetrics(frame, 2, 2)
  assert.equal(result.averagePressure.toFixed(3), '1.200')
  assert.equal(result.maxPressure, 2)
  assert.equal(result.activePointCount, 3)
  assert.equal(result.center, null)

  const summaryOnly = getCalibratedSurfaceMetrics({
    ...frame,
    algorithmMetrics: {
      ...frame.algorithmMetrics,
      pressureMetrics: null,
      summary: { forceN: 400, areaCm2: 100, averagePressureKPa: 40, algorithmAveragePressureKPa: 12, maxPressureKPa: 20, activePointCount: 3 },
    },
  }, 2, 2)
  assert.deepEqual(summaryOnly, result)
})

test('selection metrics come from the pressure slice, while force and area remain whole-surface values', () => {
  const frame = {
    pressureArr: [100, 0, 5, 20, 0, 15],
    algorithmMetrics: { status: 'complete', pressureMethod: 'force-over-area', summary: { forceN: 12, areaCm2: 8 } },
  }
  const result = getCalibratedSurfaceMetrics(frame, 3, 2, { xStart: 1, xEnd: 3, yStart: 0, yEnd: 2 })
  assert.deepEqual(result, {
    averagePressure: 1, maxPressure: 1.5, activePointCount: 2, center: { x: 1, y: 0.75 },
    forceN: null, areaCm2: null,
  })
  const empty = getCalibratedSurfaceMetrics({ pressureArr: [0, 0] }, 2, 1)
  assert.equal(empty.activePointCount, 0)
  assert.equal(empty.maxPressure, 0)
  assert.equal(empty.center, null)
})
