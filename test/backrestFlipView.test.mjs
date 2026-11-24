import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  ENDI_BACK_PORTRAIT_LAYOUT, changeSeatDisplaySetting, getSeatDisplaySetting, getSeatDisplayTransform,
  normalizeBackrestDisplayFrame, orientSeatDisplayFrame,
} from '../client/src/util/seatDisplayDirection.js'
import { getEndiBackVisibleOutline } from '../client/src/util/endiBackVisibleMask.js'
import { prepareEndiBackPressureModel } from '../client/src/util/chairModelDisplay.js'
import { createThreeDisplayProcessor } from '../client/src/util/threeDisplayProcessing.js'

const require = createRequire(import.meta.url)
const { processFullAlgorithmItem } = require('../util/fullAlgorithmProcessor.js')
const key = 'endi-back'

function getBackrestFrame(layout = ENDI_BACK_PORTRAIT_LAYOUT) {
  return processFullAlgorithmItem(key, {
    algorithmTimestampMs: 0,
    backrestDisplayLayout: layout,
    algorithmPhysicalFrame: Array.from({ length: 32 }, (_, row) => Array.from({ length: 25 }, (_, col) => (
      Math.round(140 * Math.exp(-(((row - 21) / 3) ** 2 + ((col - 9) / 2) ** 2) / 2))
    ))),
  }, new Map())
}

function mirrorRows(values, width) {
  return Array.from({ length: values.length / width }, (_, row) => (
    values.slice(row * width, (row + 1) * width).reverse()
  )).flat()
}

test('backrest is portrait, with a horizontal flip of its 2D and 3D cells and upright outline', () => {
  const original = getBackrestFrame()
  const { width, height } = original.matrixMeta
  assert.equal(width, 50)
  assert.equal(height, 64)
  const initial = getSeatDisplaySetting(undefined, key)
  assert.deepEqual(initial, { rotateDegree: 0, left: false, up: true })
  assert.equal(orientSeatDisplayFrame(original, getSeatDisplayTransform(initial, key)), original)
  const mirrored = getSeatDisplayTransform(changeSeatDisplaySetting(initial, 'left', key), key)
  const view = orientSeatDisplayFrame(original, mirrored)
  assert.equal(view.algorithmMetrics, original.algorithmMetrics)
  assert.ok(original.pressureArr.some(value => value > 0))
  assert.notDeepEqual(view.pressureArr, original.pressureArr)
  assert.equal(orientSeatDisplayFrame(view, mirrored), view)
  for (const field of ['arr', 'rawAdcArr', 'pressureArr', 'calibrationValidMask']) {
    assert.deepEqual(view[field], mirrorRows(original[field], width))
    assert.deepEqual(orientSeatDisplayFrame(view, getSeatDisplayTransform(initial, key))[field], original[field])
  }

  const originalOutline = getEndiBackVisibleOutline(width, height, original.seatDisplayDirection, original.backrestDisplayLayout)
  const outline = getEndiBackVisibleOutline(width, height, mirrored, view.backrestDisplayLayout)
  assert.deepEqual(outline, mirrorRows(originalOutline, width))
  assert.equal(outline.filter(Boolean).length, 2678)
  for (let col = 0; col < width; col++) {
    assert.equal(originalOutline[col], col >= 13 && col <= 33)
    assert.equal(outline[col], col >= 16 && col <= 36)
    assert.equal(outline[18 * width + col], true)
  }
  const processor = createThreeDisplayProcessor()
  const frame = processor({
    pressure: { back: view.pressureArr },
    dimensions: { back: { width, height } },
    orientation: { back: [getSeatDisplaySetting(mirrored, key)] },
    endiBackOutline: outline,
  }, { dataStatus: 'replay', settingValue: { gauss: 0, filter: 0 } })
  assert.equal(frame.endiBackOutline, outline)
  assert.deepEqual(frame.pressure.back, view.pressureArr)
  const model = prepareEndiBackPressureModel(frame.pressure.back, width, height)
  const defaultModel = prepareEndiBackPressureModel(original.pressureArr, width, height)
  assert.deepEqual(model, mirrorRows(defaultModel, width))
  assert.deepEqual(prepareEndiBackPressureModel(outline, width, height),
    mirrorRows(prepareEndiBackPressureModel(originalOutline, width, height), width))
  const landscape = getBackrestFrame(null)
  assert.deepEqual(defaultModel, prepareEndiBackPressureModel(landscape.pressureArr, 64, 50))
})

