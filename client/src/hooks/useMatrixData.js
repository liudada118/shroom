import { useRef } from 'react'
import { getDisplayType, getSelectArr, getSysType, useEquipStore } from '../store/equipStore'
import { systemPointConfig } from '../util/constant'
import { calcCentroidRatio, colSelectMatrix } from '../util/util'
import { matrixGenBox, removeHistoryBox } from '../assets/util/selectMatrix'
import { isMoreMatrix } from '../assets/util/util'
import { message } from 'antd'
import i18next from 'i18next'
import { formatSelectionName, getDefaultSelectionName } from '../util/selectionName'
import {
  FORCE_METRIC_MODE,
  PRESSURE_METRIC_MODE,
  normalizePressureMetricMode,
} from '../util/pressureMetrics'
import {
  buildPressureDisplayNormalDistribution,
  summarizePressureDisplayMatrix,
} from '../util/pressureDisplayMatrix'
import { getFullAlgorithmSummary } from '../util/fullAlgorithmMetrics'
import { prepareCalibratedPressureMatrix } from '../util/pressureVisualization'
import { getEndiBackVisibleOutline } from '../util/endiBackVisibleMask'
import {
  DEFAULT_SEAT_ROTATION, changeSeatDisplaySetting, getSeatDisplaySetting, getSeatDisplayTransform,
  normalizeBackrestDisplayFrame, orientSeatDisplayFrame,
} from '../util/seatDisplayDirection'

/**
 * 矩阵数据处理 Hook
 * 
 * 封装传感器数据的预处理、框选、翻转、统计计算逻辑
 * 支持多框选（最多4个），每个框独立计算统计数据
 */

const DEFAULT_SIT_ROTATE_DEGREE = DEFAULT_SEAT_ROTATION
const DEFAULT_DATA_DIRECTION = {
  left: true,
  up: true,
  rotateDegree: 0,
  byKey: {
    'endi-back': { left: false, up: true, rotateDegree: 0 },
    'endi-sit': { left: true, up: true, rotateDegree: DEFAULT_SIT_ROTATE_DEGREE },
    'carY-back': { left: false, up: true, rotateDegree: 0 },
    'carY-sit': { left: true, up: true, rotateDegree: DEFAULT_SIT_ROTATE_DEGREE },
    'car-back': { left: false, up: true, rotateDegree: 0 },
    'car-sit': { left: true, up: true, rotateDegree: DEFAULT_SIT_ROTATE_DEGREE },
  },
}
const DATA_DIRECTION_STORAGE_KEY = 'matrixDataDirection'
const DATA_QUALITY_MESSAGE_INTERVAL = 3000
const ENDI_SURFACES = ['endi-sit', 'endi-back']

function roundMetricValue(value, digits = 1) {
  if (value === null) return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? Number(numeric.toFixed(digits)) : 0
}

function formatMetricValue(value, digits = 1) {
  if (value === null) return null
  return roundMetricValue(value, digits).toFixed(digits)
}

function normalizeRotateDegree(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return 0
  return ((Math.round(numeric / 90) * 90) % 360 + 360) % 360
}

function getDataDirectionName(direction) {
  const rotateDegree = normalizeRotateDegree(direction?.rotateDegree ?? direction?.rotate_degree)
  if (rotateDegree) return `rotate${rotateDegree}`
  const left = direction?.left !== false
  const up = direction?.up !== false
  if (!left && !up) return 'both'
  if (!left) return 'horizontal'
  if (!up) return 'vertical'
  return 'none'
}

function normalizeDataDirection(direction) {
  const rotateDegree = normalizeRotateDegree(direction?.rotateDegree ?? direction?.rotate_degree)
  const normalized = {
    left: direction?.left !== false,
    up: direction?.up !== false,
    rotateDegree,
    rotate_degree: rotateDegree,
  }
  normalized.data_direction = getDataDirectionName(normalized)
  return normalized
}

function isSeatDirectionKey(key) {
  const value = String(key || '').toLowerCase()
  return value === 'sit' || value.endsWith('-sit')
}

function isBackDirectionKey(key) {
  const value = String(key || '').toLowerCase()
  return value === 'back' || value.endsWith('-back')
}

function shouldMigrateLegacySeatDirection(key, direction) {
  const normalized = normalizeDataDirection(direction)
  return key !== 'endi-sit' && isSeatDirectionKey(key)
    && normalized.left === true
    && (normalized.up === true || normalized.up === false)
    && (normalized.rotateDegree === 90 || normalized.rotateDegree === 270)
}

function shouldMigrateLegacyBackDirection(key, direction) {
  const normalized = normalizeDataDirection(direction)
  return key !== 'endi-back' && isBackDirectionKey(key)
    && normalized.left === true
    && normalized.up === true
    && normalized.rotateDegree === 0
}

function normalizeDataDirectionState(direction) {
  const base = normalizeDataDirection(direction)
  const byKey = {}
  Object.keys(DEFAULT_DATA_DIRECTION.byKey || {}).forEach((key) => {
    byKey[key] = normalizeDataDirection(DEFAULT_DATA_DIRECTION.byKey[key])
  })
  if (direction?.byKey && typeof direction.byKey === 'object') {
    Object.keys(direction.byKey).forEach((key) => {
      byKey[key] = normalizeDataDirection(direction.byKey[key])
    })
  }
  return { ...base, byKey }
}

