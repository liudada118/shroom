import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  isEndiBackVisibleCell,
  isEndiBackVisibleIndex,
  isEndiBackPointVisible,
} from '../client/src/util/endiBackVisibleMask.js'

const require = createRequire(import.meta.url)
const { buildRawDisplayAdc, processFullAlgorithmItem } = require('../util/fullAlgorithmProcessor.js')

test('canonical backrest mask follows the actual rotated native ADC coordinates', () => {
  const raw = Array.from({ length: 1024 }, (_, index) => (index * 73 + Math.floor(index / 32) * 19) % 251)
  const input = { algorithmRawFrame: raw }
  const native = buildRawDisplayAdc('endi-back', input, 0)
  const canonical = buildRawDisplayAdc('endi-back', input, 3)
  let visible = 0
  for (let row = 0; row < 50; row++) {
    for (let col = 0; col < 64; col++) {
      const nativeRow = col
      const nativeCol = 49 - row
      assert.equal(canonical[row][col], native[nativeRow][nativeCol])
      const expected = nativeRow >= 18 || (nativeCol >= 16 && nativeCol <= 36)
      assert.equal(isEndiBackVisibleCell(row, col, 64, 50), expected)
      assert.equal(isEndiBackVisibleIndex(row * 64 + col, 64, 50), expected)
      if (expected) visible++
    }
  }
  assert.equal(visible, 2678)
})

test('legacy backrest retains its original 2678-cell shoulder outline', () => {
  let visible = 0
  for (let row = 0; row < 64; row++) {
    for (let col = 0; col < 50; col++) {
      const expected = row >= 18 || (col >= 14 && col <= 34)
      assert.equal(isEndiBackVisibleCell(row, col, 50, 64), expected)
      if (expected) visible++
    }
  }
  assert.equal(visible, 2678)
  assert.equal(isEndiBackPointVisible(12.99, 17.99, 64, 50), false)
  assert.equal(isEndiBackPointVisible(13, 17.99, 64, 50), true)
  assert.equal(isEndiBackPointVisible(33.99, 17.99, 64, 50), true)
  assert.equal(isEndiBackPointVisible(34, 17.99, 64, 50), false)
  assert.equal(isEndiBackPointVisible(34, 18, 64, 50), true)
})

test('hiding padding leaves acquired matrices, raw ADC, calibration results and index positions untouched', () => {
  const raw = Array.from({ length: 1024 }, (_, index) => (index * 19) % 256)
  const item = processFullAlgorithmItem('endi-back', {
    algorithmRawFrame: raw, algorithmTimestampMs: 0, algorithmStreamId: 'mask-test',
  }, new Map())
  const before = structuredClone(item)
  const indices = item.rawAdcArr.map((_, index) => index)
  const visibleIndices = indices.filter(index => isEndiBackVisibleIndex(index, 64, 50))
  assert.equal(visibleIndices.length, 2678)
  assert.ok(visibleIndices.some(index => index > 3000))
  assert.equal(item.rawAdcArr.length, 3200)
  assert.deepEqual(item, before)
  assert.deepEqual(item.algorithmRawFrame, raw)
})

test('other sensor shapes are never cropped by the Endi backrest display mask', () => {
  for (const [width, height] of [[32, 32], [46, 46], [64, 64]]) {
    for (let row = 0; row < height; row++) {
      for (let col = 0; col < width; col++) {
        assert.equal(isEndiBackVisibleCell(row, col, width, height), true)
        assert.equal(isEndiBackVisibleIndex(row * width + col, width, height), true)
        assert.equal(isEndiBackPointVisible(row, col, width, height), true)
      }
    }
  }
})
