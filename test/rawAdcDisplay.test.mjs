import test from 'node:test'
import assert from 'node:assert/strict'
import { createThreeDisplayProcessor, getThreeDisplaySettings } from '../client/src/util/threeDisplayProcessing.js'
import { prepareCalibratedPressureMatrix, PRESSURE_VISUALIZATION_UNIT } from '../client/src/util/pressureVisualization.js'
import { getFullAlgorithmSummary } from '../client/src/util/fullAlgorithmMetrics.js'
import { getPressureMetricPointValues } from '../client/src/util/pressureMetrics.js'

function store(overrides = {}) {
  return {
    systemType: 'endi', pressureMetricMode: 'force', threeDisplaySource: 'adc',
    dataStatus: 'realtime', display: 'point3D', threeAdcColor: 255,
    settingValue: { color: 1, gauss: 0, filter: 0, coherent: 1, autoColor: 0, height: 80 },
    ...overrides,
  }
}

function frame(values, width = 3, height = 2) {
  return {
    adc: { sit: values.map((_, index) => 100 + index) },
    dimensions: { sit: { width, height } },
    pressure: { sit: values }, force: { sit: values.map(() => 888) },
  }
}

function settings(values) {
  return store({ settingValue: { ...store().settingValue, ...values } })
}

test('formula kPa is converted once to N/cm² with zero and unavailable cells preserved', () => {
  const values = [0, 0.01, 1.25, 10, 23.45, null]
  const before = values.slice()
  assert.equal(PRESSURE_VISUALIZATION_UNIT, 'N/cm²')
  assert.deepEqual(prepareCalibratedPressureMatrix(values, 3, 2), [0, 0.001, 0.125, 1, 2.345, null])
  assert.deepEqual(values, before)
  assert.deepEqual(prepareCalibratedPressureMatrix(undefined, 3, 2), Array(6).fill(null))
  assert.deepEqual(prepareCalibratedPressureMatrix([1, 2], 3, 2), Array(6).fill(null))
  assert.deepEqual(prepareCalibratedPressureMatrix([false, '', '2', -1, NaN, Infinity], 3, 2), Array(6).fill(null))
})

test('3D adjustments consume calibrated pressure and never mutate raw samples or algorithm diagnostics', () => {
  const values = [0, 0.001, 0.03, 0.125, 1, 2.55]
  const input = { ...frame(values), algorithmMetrics: { forceN: 250, areaCm2: 125, maxPressureKPa: 7 } }
  const before = structuredClone(input)
  const expected = createThreeDisplayProcessor()(input, settings({ filter: 0.03, gauss: 1, coherent: 3 })).pressure.sit
  assert.notDeepEqual(expected, values)
  for (const source of ['metric', 'adc']) {
    for (const metric of ['force', 'pressure', 'adc']) {
      const result = createThreeDisplayProcessor()(input, {
        ...settings({ filter: 0.03, gauss: 1, coherent: 3 }), threeDisplaySource: source, pressureMetricMode: metric,
      })
      assert.equal(result.mode, 'pressure')
      assert.deepEqual(result.pressure.sit, expected)
      assert.deepEqual(result.sourcePressure.sit, input.pressure.sit)
      assert.deepEqual(result.adc.sit, input.adc.sit)
      assert.deepEqual(result.force, {})
    }
  }
  assert.deepEqual(input, before)
})

test('disabled adjustments preserve calibrated decimals and the N/cm² threshold is inclusive', () => {
  const values = [0, 0.001, 0.029, 0.03, 0.031, 2.55]
  const input = frame(values)
  assert.deepEqual(createThreeDisplayProcessor()(input, store()).pressure.sit, values)
  assert.deepEqual(createThreeDisplayProcessor()(input, settings({ filter: 0.03 })).pressure.sit,
    [0, 0, 0, 0.03, 0.031, 2.55])
  assert.deepEqual(input.adc.sit, [100, 101, 102, 103, 104, 105])
})

test('Gaussian display smoothing spreads pressure symmetrically with floating-point precision', () => {
  const source = Array(81).fill(0)
  source[40] = 0.2
  const display = createThreeDisplayProcessor()(frame(source, 9, 9), settings({ gauss: 1 })).pressure.sit
  assert.ok(display[40] > 0 && display[40] < 0.2)
  assert.equal(display[39], display[41])
  assert.equal(display[31], display[49])
  assert.ok(display.some(value => value > 0 && !Number.isInteger(value)))
  assert.ok(Math.abs(display.reduce((sum, value) => sum + value, 0) - 0.2) < 1e-10)
  assert.equal(source[40], 0.2)
  assert.equal(source.filter(value => value > 0).length, 1)
})

