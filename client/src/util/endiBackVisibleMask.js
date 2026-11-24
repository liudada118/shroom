import { ENDI_BACK_PORTRAIT_LAYOUT, getCanonicalDisplayIndexMap } from './seatDisplayDirection.js'

export function isEndiBackVisibleCell(row, col, width = 50, height = 64) {
  const r = Number(row)
  const c = Number(col)
  if (!Number.isFinite(r) || !Number.isFinite(c)) return true
  const legacyLayout = width === 50 && height === 64
  const canonicalLayout = width === 64 && height === 50
  if (!legacyLayout && !canonicalLayout) return true
  if (r < 0 || r >= height || c < 0 || c >= width) return false

  // The native head occupies physical columns 8..18. On the interpolated
  // 270-degree canonical view its 21 visible sample columns become rows
  // 13..33, while the first 18 native rows become the left-hand columns.
  // Keep this as a view mask: the full ADC matrix and its indices stay intact.
  if (canonicalLayout) return c >= 18 || (r >= 13 && r <= 33)

  // The top 9 physical rows only have 11 wired columns centered on the backrest.
  // With the current 2x linear interpolation this maps to rows 0..17 and columns 14..34.
  if (r < 18) {
    return c >= 14 && c <= 34
  }

  return true
}

export function getEndiBackVisibleOutline(width, height, direction, layout) {
  const swap = direction?.rotateDegree % 180 === 90
  const sourceWidth = swap ? height : width
  const sourceHeight = swap ? width : height
  const isPortrait = layout === ENDI_BACK_PORTRAIT_LAYOUT && sourceWidth === 50 && sourceHeight === 64
  return getCanonicalDisplayIndexMap(width, height, direction)
    .map(index => {
      if (!isPortrait) return isEndiBackVisibleIndex(index, sourceWidth, sourceHeight)
      // The native formula's head spans columns 16..36. Its baseline
      // horizontal reflection puts those cells at columns 13..33.
      const column = index % sourceWidth
      return index >= 18 * sourceWidth || (column >= 13 && column <= 33)
    })
}

export function isEndiBackVisibleIndex(index, width = 50, height = 64) {
  const i = Number(index)
  if (!Number.isFinite(i) || i < 0) return true
  const row = Math.floor(i / width)
  const col = i % width
  return isEndiBackVisibleCell(row, col, width, height)
}

export function isEndiBackPointVisible(row, col, sourceWidth = 50, sourceHeight = 64) {
  const r = Number(row)
  const c = Number(col)
  if (!Number.isFinite(r) || !Number.isFinite(c)) return true
  if (!((sourceWidth === 50 && sourceHeight === 64)
    || (sourceWidth === 64 && sourceHeight === 50))) return true
  const sourceRow = Math.floor(r)
  const sourceCol = Math.floor(c)
  return isEndiBackVisibleCell(sourceRow, sourceCol, sourceWidth, sourceHeight)
}
