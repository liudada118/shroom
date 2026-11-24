import test from 'node:test'
import assert from 'node:assert/strict'
import { chartPressureFromKPa, CHART_PRESSURE_UNIT } from '../client/src/util/chartMetricDisplay.js'
import { getFullAlgorithmSummary } from '../client/src/util/fullAlgorithmMetrics.js'

test('pressure cards convert kPa to N/cm², including zero and the formula minimum display quantum', () => {
  assert.equal(CHART_PRESSURE_UNIT, 'N/cm²')
  for (const [kpa, ncm2] of [[0, 0], [1, 0.1], [10, 1], [25, 2.5], [0.01, 0.001]]) {
    assert.equal(chartPressureFromKPa(kpa), ncm2)
  }
  assert.equal(chartPressureFromKPa(0.01).toFixed(3), '0.001')
  assert.equal(chartPressureFromKPa('12.34').toFixed(3), '1.234')
})

test('missing or invalid pressure values stay unavailable rather than becoming zero', () => {
  for (const value of [null, undefined, '', ' ', '—', NaN, Infinity, -Infinity, true, [], {}]) {
    assert.equal(chartPressureFromKPa(value), null)
  }
})

test('chart presentation conversion leaves the original calibration, force, area and global ratio untouched', () => {
  const saved = {
    contract: 'seat-backrest-force-area-v1', version: '2.12.0', status: 'complete', pressureMethod: 'force-over-area',
    summary: { forceN: 250, areaCm2: 125 },
    pressureMetrics: { pointPressureCount: 20, avgPressureKPa: 12.34, maxPressureKPa: 56.78 },
  }
  const snapshot = structuredClone(saved)
  const full = getFullAlgorithmSummary(saved)
  assert.equal(chartPressureFromKPa(full.algorithmAveragePressureKPa).toFixed(3), '1.234')
  assert.equal(chartPressureFromKPa(full.maximumPressureDisplayKPa).toFixed(3), '5.678')
  assert.equal(full.algorithmAveragePressureKPa, 12.34)
  assert.equal(full.maximumPressureDisplayKPa, 56.78)
  assert.equal(full.forceN, 250)
  assert.equal(full.areaCm2, 125)
  assert.equal(full.averagePressureKPa, 20)
  assert.deepEqual(saved, snapshot)
})
