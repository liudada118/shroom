import { getFullAlgorithmSummary, getPressureChartMetrics } from './fullAlgorithmMetrics.js'
import { prepareCalibratedPressureMatrix } from './pressureVisualization.js'

export function getCalibratedPressureGrid(item, width, height) {
  if (![width, height].every(value => Number.isInteger(value) && value > 0)) return []
  const available = item?.pressureDisplayAvailable !== false && item?.algorithmMetrics?.status !== 'unavailable'
  const values = available ? item?.pressureArr : null
  return prepareCalibratedPressureMatrix(values, width, height)
}

export function getCalibratedSurfaceMetrics(item, width, height, region = null, pressureGrid) {
  const validSize = [width, height].every(value => Number.isInteger(value) && value > 0)
  const { xStart, xEnd, yStart, yEnd } = region || { xStart: 0, xEnd: width, yStart: 0, yEnd: height }
  const fullSurface = !region || (xStart === 0 && yStart === 0 && xEnd === width && yEnd === height)
  const full = fullSurface ? getFullAlgorithmSummary(item?.algorithmMetrics) : null
  const saved = full?.available ? item.algorithmMetrics.summary : null
  const fallback = getPressureChartMetrics({
    pointPressureCount: saved?.activePointCount,
    avgPressureKPa: saved?.algorithmAveragePressureKPa,
    maxPressureKPa: saved?.maxPressureKPa,
  })
  const averageKPa = full?.algorithmAveragePressureKPa ?? fallback.algorithmAveragePressureKPa
  const maximumKPa = full?.maxPressureKPa ?? fallback.maxPressureKPa
  const grid = pressureGrid ?? getCalibratedPressureGrid(item, width, height)
  let hasGrid = validSize && grid.length === width * height
    && [xStart, xEnd, yStart, yEnd].every(Number.isInteger)
    && xStart >= 0 && yStart >= 0 && xEnd <= width && yEnd <= height
    && xEnd > xStart && yEnd > yStart
  let count = 0
  let sum = 0
  let maximum = 0
  let weightedX = 0
  let weightedY = 0

  if (hasGrid) {
    for (let y = yStart; y < yEnd; y++) {
      for (let x = xStart; x < xEnd; x++) {
        const pressure = grid[y * width + x]
        if (!Number.isFinite(pressure) || pressure < 0) {
          hasGrid = false
          continue
        }
        if (pressure === 0) continue
        count++
        sum += pressure
        maximum = Math.max(maximum, pressure)
        weightedX += x * pressure
        weightedY += y * pressure
      }
    }
  }

  const useGrid = hasGrid && item?.pressureDisplayAvailable !== false && item?.algorithmMetrics?.status !== 'unavailable'
  return {
    averagePressure: averageKPa == null
      ? (useGrid ? (count ? sum / count : 0) : null)
      : averageKPa * 0.1,
    maxPressure: maximumKPa == null ? (useGrid ? maximum : null) : maximumKPa * 0.1,
    activePointCount: full?.activePointCount ?? fallback.activePointCount ?? (useGrid ? count : null),
    center: useGrid && sum > 0 ? {
      x: width > 1 ? weightedX / sum / (width - 1) : 0.5,
      y: height > 1 ? weightedY / sum / (height - 1) : 0.5,
    } : null,
    forceN: full?.forceN ?? null,
    areaCm2: full?.areaCm2 ?? null,
  }
}
