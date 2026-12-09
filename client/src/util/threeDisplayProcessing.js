import { PRESSURE_VISUALIZATION_UNIT } from './pressureVisualization.js'

// Separable Gaussian convolution keeps calibrated decimals; the legacy blur rounds to ADC integers.
export function blurThreeMatrix(values, width, height, sigma) {
  if (sigma <= 0) return [...values]
  const radius = Math.ceil(sigma * 3)
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma ** 2)))
  const total = kernel.reduce((sum, weight) => sum + weight, 0)
  const horizontal = new Array(values.length).fill(0)
  const result = new Array(values.length).fill(0)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let offset = -radius; offset <= radius; offset++) {
        const sourceX = Math.max(0, Math.min(width - 1, x + offset))
        horizontal[y * width + x] += values[y * width + sourceX] * kernel[offset + radius] / total
      }
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let offset = -radius; offset <= radius; offset++) {
        const sourceY = Math.max(0, Math.min(height - 1, y + offset))
        result[y * width + x] += horizontal[sourceY * width + x] * kernel[offset + radius] / total
      }
    }
  }
  return result
}

export function getThreeDisplaySettings(store) {
  const settings = store.settingValue || {}
  const isAdc = store.renderMetricMode === 'adc'
  const height = Number(settings.height) || 1
  return {
    colorLimit: isAdc
      ? Math.max(1, Math.min(255, Number(store.threeAdcColor) || 255))
      : Math.max(0.001, Math.min(60, Number(settings.color) || 1)),
    // ADC counts span a much larger numerical range than pressure in N/cm².
    height: isAdc ? height * 0.02 : height,
    filter: isAdc ? 0 : Math.max(0, Math.min(60, Number(settings.filter) || 0)),
    gauss: isAdc ? 0 : Math.max(0, Math.min(4, Number(settings.gauss) || 0)),
    autoColor: Number(settings.autoColor) > 0 ? 1 : 0,
    mode: isAdc ? 'adc' : 'pressure',
    unit: isAdc ? 'ADC' : PRESSURE_VISUALIZATION_UNIT,
  }
}

export function prepareRawAdcDisplayMatrix(values, width, height) {
  if (!Array.isArray(values) || values.length !== width * height) return null
  return values.map(value => Number.isFinite(value) ? value : null)
}

export function createThreeDisplayProcessor() {
  let previousFrame
  let previousMode
  let previousFilter
  let previousGauss

  return (frame, store) => {
    const { filter, gauss, mode, unit } = getThreeDisplaySettings(store)
    if (frame === previousFrame && mode === previousMode && filter === previousFilter && gauss === previousGauss) return null
    const matrices = {}
    const adc = {}
    for (const [key, values] of Object.entries(frame?.adc || {})) {
      const { width, height } = frame.dimensions?.[key] || {}
      const source = prepareRawAdcDisplayMatrix(values, width, height)
      if (source) adc[key] = source
    }
    for (const [key, values] of Object.entries(frame?.pressure || {})) {
      const { width, height } = frame.dimensions?.[key] || {}
      if (!width || !height || !Array.isArray(values) || values.length !== width * height) continue
      const raw = prepareRawAdcDisplayMatrix(values, width, height)
      const gated = raw.map(value => value === null ? null : value >= filter ? Math.max(0, value) : 0)
      matrices[key] = blurThreeMatrix(gated.map(value => value ?? 0), width, height, gauss)
        .map((value, index) => gated[index] === null ? null : value)
    }
    previousFrame = frame
    previousMode = mode
    previousFilter = filter
    previousGauss = gauss
    // Only the calibrated pressure's 3D copy is filtered/smoothed. The 2D
    // pressure grid, physical summaries and original ADC remain untouched.
    return {
      adc, pressure: matrices, sourcePressure: frame?.pressure || {}, force: {}, mode, unit,
      dimensions: frame?.dimensions, orientation: frame?.orientation, endiBackOutline: frame?.endiBackOutline,
    }
  }
}