function loadStoredDataDirection() {
  try {
    const storedDirection = JSON.parse(localStorage.getItem(DATA_DIRECTION_STORAGE_KEY) || '{}')
    if (storedDirection?.byKey && typeof storedDirection.byKey === 'object') {
      Object.keys(storedDirection.byKey).forEach((key) => {
        if (shouldMigrateLegacySeatDirection(key, storedDirection.byKey[key])) {
          storedDirection.byKey[key] = { left: true, up: true, rotateDegree: DEFAULT_SIT_ROTATE_DEGREE }
        } else if (shouldMigrateLegacyBackDirection(key, storedDirection.byKey[key])) {
          storedDirection.byKey[key] = { left: false, up: true, rotateDegree: 0 }
        }
      })
    }
    return normalizeDataDirectionState(storedDirection)
  } catch {
    return normalizeDataDirectionState(DEFAULT_DATA_DIRECTION)
  }
}

function persistDataDirection(direction) {
  try {
    localStorage.setItem(DATA_DIRECTION_STORAGE_KEY, JSON.stringify(normalizeDataDirectionState(direction)))
  } catch { }
}

export function useMatrixData() {
  const sitDataRef = useRef({})
  const disPlayDataRef = useRef({})
  const renderedMetricDataRef = useRef({
    [PRESSURE_METRIC_MODE]: {},
    [FORCE_METRIC_MODE]: {},
    adc: {},
    dimensions: {},
    orientation: {},
    validMask: {},
  })
  const chartRef = useRef({})
  const wsLocalDataRef = useRef({ data: {}, flag: false })
  const dataDirection = useRef(loadStoredDataDirection())
  const activeFrameDirectionRef = useRef({})
  const lastSensorFrameRef = useRef(null)
  const lastSensorFrameSourceRef = useRef('realtime')
  const replayEndiDirectionRef = useRef(null)
  const endiBackOutlineRef = useRef(null)
  const frameMatrixConfigRef = useRef({})

  /**
   * 限制 endi 类型数据值上限为 255
   */
  function clampEndi(arr, fullKey, shortKey) {
    if (!fullKey.includes('endi')) return arr
    return arr.map(a => a > 255 ? 255 : a)
  }

  /**
   * 从矩阵中提取框选区域的数据
   */
  function extractSelectData(arr, matrix, width) {
    if (!matrix) return null
    const { xStart, xEnd, yStart, yEnd } = matrix
    if (
      !Number.isFinite(xStart) || !Number.isFinite(xEnd) ||
      !Number.isFinite(yStart) || !Number.isFinite(yEnd) ||
      xStart < 0 || yStart < 0 || xEnd <= xStart || yEnd <= yStart ||
      xEnd > width || yEnd > Math.ceil(arr.length / width)
    ) {
      return null
    }
    const newArr = []
    for (let y = yStart; y < yEnd; y++) {
      for (let x = xStart; x < xEnd; x++) {
        if (y * width + x >= arr.length) return null
        newArr.push(arr[y * width + x])
      }
    }
    return newArr
  }

  function getMatrixKeyCandidates(key) {
    const candidates = [key]
    if (typeof key === 'string' && key.includes('-')) {
      candidates.push(key.split('-').pop())
    }
    if (typeof key === 'string' && !key.includes('-')) {
      const systemType = getSysType()
      if (systemType) candidates.push(`${systemType}-${key}`)
    }
    return [...new Set(candidates.filter(Boolean))]
  }

  function matrixKeysMatch(a, b) {
    if (!a || !b) return true
    if (typeof a === 'string' && typeof b === 'string') {
      if (a.endsWith(`-${b}`) || b.endsWith(`-${a}`)) return true
    }
    const aCandidates = new Set(getMatrixKeyCandidates(a))
    return getMatrixKeyCandidates(b).some(candidate => aCandidates.has(candidate))
  }

  function getMatrixConfigEntry(matrixKey, shortKey) {
    const candidates = [
      matrixKey,
      shortKey,
      ...getMatrixKeyCandidates(matrixKey),
      ...getMatrixKeyCandidates(shortKey),
    ]
    for (const candidate of candidates) {
      if (candidate && systemPointConfig[candidate]) {
        const dimensions = frameMatrixConfigRef.current[matrixKey] || frameMatrixConfigRef.current[shortKey]
        return { key: candidate, config: { ...systemPointConfig[candidate], ...dimensions } }
      }
    }
    return { key: matrixKey, config: null }
  }

  /**
   * 计算框选区域数据 — 支持多框
   * 返回: { default: [...全部数据], boxes: [{data, colorIndex, bgc, matrix}] }
   */
  function computeSelectArr(arr, key, fullKey, select, displayType, sitDataItem) {
    const { config } = getMatrixConfigEntry(fullKey, key)
    if (!config) return { default: arr, boxes: [] }
    const { width, height } = config

    // 实时框选 — 支持多个框
    const currentSelect = select
      .map((sel, originalIndex) => ({ sel, originalIndex }))
      .filter(({ sel }) => {
        if (sel?.matrixKey) return matrixKeysMatch(sel.matrixKey, fullKey)
        return displayType.includes(key)
      })

    if (currentSelect.length) {
      const boxes = []
      for (let i = 0; i < currentSelect.length; i++) {
        const { sel, originalIndex } = currentSelect[i]
        const matrix = colSelectMatrix('canvasThree', sel, config)
        if (matrix) {
          const data = extractSelectData(arr, matrix, width)
          if (data) {
            boxes.push({
              data,
              colorIndex: sel.colorIndex != null ? sel.colorIndex : originalIndex,
              bgc: sel.bgc || '#FF6B6B',
              name: formatSelectionName(sel.name, originalIndex + 1),
              matrix,
            })
          }
        }
      }

      // 如果有框选，default 使用第一个框的数据（兼容旧逻辑）
      // boxes 包含所有框的独立数据
      return {
        default: boxes.length > 0 ? boxes[0].data : [...arr],
        boxes,
      }
    }

    // 回放框选只在当前回放确实处于框选状态时生效，避免退出框选后旧帧缓存重新绘制历史框。
    if (sitDataItem?.select && useEquipStore.getState().playbackHasSelection) {
      const regionsRaw = Array.isArray(sitDataItem.select?.regions)
        ? sitDataItem.select.regions
        : (sitDataItem.select ? [sitDataItem.select] : [])
      const regions = regionsRaw.filter(Boolean)
      if (!regions.length) return { default: [...arr], boxes: [] }

      if (displayType.includes(key) && displayType.includes('2D')) {
        const canvas = document.querySelector('.canvasThree')
        if (canvas) {
          const canvasInfo = canvas.getBoundingClientRect()
          const canvasObj = {
            canvasX1: canvasInfo.left, canvasX2: canvasInfo.right,
            canvasY1: canvasInfo.top, canvasY2: canvasInfo.bottom
          }
          const max = Math.max(width, height)
          matrixGenBox(regions, canvasObj, max, config)
        }
      } else {
        removeHistoryBox()
      }

      const PLAYBACK_FALLBACK_COLORS = ['#FF6B6B', '#4ECDC4', '#FFD93D', '#6C5CE7']
      const boxes = []
      regions.forEach((region, index) => {
        const data = extractSelectData(arr, region, width)
        if (!data) return
        const colorIndex = Number.isFinite(Number(region.colorIndex)) ? Number(region.colorIndex) : index
        boxes.push({
          data,
          colorIndex,
          bgc: region.bgc || region.color || PLAYBACK_FALLBACK_COLORS[colorIndex % PLAYBACK_FALLBACK_COLORS.length],
          name: formatSelectionName(region.name || region.regionName, index + 1),
          matrix: region,
        })
      })

      return {
        default: boxes.length > 0 ? boxes[0].data : [...arr],
        boxes,
      }
    }

    // 无框选，使用全部数据
    return { default: [...arr], boxes: [] }
  }

  function computeRenderedStats(pressureValues, forceValues, validMask, fullKey, activeMode, algorithmMetrics = null, pointAreaValues = null, forceDistributionAvailable = true) {
    const pressureSummary = summarizePressureDisplayMatrix(
      pressureValues,
      fullKey,
      PRESSURE_METRIC_MODE,
      validMask,
      algorithmMetrics,
      pointAreaValues,
    )
    const forceSummary = summarizePressureDisplayMatrix(
      forceValues,
      fullKey,
      FORCE_METRIC_MODE,
      validMask,
      algorithmMetrics,
      pointAreaValues,
    )
    if (!forceDistributionAvailable && !algorithmMetrics) {
      Object.assign(forceSummary, { max: null, average: null, total: null, forceTotal: null })
    }
    pressureSummary.forceTotal = forceSummary.total
    const activeSummary = normalizePressureMetricMode(activeMode) === PRESSURE_METRIC_MODE
      ? pressureSummary
      : forceSummary
    const activeForceTotal = forceSummary.total

    return {
      pressureSummary,
      forceSummary,
      activeSummary,
      stats: {
        pressTotal: formatMetricValue(activeForceTotal),
        areaTotal: activeSummary.activeCount,
        effectiveAreaCm2: activeSummary.effectiveArea,
        areaUnit: algorithmMetrics || Array.isArray(pointAreaValues) ? 'cm2' : 'points',
        algorithmMetricsSource: activeSummary.algorithmMetricsSource || (Array.isArray(pointAreaValues) ? 'matrix-region' : null),
        pressurePointTotal: pressureSummary.activeCount,
        forcePointTotal: forceSummary.activeCount,
        pressMax: formatMetricValue(pressureSummary.max),
        total: roundMetricValue(activeForceTotal),
        pressMin: 0,
        pressAver: formatMetricValue(pressureSummary.average),
        pressureTotal: roundMetricValue(pressureSummary.total),
        forceMax: roundMetricValue(forceSummary.max),
        forceAver: roundMetricValue(forceSummary.average),
      },
    }
  }

  function mapSelectionToMatrix(values, selectResult, width) {
    const source = Array.isArray(values) ? values : []
    const boxes = (selectResult?.boxes || []).map((box) => ({
      ...box,
      data: extractSelectData(source, box.matrix, width) || [],
    }))
    return {
      default: boxes.length ? boxes[0].data : [...source],
      boxes,
    }
  }

  function projectBoxCenterToMatrix(center, matrix, matrixWidth, matrixHeight) {
    const cx = Number(center?.x)
    const cy = Number(center?.y)
    const xStart = Number(matrix?.xStart)
    const yStart = Number(matrix?.yStart)
    const xEnd = Number(matrix?.xEnd)
    const yEnd = Number(matrix?.yEnd)
    if (![cx, cy, xStart, yStart, xEnd, yEnd, matrixWidth, matrixHeight].every(Number.isFinite)) {
      return center
    }
    const boxWidth = Math.max(1, xEnd - xStart)
    const boxHeight = Math.max(1, yEnd - yStart)
    const globalX = matrixWidth > 1 ? (xStart + cx * (boxWidth - 1)) / (matrixWidth - 1) : 0.5
    const globalY = matrixHeight > 1 ? (yStart + cy * (boxHeight - 1)) / (matrixHeight - 1) : 0.5
    return {
      x: Math.max(0, Math.min(1, globalX)).toFixed(2),
      y: Math.max(0, Math.min(1, globalY)).toFixed(2),
    }
  }

  /**
   * 计算统计指标（压力、面积、重心、正态分布等）
   * 支持多框选：data[key].boxStats = [{colorIndex, bgc, pressArr, areaArr, data}]
   */
  function setTrendValue(target, value, options = {}) {
    if (!Array.isArray(target)) return
    if (options.replaceLast && target.length > 0) {
      target[target.length - 1] = value
      return
    }
    if (target.length < 20) {
      target.push(value)
    } else {
      target.shift()
      target.push(value)
    }
  }

  function computeStats(data, arr, selectResult, key, fullKey, options = {}, renderedMetrics = {}) {
    // Selection is a visual tool. The physical metrics always describe the
    // complete sensor frame returned by the delivered force/area algorithm.
    const full = getFullAlgorithmSummary(renderedMetrics.algorithmMetrics)
    const forceN = full?.forceN ?? null
    const areaCm2 = full?.areaCm2 ?? null
    const pressureKPa = full?.algorithmAveragePressureKPa ?? null
    if (!data[key]) data[key] = {}
    for (const field of ['areaArr', 'pressureAreaArr', 'forceAreaArr', 'pressArr', 'pressureArr', 'forceArr']) {
      if (!Array.isArray(data[key][field])) data[key][field] = []
    }
    setTrendValue(data[key].areaArr, areaCm2, options)
    setTrendValue(data[key].pressureAreaArr, areaCm2, options)
    setTrendValue(data[key].forceAreaArr, areaCm2, options)
    setTrendValue(data[key].pressArr, forceN, options)
    setTrendValue(data[key].forceArr, forceN, options)
    setTrendValue(data[key].pressureArr, pressureKPa, options)
    data[key].data = {
      total: forceN,
      pressTotal: forceN,
      forceTotal: forceN,
      effectiveAreaCm2: areaCm2,
      areaUnit: 'cm2',
      pressAver: pressureKPa,
      pressureAver: pressureKPa,
      pressureTotal: pressureKPa,
      pressMax: full?.maximumPressureDisplayKPa ?? null,
      pressureMax: full?.maximumPressureDisplayKPa ?? null,
      algorithmActivePointCount: full?.activePointCount ?? null,
      pressurePointTotal: full?.activePointCount ?? null,
      forcePointTotal: full?.activePointCount ?? null,
      algorithmMetricsSource: full?.source || null,
    }
    data[key].boxStats = []
    // Center of gravity and the per-cell distribution describe the same calibrated
    // pressure the 2D/3D views draw (N/cm²); backrest padding outside the outline is ignored.
    const { width, height } = renderedMetrics.dimensions || {}
    const outline = renderedMetrics.visibleMask
    const pressureValues = Array.isArray(renderedMetrics[PRESSURE_METRIC_MODE]) && width > 0 && height > 0
      ? renderedMetrics[PRESSURE_METRIC_MODE].map((value, index) => (
        (!outline || outline[index]) && Number.isFinite(value) && value > 0 ? value : 0
      ))
      : null
    const hasPressure = Boolean(pressureValues?.some(value => value > 0))
    data[key].normalDis = pressureValues ? buildPressureDisplayNormalDistribution(pressureValues, PRESSURE_METRIC_MODE) : null
    data[key].center = hasPressure ? calcCentroidRatio(pressureValues, width, height) : null
  }

  function appendAdcChartStats(target, values, width, height, box, options) {
    const source = Array.from(values || [], value => Number.isFinite(value) && value > 0 ? value : 0)
    const positive = source.filter(value => value > 0)
    const total = positive.reduce((sum, value) => sum + value, 0)
    Object.assign(target.data, {
      adcAver: positive.length ? total / positive.length : 0,
      adcMax: positive.length ? Math.max(...positive) : 0,
      adcTotal: total,
      adcPointTotal: positive.length,
    })
    if (!target.adcArr) target.adcArr = []
    if (!target.adcAreaArr) target.adcAreaArr = []
    setTrendValue(target.adcArr, roundMetricValue(total), options)
    setTrendValue(target.adcAreaArr, positive.length, options)
    target.normalDis.byMode.adc = buildPressureDisplayNormalDistribution(source, 'adc')
    const boxWidth = box ? Math.max(1, Number(box.xEnd) - Number(box.xStart)) : width
    const boxHeight = box ? Math.max(1, Number(box.yEnd) - Number(box.yStart)) : height
    const localCenter = calcCentroidRatio(source, boxWidth, boxHeight)
    target.adcCenter = box ? projectBoxCenterToMatrix(localCenter, box, width, height) : localCenter
  }

  /**
   * 水平翻转矩阵数据
   */
  function flipHorizontalArray(arr, width, height) {
    const res = []
    for (let y = 0; y < height; y++) {
      for (let x = width - 1; x >= 0; x--) {
        res.push(arr[y * width + x])
      }
    }
    return res
  }

  function flipHorizontal(resArr, keyArr) {
    const res = {}
    for (const fullKey of keyArr) {
      const key = fullKey.includes('-') ? fullKey.split('-')[1] : fullKey
      if (!resArr[key]) continue
      if (!systemPointConfig[fullKey]) continue
      const { width, height } = systemPointConfig[fullKey]
      res[key] = flipHorizontalArray(resArr[key], width, height)
    }
    return res
  }

  /**
   * 垂直翻转矩阵数据
   */
  function flipVerticalArray(arr, width, height) {
    const res = []
    for (let y = height - 1; y >= 0; y--) {
      for (let x = 0; x < width; x++) {
        res.push(arr[y * width + x])
      }
    }
    return res
  }

  function flipVertical(resArr, keyArr) {
    const res = {}
    for (const fullKey of keyArr) {
      const key = fullKey.includes('-') ? fullKey.split('-')[1] : fullKey
      if (!resArr[key]) continue
      if (!systemPointConfig[fullKey]) continue
      const { width, height } = systemPointConfig[fullKey]
      res[key] = flipVerticalArray(resArr[key], width, height)
    }
    return res
  }

  function rotateClockwiseArray(arr, width, height) {
    const res = []
    for (let x = 0; x < width; x++) {
      for (let y = height - 1; y >= 0; y--) {
        res.push(arr[y * width + x])
      }
    }
    return res
  }

  function applyDirectionToArray(arr, width, height, direction) {
    const normalized = normalizeDataDirection(direction)
    let nextArr = [...arr]
    let currentWidth = width
    let currentHeight = height

    const turns = normalizeRotateDegree(normalized.rotateDegree) / 90
    for (let i = 0; i < turns; i++) {
      nextArr = rotateClockwiseArray(nextArr, currentWidth, currentHeight)
      const oldWidth = currentWidth
      currentWidth = currentHeight
      currentHeight = oldWidth
    }

    if (!normalized.left) {
      nextArr = flipHorizontalArray(nextArr, currentWidth, currentHeight)
    }
    if (!normalized.up) {
      nextArr = flipVerticalArray(nextArr, currentWidth, currentHeight)
    }

    return nextArr
  }

  function isDefaultDataDirection(direction) {
    const normalized = normalizeDataDirection(direction)
    return normalized.left === true
      && normalized.up === true
      && normalizeRotateDegree(normalized.rotateDegree) === 0
  }

  function getExecutedDirectionForFrame(fullKey, frameItem) {
    if (getFullAlgorithmSummary(frameItem?.algorithmMetrics)) {
      if (ENDI_SURFACES.includes(fullKey)) return getSeatDisplaySetting(frameItem.seatDisplayDirection, fullKey)
      return { left: true, up: true, rotateDegree: 0 }
    }
    const currentDirection = getCurrentDirectionForKey(fullKey)
    const frameDirection = normalizeDataDirection(frameItem?.dataDirection || DEFAULT_DATA_DIRECTION)
    return isDefaultDataDirection(frameDirection) ? currentDirection : frameDirection
  }

  function applyDisplayDirection(resArr, keyArr, sitData) {
    const res = { ...resArr }

    for (const fullKey of keyArr) {
      const key = fullKey.includes('-') ? fullKey.split('-')[1] : fullKey
      if (!res[key] || !systemPointConfig[fullKey]) continue

      if (getFullAlgorithmSummary(sitData[fullKey]?.algorithmMetrics)) {
        activeFrameDirectionRef.current[fullKey] = getExecutedDirectionForFrame(fullKey, sitData[fullKey])
        continue
      }

      const frameDirection = normalizeDataDirection(sitData[fullKey]?.dataDirection || DEFAULT_DATA_DIRECTION)
      const executedDirection = getExecutedDirectionForFrame(fullKey, sitData[fullKey])
      activeFrameDirectionRef.current[fullKey] = executedDirection
      const { width, height } = systemPointConfig[fullKey]
      let nextArr = res[key]

      if (isDefaultDataDirection(frameDirection)) {
        nextArr = applyDirectionToArray(nextArr, width, height, executedDirection)
      }
      res[key] = nextArr
    }

    return res
  }

  function buildFilteredMatrixFromRaw(rawArr, keyArr) {
    const resArr = {}
    for (let i = 0; i < keyArr.length; i++) {
      const key = keyArr[i].includes('-') ? keyArr[i].split('-')[1] : keyArr[i]
      if (!rawArr[key]) continue
      resArr[key] = [...rawArr[key]]
    }
    return resArr
  }

  function buildRenderedMetricData(displayArr, keyArr, sitData) {
    const next = {
      [PRESSURE_METRIC_MODE]: {},
      [FORCE_METRIC_MODE]: {},
      adc: {},
      dimensions: {},
      orientation: {},
      validMask: {},
      pointArea: {},
      algorithmMetrics: {},
      forceDistributionAvailable: {},
    }

    for (const fullKey of keyArr) {
      const shortKey = fullKey.includes('-') ? fullKey.split('-')[1] : fullKey
      const { config } = getMatrixConfigEntry(fullKey, shortKey)
      if (!config || !Array.isArray(displayArr[shortKey])) continue

      const { width, height } = config
      const count = width * height
      const item = sitData[fullKey] || {}
      const frameDirection = normalizeDataDirection(item.dataDirection || DEFAULT_DATA_DIRECTION)
      const orientMetric = (values) => !item.algorithmMetrics && isDefaultDataDirection(frameDirection)
        ? applyDirectionToArray(values, width, height, getExecutedDirectionForFrame(fullKey, item))
        : values
      const readMetric = (field) => {
        const values = Array.from({ length: count }, (_, index) => {
          const value = Number(item[field]?.[index])
          return Number.isFinite(value) && value > 0 ? value : 0
        })
        return orientMetric(values)
      }
      next.algorithmMetrics[shortKey] = item.algorithmMetrics || null
      next.forceDistributionAvailable[shortKey] = item.forceDistributionAvailable !== false
      if (Array.isArray(item.pointAreaArr)) next.pointArea[shortKey] = readMetric('pointAreaArr')
      let pressureValues = item.pressureDisplayAvailable === false ? null : item.pressureArr
      if (Array.isArray(pressureValues) && pressureValues.length === count) pressureValues = orientMetric(pressureValues)
      next[PRESSURE_METRIC_MODE][shortKey] = prepareCalibratedPressureMatrix(pressureValues, width, height)
      // No calibrated fallback: missing historical raw ADC must not masquerade as original data.
      if (Array.isArray(item.rawAdcArr)) {
        next.adc[shortKey] = item.rawDisplayAvailable === false || item.rawAdcArr.length !== count
          ? new Array(count).fill(null)
          : orientMetric(item.rawAdcArr.map(value => Number.isFinite(value) ? value : null))
      }
      next.dimensions[shortKey] = { width, height }
      next.orientation[shortKey] = [getExecutedDirectionForFrame(fullKey, item), item.zeroState]
      if (fullKey === 'endi-back' && getFullAlgorithmSummary(item.algorithmMetrics)
        && (item.backrestDisplayLayout || item.seatDisplayDirection || (width === 64 && height === 50))) {
        const outlineKey = JSON.stringify([width, height, item.seatDisplayDirection, item.backrestDisplayLayout])
        if (endiBackOutlineRef.current?.key !== outlineKey) {
          endiBackOutlineRef.current = {
            key: outlineKey,
            values: getEndiBackVisibleOutline(width, height, item.seatDisplayDirection, item.backrestDisplayLayout),
          }
        }
        next.endiBackOutline = endiBackOutlineRef.current.values
      }
      const validMaskField = Array.isArray(item.calibrationValidMask)
        ? 'calibrationValidMask'
        : Array.isArray(item.calibrationAdcArr)
          ? 'calibrationAdcArr'
          : 'arr'
      next.validMask[shortKey] = readMetric(validMaskField).map((value) => (value > 0 ? 1 : 0))
    }

    renderedMetricDataRef.current = next
    const { metricDimensions, metricAlgorithmVersions, endiBackOutline } = useEquipStore.getState()
    const versions = Object.fromEntries(Object.entries(next.algorithmMetrics).map(([key, metric]) => [key, metric?.version || null]))
    if (JSON.stringify(metricDimensions) !== JSON.stringify(next.dimensions)
      || JSON.stringify(metricAlgorithmVersions) !== JSON.stringify(versions) || endiBackOutline !== next.endiBackOutline) {
      useEquipStore.setState({ metricDimensions: next.dimensions, metricAlgorithmVersions: versions, endiBackOutline: next.endiBackOutline })
    }
    useEquipStore.getState().setMetricStatus({
      adc: next.adc,
      [PRESSURE_METRIC_MODE]: next[PRESSURE_METRIC_MODE],
    })
    return next
  }

  /**
   * 处理传感器数据帧（实时或回放）
   */
  function processSensorFrame(sitData, data, options = {}) {
    const isPlayback = options.source === 'playback'
    const isRealtimeFrame = !isPlayback && !options.replaceLast
    if (!Object.keys(sitData).length) {
      lastSensorFrameRef.current = null
      renderedMetricDataRef.current = { adc: {}, pressure: {}, force: {}, dimensions: {}, orientation: {}, validMask: {} }
      useEquipStore.getState().setStatus(new Array(4096).fill(0))
      useEquipStore.getState().setDisplayStatus(new Array(4096).fill(0))
      useEquipStore.setState({
        metricStatus: { adc: {}, [PRESSURE_METRIC_MODE]: {}, [FORCE_METRIC_MODE]: {} },
        endiBackOutline: undefined,
      })
      return
    }
    const back = sitData['endi-back']
    if (getFullAlgorithmSummary(back?.algorithmMetrics)) {
      const portrait = normalizeBackrestDisplayFrame(back)
      if (portrait !== back) sitData = { ...sitData, 'endi-back': portrait }
    }
    lastSensorFrameRef.current = sitData
    lastSensorFrameSourceRef.current = options.source || 'realtime'

    const replayDirection = replayEndiDirectionRef.current
    const playbackRecordDate = useEquipStore.getState().playbackRecordDate
    if (!isPlayback || replayDirection?.recordDate !== playbackRecordDate) replayEndiDirectionRef.current = null
    for (const key of ENDI_SURFACES) {
      const item = sitData[key]
      if (!getFullAlgorithmSummary(item?.algorithmMetrics)) continue
      const viewSetting = isPlayback ? replayEndiDirectionRef.current?.byKey[key] : getCurrentDirectionForKey(key)
      if (viewSetting) sitData = { ...sitData, [key]: orientSeatDisplayFrame(item, getSeatDisplayTransform(viewSetting, key)) }
    }

    const select = getSelectArr()
    const displayType = getDisplayType()
    const keyArr = Object.keys(sitData)
    const arr = {}
    const sourceAdcArr = {}

    // 1. 解析矩阵数据
    for (let i = 0; i < keyArr.length; i++) {
      const fullKey = keyArr[i]
      const key = fullKey.includes('-') ? fullKey.split('-')[1] : fullKey
      if (!sitData[fullKey]?.arr) continue

      const meta = sitData[fullKey].matrixMeta || {}
      const frameWidth = Number(meta.width ?? meta.cols ?? sitData[fullKey].width)
      const frameHeight = Number(meta.height ?? meta.rows ?? sitData[fullKey].height)
      if (frameWidth > 0 && frameHeight > 0 && frameWidth * frameHeight === sitData[fullKey].arr.length) {
        frameMatrixConfigRef.current[fullKey] = { width: frameWidth, height: frameHeight }
        frameMatrixConfigRef.current[key] = { width: frameWidth, height: frameHeight }
      }

      const rawAdc = Array.isArray(sitData[fullKey].rawAdcArr)
        ? sitData[fullKey].rawAdcArr
        : sitData[fullKey].arr
      sourceAdcArr[key] = sitData[fullKey].rawDisplayAvailable === false ? rawAdc.map(() => null) : [...rawAdc]
      arr[key] = [...sourceAdcArr[key]]
    }

    const statsArr = buildFilteredMatrixFromRaw(arr, keyArr)
    const resArr = applyDisplayDirection(statsArr, keyArr, sitData)
    const renderedMetricData = buildRenderedMetricData(resArr, keyArr, sitData)

    // 2. Compute selections, trends, and distribution from the zeroed/filtered matrix.
    for (let i = 0; i < keyArr.length; i++) {
      const fullKey = keyArr[i]
      const key = fullKey.includes('-') ? fullKey.split('-')[1] : fullKey
      if (!resArr[key]) continue

      const selectResult = computeSelectArr(resArr[key], key, fullKey, select, displayType, sitData[fullKey])
      computeStats(data, resArr[key], selectResult, key, fullKey, { replaceLast: options.replaceLast }, {
        [PRESSURE_METRIC_MODE]: renderedMetricData[PRESSURE_METRIC_MODE][key],
        [FORCE_METRIC_MODE]: renderedMetricData[FORCE_METRIC_MODE][key],
        validMask: renderedMetricData.validMask[key],
        adc: renderedMetricData.adc[key],
        pointArea: renderedMetricData.pointArea[key],
        dimensions: renderedMetricData.dimensions[key],
        visibleMask: fullKey === 'endi-back' ? renderedMetricData.endiBackOutline : null,
        algorithmMetrics: renderedMetricData.algorithmMetrics[key],
        forceDistributionAvailable: renderedMetricData.forceDistributionAvailable[key],
      })
    }

    chartRef.current = data
    sitDataRef.current = sourceAdcArr
    disPlayDataRef.current = arr

    // 3. Update device status.
    let stamp, cop
    for (const k of keyArr) {
      if (sitData[k]?.stamp != null) { stamp = sitData[k].stamp; break }
    }
    for (const k of keyArr) {
      if (sitData[k]?.cop != null) { cop = sitData[k].cop; break }
    }
    const newObj = {}
    const dataQualityObj = {}
    for (const fullKey of keyArr) {
      newObj[fullKey] = sitData[fullKey]?.status
      if (sitData[fullKey]?.dataQuality) {
        dataQualityObj[fullKey] = sitData[fullKey].dataQuality
      }
    }
    if (isRealtimeFrame) {
      useEquipStore.getState().setEquipStatus(newObj)
    }
    if (isRealtimeFrame && Object.keys(dataQualityObj).length) {
      const prevQuality = useEquipStore.getState().dataQuality || {}
      useEquipStore.getState().setDataQuality({ ...prevQuality, ...dataQualityObj })

      const severeEntry = Object.entries(dataQualityObj).find(([, quality]) => quality?.status === 'device_error')
      if (severeEntry) {
        const now = Date.now()
        const [qualityKey, quality] = severeEntry
        if (!window.__dataQualityMessageAt || now - window.__dataQualityMessageAt > DATA_QUALITY_MESSAGE_INTERVAL) {
          window.__dataQualityMessageAt = now
          message.warning(i18next.t('deviceDataErrorReconnect', { device: qualityKey, interpolation: { escapeValue: false } }))
        }
        if (quality?.status === 'device_error') {
          useEquipStore.getState().setConnectState('deviceError')
          useEquipStore.getState().setConnectionError(quality)
        }
      }
    }

    // 检测设备断开：5 秒防抖
    const allOffline = Object.values(newObj).every(s => s === 'offline' || s === undefined)
    if (isRealtimeFrame && allOffline && useEquipStore.getState().connectState === 'connected') {
      if (!window.__offlineDebounceTimer) {
        window.__offlineDebounceTimer = setTimeout(() => {
          const currentStatus = useEquipStore.getState().equipStatus
          const stillAllOffline = Object.values(currentStatus).every(s => s === 'offline' || s === undefined)
          if (stillAllOffline && useEquipStore.getState().connectState === 'connected') {
            console.warn('[MatrixData] All devices offline for 5s, setting connectState to idle')
            useEquipStore.getState().setConnectState('idle')
          }
          window.__offlineDebounceTimer = null
        }, 5000)
      }
    } else if ((!isRealtimeFrame || !allOffline) && window.__offlineDebounceTimer) {
      clearTimeout(window.__offlineDebounceTimer)
      window.__offlineDebounceTimer = null
    }

    const sysType = getSysType()
    if (!arr || !keyArr.some(a => a.includes(sysType))) return

    useEquipStore.getState().setEquipStamp(stamp)
    if (cop) useEquipStore.getState().setEquipCop(cop)

    disPlayDataRef.current = resArr

    useEquipStore.getState().setDisplayStatus(resArr)
  }

  /**
   * 切换翻转方向
   */
  function getCurrentDirectionForKey(fullKey) {
    const state = normalizeDataDirectionState(dataDirection.current)
    return normalizeDataDirection(state.byKey?.[fullKey] || state)
  }

  function getDirectionTargetKeys(targetPart) {
    const system = getSysType()
    if (!isMoreMatrix(system)) return []
    if (targetPart === 'back' || targetPart === 'sit') {
      const key = `${system}-${targetPart}`
      return systemPointConfig[key] ? [key] : []
    }
    return [`${system}-back`, `${system}-sit`].filter((key) => systemPointConfig[key])
  }

  function setDataDirection(direction) {
    dataDirection.current = normalizeDataDirectionState(direction || DEFAULT_DATA_DIRECTION)
    persistDataDirection(dataDirection.current)
    return dataDirection.current
  }

  function changeDataDirection(dir, targetPart) {
    const state = normalizeDataDirectionState(dataDirection.current)
    const targetKeys = getDirectionTargetKeys(targetPart)
    const [key] = targetKeys
    if (targetKeys.length === 1 && ENDI_SURFACES.includes(key)) {
      if (lastSensorFrameSourceRef.current === 'playback') {
        const recordDate = useEquipStore.getState().playbackRecordDate
        const previous = replayEndiDirectionRef.current
        const byKey = previous?.recordDate === recordDate ? previous.byKey : {}
        const recordedSetting = getSeatDisplaySetting(lastSensorFrameRef.current?.[key]?.seatDisplayDirection, key)
        const setting = changeSeatDisplaySetting(byKey[key] || recordedSetting, dir, key)
        replayEndiDirectionRef.current = { recordDate, byKey: { ...byKey, [key]: setting } }
        refreshDisplayWithCurrentSettings()
        return null
      }
      const next = changeSeatDisplaySetting(state.byKey[key], dir, key)
      const updated = setDataDirection({ ...state, byKey: { ...state.byKey, [key]: next } })
      refreshDisplayWithCurrentSettings()
      return updated
    }
    const getDirectionBaseForKey = (key) => normalizeDataDirection(
      activeFrameDirectionRef.current[key] || state.byKey?.[key] || state
    )
    const applyChange = (direction) => {
      const next = normalizeDataDirection(direction)
      if (dir === 'rotate') {
        const rotateDelta = targetPart === 'sit' ? -90 : 90
        next.rotateDegree = normalizeRotateDegree(next.rotateDegree + rotateDelta)
      } else {
        const prop = dir === 'left' ? 'left' : 'up'
        next[prop] = !next[prop]
      }
      next.rotate_degree = next.rotateDegree
      next.data_direction = getDataDirectionName(next)
      return normalizeDataDirection(next)
    }

    if (targetKeys.length) {
      const byKey = { ...state.byKey }
      getDirectionTargetKeys().forEach((key) => {
        if (!byKey[key]) {
          byKey[key] = getDirectionBaseForKey(key)
        }
      })
      targetKeys.forEach((key) => {
        byKey[key] = applyChange(getDirectionBaseForKey(key))
      })
      dataDirection.current = { ...normalizeDataDirection(DEFAULT_DATA_DIRECTION), byKey }
      persistDataDirection(dataDirection.current)
      return normalizeDataDirectionState(dataDirection.current)
    }

    const system = getSysType()
    const baseDirection = activeFrameDirectionRef.current[system] || state
    dataDirection.current = applyChange(baseDirection)
    persistDataDirection(dataDirection.current)
    return normalizeDataDirectionState(dataDirection.current)
  }

  /**
   * 预压力置零：记录当前帧作为基准
   */
  function changeWsLocalData(action = 'toggle') {
    const enabled = action === 'enable'
      ? true
      : action === 'disable'
        ? false
        : !wsLocalDataRef.current.flag
    if (enabled && !Object.values(sitDataRef.current || {}).some((arr) => Array.isArray(arr) && arr.length > 0)) {
      return {
        enabled: false,
        error: 'no_data',
        data: {},
      }
    }
    const zeroTime = enabled ? Date.now() : null
    wsLocalDataRef.current = {
      data: enabled ? { ...sitDataRef.current } : {},
      flag: enabled,
      zeroTime,
    }
    refreshDisplayWithCurrentSettings(chartRef.current)
    return {
      enabled,
      zeroTime,
      data: wsLocalDataRef.current.data,
    }
  }

  function reprocessLastSensorFrame(data, options = {}) {
    if (!lastSensorFrameRef.current || !Object.keys(lastSensorFrameRef.current).length) return false
    processSensorFrame(lastSensorFrameRef.current, data, {
      source: options.source || lastSensorFrameSourceRef.current || 'realtime',
      replaceLast: options.replaceLast,
    })
    return true
  }

  function refreshDisplayWithCurrentSettings(data = chartRef.current) {
    const sitData = lastSensorFrameRef.current
    if (!sitData || !Object.keys(sitData).some(key => key.includes(getSysType()))) return false
    return reprocessLastSensorFrame(data, { replaceLast: true })
  }

  function clearMatrixData() {
    lastSensorFrameRef.current = null
    lastSensorFrameSourceRef.current = 'realtime'
    replayEndiDirectionRef.current = null
    activeFrameDirectionRef.current = {}
    frameMatrixConfigRef.current = {}
    sitDataRef.current = {}
    disPlayDataRef.current = {}
    renderedMetricDataRef.current = {
      [PRESSURE_METRIC_MODE]: {},
      [FORCE_METRIC_MODE]: {},
      adc: {},
      dimensions: {},
      orientation: {},
      validMask: {},
    }
    chartRef.current = {}
    useEquipStore.getState().setStatus({})
    useEquipStore.getState().setDisplayStatus({})
    useEquipStore.setState({
      metricStatus: { adc: {}, [PRESSURE_METRIC_MODE]: {}, [FORCE_METRIC_MODE]: {} },
      metricDimensions: {},
      endiBackOutline: undefined,
    })
    useEquipStore.getState().setEquipCop({})
  }

  return {
    sitDataRef,
    disPlayDataRef,
    renderedMetricDataRef,
    chartRef,
    dataDirection,
    setDataDirection,
    processSensorFrame,
    reprocessLastSensorFrame,
    clearMatrixData,
    changeDataDirection,
    changeWsLocalData,
    refreshDisplayWithCurrentSettings,
  }
}
