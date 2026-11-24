// All frames now reach 2D, downloads and this model in the same canonical
// display coordinates. Keep car上海's model mapping; never compensate a source
// orientation here, or the model will disagree with 2D and exported selections.
export function prepareChairModelAdc(values, width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return []
  if (!Array.isArray(values) || values.length !== width * height) return Array(width * height).fill(null)
  return Array.from({ length: values.length }, (_, index) => {
    const row = Math.floor(index / width)
    const column = index % width
    const sourceRow = height - 1 - row
    // Other model surfaces retain their existing coordinate mapping.
    return values[sourceRow * width + width - 1 - column]
  })
}

// The complete kernel's backrest uses the native 32x25 grid. car上海's model
// used a narrow wired head shifted one physical column left. Rebuild that view
// from physical samples so the head/body interpolation boundary also matches;
// this must never be written back to the canonical ADC or calibration input.
export function prepareEndiBackModelAdc(values, width, height) {
  if (width !== 64 || height !== 50) return prepareChairModelAdc(values, 50, 64)
  if (!Array.isArray(values) || values.length !== width * height || !values.some(Number.isFinite)) {
    return Array(3200).fill(null)
  }
  // Undo the canonical 270° display turn on this rendering copy.
  const physical = Array.from({ length: 32 }, (_, row) => Array.from({ length: 25 }, (_, col) => (
    values[(height - 1 - col * 2) * width + row * 2]
  )))
  const legacy = physical.map((row, r) => r < 9
    ? row.map((_, c) => c >= 7 && c <= 17 ? row[c + 1] : 0)
    : row.slice())
  const grid = Array.from({ length: 64 }, () => Array(50).fill(0))
  for (let r = 0; r < 32; r++) {
    for (let c = 0; c < 25; c++) {
      const value = Number(legacy[r][c]) || 0
      const right = c < 24 ? Number(legacy[r][c + 1]) || 0 : 0
      grid[r * 2][c * 2] = value
      grid[r * 2][c * 2 + 1] = (value + right) / 2
    }
  }
  for (let r = 0; r < 32; r++) {
    for (let c = 0; c < 50; c++) {
      grid[r * 2 + 1][c] = (grid[r * 2][c] + (r < 31 ? grid[r * 2 + 2][c] : 0)) / 2
    }
  }
  const integerSource = physical.every(row => row.every(Number.isInteger))
  // Match the old wire interpolation for raw frames, retaining sub-ADC
  // precision when the input is already a smoothed 3D display copy.
  const display = grid.map((row, r) => row.map((value, c) => r < 18 && (c < 14 || c > 34)
    ? 0 : integerSource ? Math.trunc(value) : value).reverse()).flat()
  // car上海: horizontal display reflection followed by its model transform.
  return prepareChairModelAdc(display, 50, 64)
}

// Pressure is already calibrated on every interpolated cell. Undo the
// canonical turn and apply the model's vertical direction using indices only;
// unlike the ADC legacy view, no cells may be reconstructed or interpolated.
export function prepareEndiBackPressureModel(values, width, height, transpose = width === 64) {
  if (!transpose) return prepareChairModelAdc(values, width, height)
  if (width * height !== 3200 || !Array.isArray(values) || values.length !== 3200) {
    return Array(3200).fill(null)
  }
  return Array.from({ length: 3200 }, (_, index) => {
    const row = Math.floor(index / height)
    const col = index % height
    return values[(height - 1 - col) * width + width - 1 - row]
  })
}

export function isEndiBackPressureModelPointVisible(row, col) {
  if (!Number.isFinite(row) || !Number.isFinite(col)) return false
  if (row < 0 || row >= 64 || col < 0 || col >= 50) return false
  return Math.floor(row) >= 18 || (Math.floor(col) >= 16 && Math.floor(col) <= 36)
}