test('stale quarter turns keep a new backrest frame at width 50 and height 64', () => {
  const original = getBackrestFrame()
  const setting = getSeatDisplaySetting({ rotateDegree: 90, left: false }, key)
  const view = orientSeatDisplayFrame(original, getSeatDisplayTransform(setting, key))
  assert.deepEqual(view.matrixMeta, original.matrixMeta)
  assert.equal(view.seatDisplayDirection.rotateDegree, 0)
  assert.deepEqual(view.pressureArr, mirrorRows(original.pressureArr, 50))
})

test('old head-at-left records display upright while keeping named backrest flip settings and saved values', () => {
  const oldFrame = getBackrestFrame(null)
  const portrait = getBackrestFrame()
  for (const setting of [undefined, { left: false }, { up: false }, { left: false, up: false }, { rotateDegree: 180, left: false }]) {
    const recorded = orientSeatDisplayFrame(oldFrame, setting)
    const before = structuredClone(recorded)
    const rendered = normalizeBackrestDisplayFrame(recorded)
    const liveEquivalent = orientSeatDisplayFrame(portrait, setting)
    assert.deepEqual(rendered.matrixMeta, portrait.matrixMeta)
    assert.equal(rendered.backrestDisplayLayout, ENDI_BACK_PORTRAIT_LAYOUT)
    assert.equal(normalizeBackrestDisplayFrame(rendered), rendered)
    for (const field of ['arr', 'rawAdcArr', 'pressureArr', 'calibrationValidMask']) {
      assert.deepEqual(rendered[field], liveEquivalent[field])
    }
    assert.equal(rendered.algorithmMetrics, recorded.algorithmMetrics)
    assert.deepEqual(recorded, before)
  }
})

test('saved landscape selection coordinates follow the portrait view while new selections stay in place', () => {
  const legacyRegion = { name: 'saved', xStart: 9, xEnd: 17, yStart: 5, yEnd: 11, width: 64, height: 50 }
  const portraitRegion = { name: 'new', xStart: 7, xEnd: 14, yStart: 20, yEnd: 28, width: 50, height: 64 }
  const original = getBackrestFrame(null)
  const select = { regions: [legacyRegion, portraitRegion] }
  const transposed = normalizeBackrestDisplayFrame({ ...original, select })
  assert.deepEqual(transposed.select.regions[0], {
    name: 'saved', xStart: 5, xEnd: 11, yStart: 9, yEnd: 17, width: 50, height: 64,
  })
  assert.equal(transposed.select.regions[1], portraitRegion)
  const reflected = normalizeBackrestDisplayFrame({ ...orientSeatDisplayFrame(original, { left: false }), select })
  assert.deepEqual(reflected.select.regions[0], {
    name: 'saved', xStart: 39, xEnd: 45, yStart: 47, yEnd: 55, width: 50, height: 64,
  })
  assert.equal(reflected.select.regions[1], portraitRegion)
})

test('legacy rectangular backrest views retain their saved quarter-turn model mapping', () => {
  const original = getBackrestFrame(null)
  const { width, height } = original.matrixMeta
  const mirrored = changeSeatDisplaySetting(getSeatDisplaySetting(undefined, key), 'left', key)
  const view = orientSeatDisplayFrame(original, getSeatDisplayTransform(mirrored, key))
  const rotation = getSeatDisplayTransform(changeSeatDisplaySetting(mirrored, 'rotate', key), key)
  const turned = orientSeatDisplayFrame(view, rotation)
  assert.strictEqual(turned.matrixMeta.width, height)
  assert.strictEqual(turned.matrixMeta.height, width)
  const expected = Array.from({ length: width }, (_, row) => Array.from({ length: height }, (_, col) => (
    view.pressureArr[(height - 1 - col) * width + row]
  ))).flat()
  assert.deepEqual(turned.pressureArr, expected)
  assert.deepEqual(orientSeatDisplayFrame(turned, undefined).pressureArr, original.pressureArr)
  const outline = getEndiBackVisibleOutline(height, width, rotation)
  const model = prepareEndiBackPressureModel(turned.pressureArr, height, width, true)
  const modelOutline = prepareEndiBackPressureModel(outline, height, width, true)
  assert.equal(modelOutline.filter(Boolean).length, 2678)
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const displayIndex = (width - 1 - col) * height + height - 1 - row
      assert.equal(model[row * width + col], turned.pressureArr[displayIndex])
      assert.equal(modelOutline[row * width + col], outline[displayIndex])
    }
  }
})
