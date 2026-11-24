// Visual subdivision only: keep every calibrated cell as an exact anchor,
// including the final row/column, and retain floating-point pressure values.
export function isPressureDisplayCellVisible(visibleByOutline, sourcePressure) {
  return Boolean(visibleByOutline) || (Number.isFinite(sourcePressure) && sourcePressure > 0)
}

function mixPressure(left, right, ratio) {
  if (!Number.isFinite(left)) return null
  if (!ratio) return left
  return Number.isFinite(right) ? left * (1 - ratio) + right * ratio : null
}

export function interpolatePressureDisplay(values, width, height, scaleX, scaleY) {
  if (![width, height, scaleX, scaleY].every(value => Number.isInteger(value) && value > 0)) return []
  const outputWidth = width * scaleX
  const outputHeight = height * scaleY
  if (!Array.isArray(values) || values.length !== width * height) return Array(outputWidth * outputHeight).fill(null)
  return Array.from({ length: outputWidth * outputHeight }, (_, index) => {
    const x = index % outputWidth / scaleX
    const y = Math.floor(index / outputWidth) / scaleY
    const left = Math.floor(x)
    const top = Math.floor(y)
    const right = Math.min(left + 1, width - 1)
    const bottom = Math.min(top + 1, height - 1)
    const dx = x - left
    const dy = y - top
    const topValue = mixPressure(values[top * width + left], values[top * width + right], dx)
    if (!dy) return topValue
    const bottomValue = mixPressure(values[bottom * width + left], values[bottom * width + right], dx)
    return mixPressure(topValue, bottomValue, dy)
  })
}
