export const DEFAULT_SEAT_ROTATION = 270
export const ENDI_BACK_PORTRAIT_LAYOUT = 'car-shanghai-portrait'

const BACKREST_KEY = 'endi-back'

function normalizeRotation(value) {
  const degree = Number(value)
  if (!Number.isFinite(degree)) return 0
  return ((Math.round(degree / 90) * 90) % 360 + 360) % 360
}

function normalizeTransform(direction) {
  return {
    rotateDegree: normalizeRotation(direction?.rotateDegree),
    left: direction?.left !== false,
    up: direction?.up !== false,
  }
}

export function getSeatDisplayTransform(setting, key) {
  if (key === BACKREST_KEY) return normalizeTransform({ ...setting, left: setting?.left !== true })
  return normalizeTransform({
    ...setting,
    rotateDegree: (setting?.rotateDegree ?? DEFAULT_SEAT_ROTATION) - DEFAULT_SEAT_ROTATION,
  })
}

export function getSeatDisplaySetting(transform, key) {
  const direction = normalizeTransform(transform)
  if (key === BACKREST_KEY) return { ...direction, left: !direction.left }
  return { ...direction, rotateDegree: normalizeRotation(direction.rotateDegree + DEFAULT_SEAT_ROTATION) }
}

export function changeSeatDisplaySetting(setting, action, key) {
  const direction = getSeatDisplayTransform(setting, key)
  if (action === 'rotate') {
    // Rotating the displayed surface also rotates its reflection axes.
    const step = key === BACKREST_KEY ? 90 : -90
    return getSeatDisplaySetting({ left: direction.up, up: direction.left, rotateDegree: direction.rotateDegree + step }, key)
  }
  const axis = action === 'left' ? 'left' : 'up'
  return getSeatDisplaySetting({ ...direction, [axis]: !direction[axis] }, key)
}

function rotatePoint(x, y, width, height, turns) {
  if (turns === 1) return [height - 1 - y, x]
  if (turns === 2) return [width - 1 - x, height - 1 - y]
  if (turns === 3) return [y, width - 1 - x]
  return [x, y]
}

export function getCanonicalDisplayIndexMap(width, height, transform) {
  const direction = normalizeTransform(transform)
  const turns = direction.rotateDegree / 90
  const canonicalWidth = turns % 2 ? height : width
  return Array.from({ length: width * height }, (_, index) => {
    const col = index % width
    const row = Math.floor(index / width)
    const [x, y] = rotatePoint(direction.left ? col : width - 1 - col,
      direction.up ? row : height - 1 - row, width, height, (4 - turns) % 4)
    return y * canonicalWidth + x
  })
}

function remapDisplayGrid(item, targetToSource, width, height) {
  const next = { ...item, matrixMeta: { ...item.matrixMeta, width, height } }
  for (const field of ['arr', 'rawAdcArr', 'pressureArr', 'forceArr', 'pointAreaArr', 'calibrationValidMask']) {
    const values = item[field]
    if (!Array.isArray(values) || values.length !== targetToSource.length) continue
    next[field] = targetToSource.map(index => values[index])
  }
  return next
}

export function normalizeBackrestDisplayFrame(item) {
  const { width, height } = item?.matrixMeta || {}
  if (item?.backrestDisplayLayout === ENDI_BACK_PORTRAIT_LAYOUT
    || width !== 64 || height !== 50 || !Array.isArray(item.arr) || item.arr.length !== width * height) return item

  const direction = normalizeTransform(item.seatDisplayDirection)
  if (direction.rotateDegree % 180) direction.rotateDegree = 0
  // Transpose the old head-at-left grid so the head is at the top. A single
  // saved reflection changes axes in the transpose. Reverse both target axes
  // in that case so the recorded left/up settings retain their named meaning.
  const invertAxes = direction.left !== direction.up
  const targetToSource = Array.from({ length: width * height }, (_, index) => {
    const column = index % height
    const row = Math.floor(index / height)
    return invertAxes ? (height - 1 - column) * width + width - 1 - row : column * width + row
  })
  const next = remapDisplayGrid(item, targetToSource, height, width)
  next.seatDisplayDirection = direction
  next.backrestDisplayLayout = ENDI_BACK_PORTRAIT_LAYOUT

  const normalizeRegion = (region) => {
    if (!region || (region.width === height && region.height === width)) return region
    const { xStart, xEnd, yStart, yEnd } = region
    if (![xStart, xEnd, yStart, yEnd].every(Number.isInteger)
      || xStart < 0 || yStart < 0 || xEnd > width || yEnd > height || xEnd <= xStart || yEnd <= yStart) return region
    return {
      ...region,
      xStart: invertAxes ? height - yEnd : yStart,
      xEnd: invertAxes ? height - yStart : yEnd,
      yStart: invertAxes ? width - xEnd : xStart,
      yEnd: invertAxes ? width - xStart : xEnd,
      width: height,
      height: width,
    }
  }
  if (item.select) {
    next.select = Array.isArray(item.select.regions)
      ? { ...item.select, regions: item.select.regions.map(normalizeRegion) }
      : normalizeRegion(item.select)
  }
  return next
}

// Start from the recorded grid for every render. Map its coordinates through
// the canonical pose so changing the view cannot accumulate transforms.
export function orientSeatDisplayFrame(item, targetTransform) {
  const width = Number(item?.matrixMeta?.width)
  const height = Number(item?.matrixMeta?.height)
  if (![width, height].every(size => Number.isInteger(size) && size > 0)
    || !Array.isArray(item.arr) || item.arr.length !== width * height) return item

  const from = normalizeTransform(item.seatDisplayDirection)
  const to = normalizeTransform(targetTransform)
  // The backrest's saved portrait view only allows turns that keep its 50×64 grid.
  if (item.backrestDisplayLayout === ENDI_BACK_PORTRAIT_LAYOUT && to.rotateDegree % 180 !== 0) {
    to.rotateDegree = 0
  }
  if (from.rotateDegree === to.rotateDegree && from.left === to.left && from.up === to.up) return item

  const swap = (from.rotateDegree - to.rotateDegree) % 180 !== 0
  const targetWidth = swap ? height : width
  const targetHeight = swap ? width : height
  const sourceByCanonicalIndex = Array(item.arr.length)
  getCanonicalDisplayIndexMap(width, height, from).forEach((canonical, source) => {
    sourceByCanonicalIndex[canonical] = source
  })
  const targetToSource = getCanonicalDisplayIndexMap(targetWidth, targetHeight, to)
    .map(index => sourceByCanonicalIndex[index])
  const next = remapDisplayGrid(item, targetToSource, targetWidth, targetHeight)
  next.seatDisplayDirection = to
  return next
}