test('disjoint pressure frames never blend even with a saved cross-frame setting', () => {
  const process = createThreeDisplayProcessor()
  const config = settings({ coherent: 10 })
  const first = frame([1, 0, 0, 0, 0, 0])
  const second = frame([0, 0, 2.5, 0, 0, 0])
  assert.equal(process(first, config).pressure.sit[0], 1)
  assert.deepEqual(process(second, config).pressure.sit, second.pressure.sit)
  assert.equal(process(second, config), null)
  assert.equal(process(second, { ...config, pressureMetricMode: 'pressure' }), null)
  assert.equal(process(second, settings({ coherent: 2 })), null)
})

test('parameter changes with the same source recompute original pressure without compounding', () => {
  const process = createThreeDisplayProcessor()
  const source = frame([0, 0.125, 0.29, 0.4, 1, 2.55])
  assert.deepEqual(process(source, settings({ filter: 0.3 })).pressure.sit, [0, 0, 0, 0.4, 1, 2.55])
  const blurred = process(source, settings({ filter: 0.3, gauss: 1 })).pressure.sit
  assert.notDeepEqual(blurred, source.pressure.sit)
  assert.deepEqual(process(source, store()).pressure.sit, source.pressure.sit)
  assert.deepEqual(source.pressure.sit, [0, 0.125, 0.29, 0.4, 1, 2.55])
})

test('playback, rectangular shape and direction changes display the supplied pressure frame directly', () => {
  const process = createThreeDisplayProcessor()
  const config = { ...settings({ coherent: 2 }), dataStatus: 'replay', history: { index: 10 } }
  assert.equal(process(frame([1, 0, 0, 0, 0, 0]), config).pressure.sit[0], 1)
  assert.equal(process(frame([0, 0, 0, 0, 0, 0]), { ...config, history: { index: 11 } }).pressure.sit[0], 0)
  assert.equal(process(frame([0.2, 0, 0, 0, 0, 0]), { ...config, history: { index: 99 } }).pressure.sit[0], 0.2)
  assert.equal(process({ ...frame([0.1, 0, 0, 0, 0, 0]), orientation: { sit: 'other' } },
    { ...config, history: { index: 100 } }).pressure.sit[0], 0.1)
  assert.deepEqual(process(frame([0.001, 0.002], 2, 1), { ...config, history: { index: 101 } }).pressure.sit, [0.001, 0.002])
})

test('missing pressure cannot fall back to ADC/force or borrow previous-frame samples', () => {
  const process = createThreeDisplayProcessor()
  const config = settings({ gauss: 1, coherent: 3 })
  process(frame([1, 1, 1, 1, 1, 1]), config)
  const noPressure = frame([0, 1, 2, 3, 4, 5])
  delete noPressure.pressure
  const unavailable = process(noPressure, config)
  assert.deepEqual(unavailable.pressure, {})
  assert.deepEqual(unavailable.adc.sit, [100, 101, 102, 103, 104, 105])
  const missing = Array(6).fill(null)
  assert.deepEqual(process(frame(missing), config).pressure.sit, missing)
  const empty = Array(6).fill(0)
  assert.deepEqual(process(frame(empty), config).pressure.sit, empty)
})

test('replacing external calibration immediately displays the pressure from the new frame', () => {
  const config = settings({ coherent: 2 })
  const identity = { identity: 'formula:original', checksum: 'original-sha', version: '2.12.0' }
  const calibratedFrame = (value, algorithm) => ({
    ...frame([value, 0, 0, 0, 0, 0]), algorithmMetrics: { sit: algorithm },
  })
  for (const field of ['identity', 'checksum', 'version']) {
    const process = createThreeDisplayProcessor()
    assert.equal(process(calibratedFrame(1, identity), config).pressure.sit[0], 1)
    assert.equal(process(calibratedFrame(0, { ...identity }), config).pressure.sit[0], 0)
    const changed = { ...identity, [field]: `${identity[field]}-replaced` }
    assert.equal(process(calibratedFrame(0.2, changed), config).pressure.sit[0], 0.2)
    assert.equal(process(calibratedFrame(0, { ...changed }), config).pressure.sit[0], 0)
  }
})

