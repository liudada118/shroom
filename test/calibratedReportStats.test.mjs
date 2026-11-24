import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCalibratedReportSurface } from '../client/src/page/report/calibratedReportStats.js'

const sensor = 'endi-back'
const size = { width: 3, height: 2 }
const points = { pointLength: 3, pointWidthDistance: 13, pointHeightDistance: 10 }
const region = { id: 'right', rect: { xStart: 1, xEnd: 3, yStart: 0, yEnd: 2 } }
const whole = { id: 'all', rect: { xStart: 0, xEnd: 3, yStart: 0, yEnd: 2 } }

function frame(values, { forceN, areaCm2, average, maximum, points: count, dimensions = size, available = true }) {
  return { data: { [sensor]: {
    arr: [1000, 0, 0, 0, 0, 0],
    matrixMeta: dimensions,
    pressureArr: values,
    pressureDisplayAvailable: available,
    algorithmMetrics: {
      status: 'complete',
      pressureMethod: 'force-over-area',
      summary: { forceN, areaCm2 },
      pressureMetrics: { avgPressureKPa: average, maxPressureKPa: maximum, pointPressureCount: count },
    },
  } } }
}

test('report aggregates formula diagnostics, uses calibrated COP and keeps region force and area scoped', () => {
  const first = frame([0, 5, 15, 0, 0, 0], { forceN: 50, areaCm2: 7, average: 10, maximum: 15, points: 2 })
  const second = frame([0, 0, 0, 0, 0, 30], { forceN: 55, areaCm2: 9, average: 30, maximum: 30, points: 1 })
  const report = buildCalibratedReportSurface([first, second], sensor, size, [region, whole], 2, points)
  assert.equal(report.totalSummary.pAvg, 2)
  assert.equal(report.totalSummary.pMax, 3)
  assert.equal(report.totalSummary.effectivePoints, 1.5)
  assert.equal(report.totalSummary.forceSum, 52.5)
  assert.equal(report.totalSummary.effectiveArea, 8)
  assert.equal(report.totalSummary.adcMax, 1000)
  assert.deepEqual(report.averageMatrix.arr, [0, 0.25, 0.75, 0, 0, 1.5])
  assert.deepEqual(report.metrics.map(({ copX, copY }) => [copX, copY]), [[7.5, 6.5], [10, -6.5]])
  assert.equal(report.totalSummary.pathLength, Math.hypot(2.5, 13))
  assert.equal(report.selections[0].summary.forceSum, null)
  assert.equal(report.selections[0].summary.effectiveArea, null)
  assert.equal(report.selections[0].summary.pAvg, 2)
  assert.equal(report.selections[1].summary.forceSum, 52.5)
  assert.equal(report.selections[1].summary.effectiveArea, 8)
})

test('legacy summary-only frames retain formula diagnostics without filling pressure or bridging a COP gap', () => {
  const first = frame([10, 0, 0, 0, 0, 0], { average: 10, maximum: 10, points: 1 })
  const missing = frame([80, 0, 0, 0, 0, 0], { average: 20, maximum: 20, points: 1, available: false })
  const last = frame([0, 0, 0, 0, 0, 30], { average: 30, maximum: 30, points: 1 })
  const report = buildCalibratedReportSurface([first, missing, last], sensor, size, [], 3, points)
  assert.equal(report.metrics[1].pAvg, 2)
  assert.equal(report.metrics[1].copX, null)
  assert.equal(report.totalSummary.pathLength, 0)
  assert.deepEqual(report.averageMatrix.arr, [0.5, 0, 0, 0, 0, 1.5])
})

test('mismatched matrix dimensions do not pool spatial values and a zero pressure grid stays valid', () => {
  const empty = frame([0, 0, 0, 0, 0, 0], { average: 0, maximum: 0, points: 0 })
  const rotated = frame([50, 0, 0, 0, 0, 0], { average: 50, maximum: 50, points: 1, dimensions: { width: 2, height: 3 } })
  const report = buildCalibratedReportSurface([empty, rotated], sensor, size, [region], 2, points)
  assert.equal(report.totalSummary.pAvg, 2.5)
  assert.equal(report.totalSummary.pMax, 5)
  assert.equal(report.totalSummary.copX, null)
  assert.equal(report.selections[0].series[1].pMax, null)
  assert.deepEqual(report.averageMatrix.arr, [0, 0, 0, 0, 0, 0])
})
