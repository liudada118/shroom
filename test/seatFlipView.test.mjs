import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { changeSeatDisplaySetting, getSeatDisplaySetting, getSeatDisplayTransform, orientSeatDisplayFrame } from '../client/src/util/seatDisplayDirection.js'
import { prepareCalibratedPressureMatrix } from '../client/src/util/pressureVisualization.js'
import { createThreeDisplayProcessor } from '../client/src/util/threeDisplayProcessing.js'

const require = createRequire(import.meta.url)
const { processFullAlgorithmItem } = require('../util/fullAlgorithmProcessor.js')
const fixture = () => processFullAlgorithmItem('endi-sit', {
  algorithmTimestampMs: 0,
  algorithmPhysicalFrame: Array.from({ length: 23 }, (_, row) => Array.from({ length: 23 }, (_, col) => (
    Math.round(140 * Math.exp(-(((row - 6) / 3) ** 2 + ((col - 11) / 2) ** 2) / 2))
  ))),
}, new Map())

function display(item, setting) {
  return orientSeatDisplayFrame(item, getSeatDisplayTransform(setting))
}

test('seat flips and rotations move raw ADC and real calibrated cells together, with no cumulative transform', () => {
  const item = fixture()
  const width = item.matrixMeta.width
  const atStart = getSeatDisplaySetting()
  assert.equal(display(item, atStart), item)
  const vertical = changeSeatDisplaySetting(atStart, 'up')
  const flipped = display(item, vertical)
  assert.ok(item.pressureArr.some(value => value > 0))
  assert.notDeepEqual(flipped.pressureArr, item.pressureArr)
  assert.equal(flipped.algorithmMetrics, item.algorithmMetrics)
  for (const name of ['arr', 'rawAdcArr', 'pressureArr', 'calibrationValidMask']) {
    const expected = Array.from({ length: width }, (_, row) => (
      item[name].slice((width - 1 - row) * width, (width - row) * width)
    )).flat()
    assert.deepEqual(flipped[name], expected)
    assert.deepEqual(display(flipped, atStart)[name], item[name])
    assert.deepEqual(display(item, changeSeatDisplaySetting(vertical, 'up'))[name], item[name])
  }

  const turned = display(flipped, changeSeatDisplaySetting(vertical, 'rotate'))
  const expected = Array.from({ length: width }, (_, y) => (
    Array.from({ length: width }, (_, x) => flipped.pressureArr[x * width + width - 1 - y])
  )).flat()
  assert.deepEqual(turned.pressureArr, expected)
})

test('a frame already directed by acquisition is not flipped again when passed to 2D and 3D', () => {
  const item = fixture()
  const width = item.matrixMeta.width
  const setting = changeSeatDisplaySetting(getSeatDisplaySetting(), 'left')
  const saved = display(item, setting)
  const refreshed = display(saved, setting)
  assert.equal(refreshed, saved)
  assert.deepEqual(saved.pressureArr.slice(0, width), item.pressureArr.slice(0, width).reverse())
  const pressure = prepareCalibratedPressureMatrix(refreshed.pressureArr, width, width)
  const three = createThreeDisplayProcessor()({
    pressure: { sit: pressure },
    dimensions: { sit: { width, height: width } },
    orientation: { sit: refreshed.seatDisplayDirection },
  }, { dataStatus: 'realtime', settingValue: { gauss: 0, filter: 0, coherent: 1 } })
  assert.deepEqual(three.pressure.sit, pressure)
  assert.equal(saved.pressureArr.indexOf(Math.max(...saved.pressureArr)) % width,
    width - 1 - item.pressureArr.indexOf(Math.max(...item.pressureArr)) % width)
})
