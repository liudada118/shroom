import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { prepareEndiBackModelAdc } from '../client/src/util/chairModelDisplay.js'
import { isEndiBackVisibleCell, isEndiBackPointVisible } from '../client/src/util/endiBackVisibleMask.js'

const require = createRequire(import.meta.url)
const { endiBack1024 } = require('../util/line.js')
const { processFullAlgorithmItem, buildRawDisplayAdc } = require('../util/fullAlgorithmProcessor.js')

function legacyModel(raw) {
  const display = endiBack1024(raw)
  const horizontal = []
  for (let row = 0; row < 64; row++) horizontal.push(...display.slice(row * 50, row * 50 + 50).reverse())
  return horizontal.reverse()
}

test('backrest 3D rendering copy exactly matches all 3200 car上海 cells, including the head/body boundary', () => {
  const raw = Array.from({ length: 1024 }, (_, i) => (i * 73 + Math.floor(i / 32) * 19) % 251)
  const canonical = buildRawDisplayAdc('endi-back', { algorithmRawFrame: raw }, 3).flat()
  const before = canonical.slice()
  assert.deepEqual(prepareEndiBackModelAdc(canonical, 64, 50), legacyModel(raw))
  assert.deepEqual(canonical, before)
})

test('backrest shoulder contour has 2678 visible cells and excludes padded model points', () => {
  let visible = 0
  for (let row = 0; row < 64; row++) {
    for (let col = 0; col < 50; col++) {
      if (isEndiBackVisibleCell(row, col)) visible++
    }
  }
  assert.equal(visible, 2678)
  assert.equal(isEndiBackPointVisible(0, 13.9), false)
  assert.equal(isEndiBackPointVisible(0, 14), true)
  assert.equal(isEndiBackPointVisible(18, 0), true)
  assert.equal(isEndiBackPointVisible(-0.1, 20), false)
  assert.equal(isEndiBackPointVisible(64, 20), false)
})

test('rendering never mutates native ADC, recorded matrices or formula metrics', () => {
  const raw = Array.from({ length: 1024 }, (_, i) => (i * 19) % 256)
  const item = processFullAlgorithmItem('endi-back', {
    algorithmRawFrame: raw, algorithmTimestampMs: 0, algorithmStreamId: 'backrest-model-test',
  }, new Map())
  const before = structuredClone(item)
  prepareEndiBackModelAdc(item.rawAdcArr, item.matrixMeta.width, item.matrixMeta.height)
  assert.deepEqual(item, before)
  assert.deepEqual(item.algorithmRawFrame, raw)
})

test('already declared car-shaped matrices retain the old model mapping and missing data stays missing', () => {
  const declared = Array.from({ length: 3200 }, (_, i) => i % 256)
  assert.deepEqual(prepareEndiBackModelAdc(declared, 50, 64), declared.slice().reverse())
  assert.deepEqual(prepareEndiBackModelAdc(Array(3200).fill(null), 64, 50), Array(3200).fill(null))
})

test('floating-point 3D smoothing is not rounded back to ADC integers by the view adapter', () => {
  const source = Array(3200).fill(12.125)
  const output = prepareEndiBackModelAdc(source, 64, 50)
  assert.ok(output.some(value => value === 12.125))
  assert.deepEqual(source, Array(3200).fill(12.125))
})
