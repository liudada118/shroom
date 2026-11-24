import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { buildPressureDigitPalette, formatPressureCell } from '../client/src/util/pressureDigitAtlas.js'
import { prepareEndiBackPressureModel, isEndiBackPressureModelPointVisible } from '../client/src/util/chairModelDisplay.js'
import { interpolatePressureDisplay, isPressureDisplayCellVisible } from '../client/src/util/pressureDisplayInterpolation.js'
import { isEndiBackVisibleCell } from '../client/src/util/endiBackVisibleMask.js'

const require = createRequire(import.meta.url)
const formula = require('../calibration/seatBackrestPressure_v2.12.0.js')

test('pressure digits retain three decimals and values above the color range without atlas clipping', () => {
  const values = [0, 0.001, 0.012, 0.345, 4.095, 4.096, 60.123, 999.123, null, NaN]
  const before = values.slice()
  const palette = buildPressureDigitPalette(values)
  assert.deepEqual(palette.indices.map(index => palette.entries[index].text),
    ['0.000', '0.001', '0.012', '0.345', '4.095', '4.096', '60.123', '999.123', '—', '—'])
  assert.deepEqual(values, before)
  assert.equal(formatPressureCell(undefined), '—')
  assert.notEqual(palette.indices[4], palette.indices[5])
})

test('a complete 64x64 pressure frame fits the atlas without losing unique cell values', () => {
  const values = Array.from({ length: 4096 }, (_, i) => i / 1000 + 20)
  const palette = buildPressureDigitPalette(values)
  assert.equal(palette.entries.length, 4096)
  assert.deepEqual(palette.indices.map(index => palette.entries[index].text), values.map(value => value.toFixed(3)))
})

test('backrest model uses each calibrated pressure cell once with its native physical coordinates', () => {
  const canonical = Array.from({ length: 3200 }, (_, i) => i / 1000)
  const before = canonical.slice()
  const model = prepareEndiBackPressureModel(canonical, 64, 50)
  for (let row = 0; row < 64; row++) {
    for (let col = 0; col < 50; col++) {
      assert.equal(model[row * 50 + col], canonical[(49 - col) * 64 + 63 - row])
    }
  }
  assert.deepEqual(model.slice().sort((a, b) => a - b), canonical.slice().sort((a, b) => a - b))
  assert.deepEqual(canonical, before)
  assert.deepEqual(prepareEndiBackPressureModel(Array(3200).fill(null), 64, 50), Array(3200).fill(null))
})

test('pressure model contour follows the same native 2678 cells as the canonical 2D mask', () => {
  let visible = 0
  for (let row = 0; row < 64; row++) for (let col = 0; col < 50; col++) {
    const expected = row >= 18 || (col >= 16 && col <= 36)
    assert.equal(isEndiBackPressureModelPointVisible(row, col), expected)
    if (expected) visible++
  }
  assert.equal(visible, 2678)
  assert.equal(isEndiBackPressureModelPointVisible(-0.1, 20), false)
  assert.equal(isEndiBackPressureModelPointVisible(64, 20), false)
})

test('3D subdivision retains every pressure anchor, including asymmetric corner and final-column hotspots', () => {
  for (const [width, height] of [[46, 46], [50, 64]]) {
    const values = Array.from({ length: width * height }, (_, i) => (i % 937) / 1000)
    values[width - 1] = 1.234
    values[values.length - width] = 2.345
    values[values.length - 1] = 3.456
    const before = values.slice()
    const refined = interpolatePressureDisplay(values, width, height, 2, 2)
    for (let row = 0; row < height; row++) for (let col = 0; col < width; col++) {
      assert.equal(refined[row * 2 * width * 2 + col * 2], values[row * width + col])
    }
    assert.equal(refined.at(-1), 3.456)
    assert.deepEqual(values, before)
  }
  assert.deepEqual(interpolatePressureDisplay([null], 1, 1, 2, 2), Array(4).fill(null))
})

test('real formula shoulder-edge and head/body-boundary pressures remain visible in 2D and 3D', () => {
  for (const fixture of ['head', 'full', 'boundary']) {
    const physical = Array.from({ length: 32 }, (_, row) => Array.from({ length: 25 }, (_, col) => {
      if (fixture === 'head' && row >= 9) return 0
      if (fixture === 'boundary' && (row < 8 || row > 10)) return 0
      return row < 9 ? (col >= 8 && col <= 18 ? 140 : 0) : 140
    }))
    const [result] = formula.calculateSensorSequence([{ physical, timestampMs: 0 }], 'new-backrest-32x25')
    const native = result.pointPressureKPa.map(row => row.map(value => value / 10))
    const canonical = Array.from({ length: 50 }, (_, row) => Array.from({ length: 64 }, (_, col) => native[col][49 - row])).flat()
    const model = prepareEndiBackPressureModel(canonical, 64, 50)
    const sourceSupport = interpolatePressureDisplay(model, 50, 64, 2, 2)
    let outsideOriginalMask = 0
    for (let row = 0; row < 64; row++) for (let col = 0; col < 50; col++) {
      const value = native[row][col]
      if (!(value > 0)) continue
      const canonicalRow = 49 - col
      const canonicalCol = row
      const outline2D = isEndiBackVisibleCell(canonicalRow, canonicalCol, 64, 50)
      assert.equal(isPressureDisplayCellVisible(outline2D, canonical[canonicalRow * 64 + canonicalCol]), true)
      if (!outline2D) outsideOriginalMask++
      const modelRow = 63 - row
      const outline3D = isEndiBackPressureModelPointVisible(row, col)
      const support = sourceSupport[(modelRow * 2) * 100 + col * 2]
      assert.equal(support, value)
      assert.equal(isPressureDisplayCellVisible(outline3D, support), true)
    }
    assert.equal(outsideOriginalMask, fixture === 'head' ? 34 : fixture === 'full' ? 62 : 30)
  }
  // Gaussian spill with zero source pressure must not reveal rectangular padding.
  assert.equal(isPressureDisplayCellVisible(false, 0), false)
  assert.equal(isPressureDisplayCellVisible(false, null), false)
})
