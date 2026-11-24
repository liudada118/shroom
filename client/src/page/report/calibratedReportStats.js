import { getRawAdcValues, summarizeAdcValues } from '../../components/contrast/adcMetrics.js'
import { getCalibratedPressureGrid, getCalibratedSurfaceMetrics } from '../../util/calibratedSurfaceMetrics.js'

export function inferReportMatrixSize(matrix) {
  const length = matrix?.arr?.length || matrix?.pressureArr?.length || 0
  const width = Number(matrix?.matrixMeta?.width ?? matrix?.width ?? matrix?.col)
  const height = Number(matrix?.matrixMeta?.height ?? matrix?.height ?? matrix?.row)
  if (Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0) {
    return { width, height }
  }
  const side = Math.sqrt(length)
  if (Number.isInteger(side) && side > 0) return { width: side, height: side }
  return { width: length || 1, height: 1 }
}

function getSpacing(config, { width, height }) {
  const horizontal = config?.pointWidthDistance ?? 10
  const vertical = config?.pointHeightDistance ?? 10
  const transposed = width !== height && width === config?.pointLength
  return transposed ? { x: vertical, y: horizontal } : { x: horizontal, y: vertical }
}

function sliceValues(values, width, region) {
  if (!region) return values
  const sliced = []
  for (let row = region.yStart; row < region.yEnd; row++) {
    sliced.push(...values.slice(row * width + region.xStart, row * width + region.xEnd))
  }
  return sliced
}

function getFrameStats(matrix, size, spacing, grid, region = null) {
  const { width, height } = size
  const pressure = getCalibratedSurfaceMetrics(matrix, width, height, region, grid)
  const adc = summarizeAdcValues(
    sliceValues(getRawAdcValues(matrix || {}), width, region),
    region ? region.xEnd - region.xStart : width,
    region ? region.yEnd - region.yStart : height,
  )
  return {
    pAvg: pressure.averagePressure,
    pMax: pressure.maxPressure,
    forceSum: pressure.forceN,
    effectiveArea: pressure.areaCm2,
    effectivePoints: pressure.activePointCount,
    adcSum: adc.sum,
    adcMax: adc.max,
    copX: pressure.center ? (pressure.center.x - 0.5) * (width - 1) * spacing.x : null,
    copY: pressure.center ? (0.5 - pressure.center.y) * (height - 1) * spacing.y : null,
  }
}

function summarizeFrames(series, durationSeconds) {
  const means = ['pAvg', 'forceSum', 'effectiveArea', 'effectivePoints', 'adcSum', 'copX', 'copY']
  const peaks = ['pMax', 'adcMax']
  const summary = Object.fromEntries([...means, ...peaks].map(key => {
    const values = series.map(frame => frame[key]).filter(Number.isFinite)
    if (!values.length) return [key, null]
    const aggregate = peaks.includes(key) ? values.reduce((peak, value) => Math.max(peak, value))
      : values.reduce((sum, value) => sum + value, 0) / values.length
    return [key, aggregate]
  }))

  let previous = null
  let path = 0
  let lowX = Infinity
  let highX = -Infinity
  let lowY = Infinity
  let highY = -Infinity
  for (const frame of series) {
    if (!Number.isFinite(frame.copX) || !Number.isFinite(frame.copY)) {
      previous = null
      continue
    }
    if (previous) path += Math.hypot(frame.copX - previous.copX, frame.copY - previous.copY)
    previous = frame
    lowX = Math.min(lowX, frame.copX)
    highX = Math.max(highX, frame.copX)
    lowY = Math.min(lowY, frame.copY)
    highY = Math.max(highY, frame.copY)
  }
  const hasCenter = Number.isFinite(lowX)
  const pathLength = hasCenter ? path : null
  const avgSpeed = hasCenter && durationSeconds > 0 ? path / durationSeconds : null
  const swayX = hasCenter ? highX - lowX : null
  const swayY = hasCenter ? highY - lowY : null
  const stability = avgSpeed == null ? null : Math.max(0, Math.min(100,
    100 - Math.hypot(summary.copX, summary.copY) * 0.35 - path * 0.08 - avgSpeed * 1.2 - (swayX + swayY) * 0.2,
  ))
  return { ...summary, pathLength, avgSpeed, swayX, swayY, stability }
}

export function buildCalibratedReportSurface(frames, matrixKey, size, selections, durationSeconds, config) {
  const { width, height } = size
  const spacing = getSpacing(config, size)
  const sums = Array(width * height).fill(0)
  const counts = Array(width * height).fill(0)
  const metrics = []
  const selectionSeries = selections.map(() => [])

  for (const frame of frames) {
    const matrix = frame?.data?.[matrixKey]
    const frameSize = matrix ? inferReportMatrixSize(matrix) : size
    const matchingLayout = frameSize.width === width && frameSize.height === height
    const grid = matchingLayout ? getCalibratedPressureGrid(matrix, width, height) : []
    grid.forEach((value, index) => {
      if (!Number.isFinite(value)) return
      sums[index] += value
      counts[index]++
    })
    metrics.push(getFrameStats(matrix, frameSize, spacing, grid))
    selections.forEach((selection, index) => {
      selectionSeries[index].push(getFrameStats(matchingLayout ? matrix : null, size, spacing, grid, selection.rect))
    })
  }

  return {
    metrics,
    averageMatrix: { width, height, arr: sums.map((sum, index) => counts[index] ? sum / counts[index] : null) },
    totalSummary: summarizeFrames(metrics, durationSeconds),
    selections: selections.map((selection, index) => ({
      ...selection,
      series: selectionSeries[index],
      summary: summarizeFrames(selectionSeries[index], durationSeconds),
    })),
  }
}