test('2D calibrated digits retain their exact converted grid independently of 3D controls', () => {
  const pressureKPa = [0, 0.01, 1.25, 3, 25.5, null]
  const pressure = prepareCalibratedPressureMatrix(pressureKPa, 3, 2)
  const input = frame(pressure)
  const before = structuredClone(input)
  const result = createThreeDisplayProcessor()(input, settings({ filter: 0.5, gauss: 4, coherent: 10 }))
  assert.notDeepEqual(result.pressure.sit, pressure)
  assert.deepEqual(input.pressure.sit, pressureKPa.map(value => value === null ? null : value * 0.1))
  assert.deepEqual(input, before)
})

test('raw ADC readers remain available for original-data reports and downloads', () => {
  const values = [0, 0.125, 1, 30, 255]
  for (const mode of ['adc', 'pressure', 'force']) {
    assert.deepEqual(getPressureMetricPointValues(values, 'endi-sit', mode, {
      pressureArr: values.map(() => 999), forceArr: values.map(() => 888),
    }), values)
  }
  assert.deepEqual(getPressureMetricPointValues(values, 'endi-sit', 'force', { rawDisplayAvailable: false }), values.map(() => null))
})

test('display settings use N/cm² color and filter values without changing physical summaries', () => {
  const current = getThreeDisplaySettings(settings({ color: 0.25, gauss: 4, filter: 0.03, coherent: 10, autoColor: 1 }))
  assert.equal(current.mode, 'pressure')
  assert.equal(current.unit, 'N/cm²')
  assert.equal(current.colorLimit, 0.25)
  assert.equal(current.height, 80)
  assert.equal(current.filter, 0.03)
  assert.equal(current.gauss, 4)
  assert.equal(Object.hasOwn(current, 'coherent'), false)
  assert.equal(current.autoColor, 1)
  const summary = getFullAlgorithmSummary({ version: '2.11.0', status: 'complete', summary: {
    forceN: 250, areaCm2: 125, averagePressureKPa: 999, maxPressureKPa: 777,
  } })
  assert.equal(summary.forceN, 250)
  assert.equal(summary.areaCm2, 125)
  assert.equal(summary.averagePressureKPa, 20)
  assert.equal(summary.maxPressureKPa, null)
})

test('3D mode switches redraw a paused frame using independent color, height and units', () => {
  const process = createThreeDisplayProcessor()
  const input = frame([0, 0.05, 0.1, 0.2, 1.2, null])
  input.adc.sit = [0, 7, null, 30, 100, 255]
  input.orientation = { sit: [{ left: false, up: true, rotateDegree: 90 }] }
  const before = structuredClone(input)
  const pressure = { ...settings({ color: 0.75, filter: 0.1 }), dataStatus: 'replay' }
  const adc = { ...pressure, renderMetricMode: 'adc', threeAdcColor: 180 }
  const displayedPressure = process(input, pressure)
  assert.deepEqual(displayedPressure.pressure.sit, [0, 0, 0.1, 0.2, 1.2, null])

  const displayedAdc = process(input, adc)
  assert.equal(displayedAdc.mode, 'adc')
  assert.equal(displayedAdc.unit, 'ADC')
  assert.deepEqual(displayedAdc.adc.sit, input.adc.sit)
  assert.deepEqual(displayedAdc.dimensions, input.dimensions)
  assert.deepEqual(displayedAdc.orientation, input.orientation)
  assert.equal(process(input, adc), null)
  assert.deepEqual(process(input, pressure), displayedPressure)
  assert.deepEqual(input, before)

  const adcSettings = getThreeDisplaySettings(adc)
  assert.equal(adcSettings.colorLimit, 180)
  assert.equal(adcSettings.height, 1.6)
  assert.equal(adcSettings.filter, 0)
  assert.equal(adcSettings.gauss, 0)
  assert.equal(getThreeDisplaySettings(pressure).colorLimit, 0.75)
})

test('ADC-only and pressure-only 3D frames cannot borrow cells from the other rendering mode', () => {
  const process = createThreeDisplayProcessor()
  const dimensions = { back: { width: 2, height: 2 } }
  const adcMode = { ...store(), renderMetricMode: 'adc' }
  const pressureOnly = { pressure: { back: [1, 2, 3, 4] }, dimensions }
  const rawOnly = { adc: { back: [20, 40, 60, 80] }, dimensions }
  assert.deepEqual(process(pressureOnly, adcMode).adc, {})
  assert.deepEqual(process(rawOnly, store()).pressure, {})
  assert.deepEqual(process(rawOnly, adcMode).adc.back, [20, 40, 60, 80])
  assert.deepEqual(process(pressureOnly, store()).pressure.back, [1, 2, 3, 4])
})
