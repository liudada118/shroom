import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  loadVisualSettingValue,
  saveVisualSettingValue,
  normalizeVisualColorSetting,
  normalizeVisualSettingDefaults,
  normalizeVisualSettingMax,
  VISUAL_PRESSURE_DEFAULTS,
} from '../client/src/util/visualSettingStorage.js'
import { createThreeDisplayProcessor } from '../client/src/util/threeDisplayProcessing.js'
import { prepareCalibratedPressureMatrix } from '../client/src/util/pressureVisualization.js'
import {
  beginDynamicColorFrame, getDynamicColorRangeMax, resetPressureColorRange,
  setDynamicGammaColorEnabled, jetWhite3,
} from '../client/src/assets/util/line.js'

const require = createRequire(import.meta.url)
const formula = require('../calibration/seatBackrestPressure_v2.12.0.js')

function withStorage(values, run) {
  const saved = globalThis.localStorage
  const entries = new Map(Object.entries(values))
  globalThis.localStorage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, String(value)),
  }
  try { run(entries) } finally {
    if (saved === undefined) delete globalThis.localStorage
    else globalThis.localStorage = saved
  }
}

test('ADC settings migrate once without treating ADC 30 as 30 N/cm²', () => {
  const previous = { color: 255, filter: 30, gauss: 1.7, coherent: 3.4, height: 123, autoColor: 0 }
  withStorage({
    visualDefaultVersion: '2026-07-20-rendered-metric-auto-color-v2',
    visualSettingValueBySystemV1: JSON.stringify({ endi: previous, car: previous }),
    setValueData: JSON.stringify(previous),
  }, () => {
    const { coherent, ...view } = previous
    assert.deepEqual(loadVisualSettingValue('endi'), { ...view, color: 1, filter: 0 })
    assert.deepEqual(loadVisualSettingValue('car'), { ...view, color: 1, filter: 0 })
    const pressureSettings = { ...view, color: 0.734, filter: 0.023 }
    saveVisualSettingValue('endi', { ...pressureSettings, coherent })
    assert.deepEqual(loadVisualSettingValue('endi'), pressureSettings)
    assert.deepEqual(loadVisualSettingValue('endi'), pressureSettings)
  })
})

test('new pressure settings preserve three decimal places and their valid bounds', () => {
  assert.equal(normalizeVisualColorSetting(0.001), 0.001)
  assert.equal(normalizeVisualColorSetting(0.234), 0.234)
  assert.equal(normalizeVisualColorSetting(0), 0.001)
  assert.equal(normalizeVisualColorSetting(255), 60)
  assert.equal(normalizeVisualSettingMax({ filter: 200 }).filter, 60)
  withStorage({}, () => {
    saveVisualSettingValue('endi', { color: 0.001, filter: 0.002, gauss: 2 })
    assert.deepEqual(loadVisualSettingValue('endi'), { color: 0.001, filter: 0.002, gauss: 2 })
  })
})

test('fresh pressure visualization defaults do not depend on stored ADC color', () => {
  withStorage({ threeAdcColor: '255' }, () => {
    assert.deepEqual(loadVisualSettingValue('endi', VISUAL_PRESSURE_DEFAULTS), VISUAL_PRESSURE_DEFAULTS)
  })
})

test('the previous reset preset is repaired without overriding saved pressure controls', () => {
  const oldReset = { ...VISUAL_PRESSURE_DEFAULTS, color: 5, filter: 30, coherent: 10 }
  const current = { ...VISUAL_PRESSURE_DEFAULTS, color: 0.734, filter: 0.023, gauss: 1.3, height: 128 }
  withStorage({
    visualDefaultVersion: '2026-11-18-calibration-pressure-n-cm2-v3',
    visualSettingValueBySystemV1: JSON.stringify({ endi: oldReset, car: { ...current, coherent: 3 } }),
    setValueData: JSON.stringify(oldReset),
  }, (entries) => {
    assert.deepEqual(loadVisualSettingValue('endi'), VISUAL_PRESSURE_DEFAULTS)
    assert.deepEqual(loadVisualSettingValue('car'), current)
    assert.deepEqual(JSON.parse(entries.get('setValueData')), VISUAL_PRESSURE_DEFAULTS)
    assert.deepEqual(loadVisualSettingValue('endi'), VISUAL_PRESSURE_DEFAULTS)
  })
})

test('restoring defaults redraws low calibrated pressure using the current frame', () => {
  const physical = Array.from({ length: 32 }, (_, row) => Array.from({ length: 25 }, (_, col) => (
    row >= 12 && row <= 14 && col >= 8 && col <= 10 ? 90 : 0
  )))
  const [result] = formula.calculateSensorSequence([{ physical, timestampMs: 0 }], 'new-backrest-32x25')
  const [width, height] = [50, 64]
  const pressure = prepareCalibratedPressureMatrix(result.pointPressureKPa.flat(), width, height)
  assert.ok(Math.max(...pressure) > 0 && Math.max(...pressure) < 30)
  const frame = { pressure: { back: pressure }, dimensions: { back: { width, height } } }
  const process = createThreeDisplayProcessor()
  const oldReset = { ...VISUAL_PRESSURE_DEFAULTS, color: 5, filter: 30, coherent: 10 }
  assert.ok(process(frame, { settingValue: oldReset }).pressure.back.every(value => value === 0))
  const restored = normalizeVisualSettingDefaults(oldReset)
  assert.deepEqual(restored, VISUAL_PRESSURE_DEFAULTS)
  const display = process(frame, { settingValue: restored })
  assert.ok(display.pressure.back.some(value => value > 0))
  assert.equal(display.sourcePressure.back, pressure)
  assert.equal(process(frame, { settingValue: restored }), null)
})

test('automatic colors retain the formula minimum pressure of 0.001 N/cm²', () => {
  const scope = 'calibrated-pressure-minimum'
  resetPressureColorRange(scope)
  setDynamicGammaColorEnabled(true, scope)
  try {
    assert.equal(beginDynamicColorFrame([0, 0.001], 1, scope), 0.001)
    assert.equal(getDynamicColorRangeMax(scope), 0.001)
    assert.notDeepEqual(jetWhite3(0, 0.001, 0), jetWhite3(0, 0.001, 0.001))
  } finally {
    setDynamicGammaColorEnabled(false, scope)
    resetPressureColorRange(scope)
  }
})
