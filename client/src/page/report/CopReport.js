import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Button, message } from 'antd'
import { ArrowLeftOutlined, DownloadOutlined, FilePdfOutlined } from '@ant-design/icons'
import axios from 'axios'
import * as echarts from 'echarts'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { localAddress, pointConfig } from '../../util/constant'
import { buildFallbackParams } from '../../util/request'
import { PRESSURE_VISUALIZATION_UNIT } from '../../util/pressureVisualization'
import { buildCalibratedReportSurface, inferReportMatrixSize } from './calibratedReportStats'
import { useEquipStore } from '../../store/equipStore'
import { jetWhite3NoWhite } from '../../assets/util/line'
import { AsyncState } from '../../ui'
import './CopReport.scss'

const COP_REPORT_SELECTION_PREFIX = 'copReportSelection:'

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const formatNumber = (value, digits = 2) => value != null && Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : '—'
const formatCenter = ({ copX, copY }) => Number.isFinite(copX) && Number.isFinite(copY)
  ? `(${formatNumber(copX)}, ${formatNumber(copY)})` : '—'
const formatOffset = (value, positive = '', negative = '') => Number.isFinite(value)
  ? `${formatNumber(value)}${value === 0 ? '' : ` (${value > 0 ? positive : negative})`}` : '—'
const safeArray = (value) => Array.isArray(value) ? value : []
const downsample = (items, limit = 160) => {
  if (!Array.isArray(items) || items.length <= limit) return items || []
  const bucketSize = Math.ceil(items.length / limit)
  const result = []
  for (let i = 0; i < items.length; i += bucketSize) {
    result.push(items[i])
  }
  const last = items[items.length - 1]
  if (result[result.length - 1] !== last) result.push(last)
  return result
}

const parseMaybeJson = (value) => {
  if (!value) return {}
  if (typeof value === 'object') return value
  if (typeof value !== 'string') return {}
  try {
    return JSON.parse(value)
  } catch {
    return {}
  }
}

const getMatrixKeys = (frames = []) => {
  const first = frames.find((frame) => Object.keys(frame?.data || {}).length)
  return Object.keys(first?.data || {}).filter((key) => Array.isArray(first.data[key]?.arr))
}

const keyCandidates = (key) => {
  const candidates = [key]
  if (typeof key === 'string' && key.includes('-')) candidates.push(key.split('-').pop())
  return [...new Set(candidates.filter(Boolean))]
}

const getReportMatrixKeys = (payload) => {
  const keys = Array.isArray(payload?.keys) && payload.keys.length ? payload.keys : getMatrixKeys(payload?.frames)
  const validKeys = keys.filter((key) => {
    const frame = safeArray(payload?.frames).find((item) => Array.isArray(item?.data?.[key]?.arr))
    return Boolean(frame)
  })
  const orderWeight = (key) => {
    if (String(key).includes('back')) return 1
    if (String(key).includes('sit')) return 2
    return 3
  }
  return [...new Set(validKeys)].sort((left, right) => orderWeight(left) - orderWeight(right) || String(left).localeCompare(String(right)))
}

const getMatrixLabel = (key, copy) => {
  if (String(key).includes('back')) return copy.back
  if (String(key).includes('sit')) return copy.seat
  return key || copy.surface
}

const getSensorTypeName = (key, copy) => {
  if (String(key).includes('back')) return copy.back
  if (String(key).includes('sit')) return copy.seat
  return String(key || '').replace(/endi-?/ig, '') || copy.sensor
}

const formatReportDateTime = (value) => {
  if (value === undefined || value === null || value === '') return '-'
  const numeric = Number(value)
  const date = Number.isFinite(numeric)
    ? new Date(numeric < 1e12 ? numeric * 1000 : numeric)
    : new Date(value)
  if (Number.isNaN(date.getTime())) return String(value).replace(/endi/ig, 'car')
  return date.toLocaleString('zh-CN', { hour12: false })
}

const getCollectionTime = (payload) => {
  const firstFrameTime = safeArray(payload?.frames).find((frame) => frame?.timestamp)?.timestamp
  return formatReportDateTime(payload?.collectedAt || firstFrameTime || payload?.date)
}

const normalizeRect = (source, matrixSize) => {
  const rect = source?.matrixRect || source?.rect || source?.range || source
  if (!rect || typeof rect !== 'object') return null

  let xStart = Number(rect.xStart ?? rect.startX ?? rect.x ?? rect.left ?? rect.colStart ?? rect.columnStart)
  let yStart = Number(rect.yStart ?? rect.startY ?? rect.y ?? rect.top ?? rect.rowStart)
  let xEnd = Number(rect.xEnd ?? rect.endX ?? rect.right ?? rect.colEnd ?? rect.columnEnd)
  let yEnd = Number(rect.yEnd ?? rect.endY ?? rect.bottom ?? rect.rowEnd)
  const width = Number(rect.width ?? rect.w ?? rect.length ?? rect.cols)
  const height = Number(rect.height ?? rect.h ?? rect.rows)

  if (!Number.isFinite(xEnd) && Number.isFinite(xStart) && Number.isFinite(width)) xEnd = xStart + width
  if (!Number.isFinite(yEnd) && Number.isFinite(yStart) && Number.isFinite(height)) yEnd = yStart + height
  if (![xStart, yStart, xEnd, yEnd].every(Number.isFinite)) return null

  xStart = clamp(Math.floor(Math.min(xStart, xEnd)), 0, matrixSize.width)
  yStart = clamp(Math.floor(Math.min(yStart, yEnd)), 0, matrixSize.height)
  xEnd = clamp(Math.ceil(Math.max(xStart + 1, xEnd)), 0, matrixSize.width)
  yEnd = clamp(Math.ceil(Math.max(yStart + 1, yEnd)), 0, matrixSize.height)
  if (xEnd <= xStart || yEnd <= yStart) return null
  return { xStart, yStart, xEnd, yEnd, width: xEnd - xStart, height: yEnd - yStart }
}

const unwrapSelectionList = (value) => {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return []
  for (const key of ['regions', 'areas', 'selections', 'boxes', 'selectArr', 'rangeArr', 'items']) {
    if (Array.isArray(value[key])) return value[key]
  }
  return [value]
}

const normalizeSelections = (selectValue, matrixKey, matrixSize, copy) => {
  const select = parseMaybeJson(selectValue)
  const matched = []
  const candidates = keyCandidates(matrixKey)
  Object.entries(select || {}).forEach(([key, value]) => {
    if (key === matrixKey || candidates.includes(key) || candidates.some((candidate) => key.endsWith(`-${candidate}`))) {
      matched.push(...unwrapSelectionList(value))
    }
  })

  if (!matched.length && Array.isArray(select)) matched.push(...select)

  return matched.map((item, index) => {
    const rect = normalizeRect(item, matrixSize)
    if (!rect) return null
    return {
      id: item.selectionId || item.id || `${matrixKey}-${index}`,
      name: item.selectionName || item.name || item.regionName || item.templateName || copy.selectionAreaName(index + 1),
      shapeType: item.shapeType || item.type || copy.shapeRectangle,
      sensorPart: item.sensorPart || item.matrixKey || matrixKey,
      createdAt: item.createdAt || item.created_at || '',
      color: item.color || item.bgc || ['#ff4d4f', '#fa8c16', '#52c41a', '#1677ff'][index % 4],
      rect,
    }
  }).filter(Boolean)
}

const buildSingleAnalysis = (payload, matrixKey, copy) => {
  const frames = safeArray(payload?.frames)
  const firstMatrix = frames.find(frame => Array.isArray(frame.data?.[matrixKey]?.arr))?.data[matrixKey]
  if (!firstMatrix) return null
  const size = inferReportMatrixSize(firstMatrix)
  const selections = normalizeSelections(payload?.select, matrixKey, size, copy)
  const durationSeconds = Number(payload?.durationMs) > 0 ? Number(payload.durationMs) / 1000 : Math.max(1, frames.length / (Number(payload?.sampleRate) || 60))
  const [system, part] = String(matrixKey).split('-')
  const surface = buildCalibratedReportSurface(frames, matrixKey, size, selections, durationSeconds, pointConfig[system]?.[part])
  return {
    ...surface,
    matrixKey,
    frames,
    size,
    sampleRate: Number(payload?.sampleRate) || (frames.length / durationSeconds),
    durationSeconds,
  }
}

const buildAnalysis = (payload, copy) => {
  const analyses = getReportMatrixKeys(payload)
    .map((key) => buildSingleAnalysis(payload, key, copy))
    .filter(Boolean)
  if (!analyses.length) return null
  return {
    ...analyses[0],
    analyses,
  }
}

const heatColor = (value, max) => {
  if (value == null || !Number.isFinite(Number(value))) return 'rgba(160,160,160,0.2)'
  if (!max || value <= 0) return 'rgb(0,153,255)'
  const [r, g, b] = jetWhite3NoWhite(0, max, value)
  return `rgb(${r},${g},${b})`
}

const REPORT_COPY = {
  zh: {
    seat: '坐垫',
    back: '靠背',
    surface: '传感面',
    sensor: '传感器',
    selectionAreaName: (index) => `框选区域${index}`,
    shapeRectangle: '矩形',
    offsetRight: '右',
    offsetLeft: '左',
    offsetFront: '前',
    offsetRear: '后',
    xAxisTimeLabel: '时间',
    axisUnit: (name, unit) => unit ? `${name}（${unit}）` : name,
    heatmapDescription: 'X轴为横向点位，Y轴为纵向点位。颜色表示各点的历史平均标定压强。',
    copDescription: '基于逐格标定压强计算的重心。X轴为左右偏移，Y轴为前后偏移，单位均为 mm。',
    forceTrendDescription: 'X轴表示采集时间（s），Y轴表示标定公式的压力总和（N）。',
    copDxTrendDescription: 'X轴表示采集时间（s），Y轴表示压强重心的左右偏移（mm）。',
    heatmapAriaLabel: (title) => `${title}，X轴为横向传感点，Y轴为纵向传感点`,
    heatmapEmpty: '暂无逐格标定压强',
    heatmapXAxis: 'X（传感点）',
    heatmapYAxis: 'Y（传感点）',
    emptyMessage: '暂无可用数据',
    copEmptyMessage: '暂无可计算重心的逐格压强',
    forceTotalLabel: '压力总和',
    xDistanceAxis: 'X轴距离（mm）',
    yDistanceAxis: 'Y轴距离（mm）',
    chartCenterPoint: '中心点',
    chartStartPoint: '起点',
    chartEndPoint: '终点',
    recordDataError: '报告数据读取失败',
    pdfExportSuccess: (path) => `PDF 已导出：${path}`,
    pdfExportFailed: 'PDF 导出失败',
    loadingMessage: '正在生成报告数据...',
    backButton: '返回',
    emptyHistoryMessage: '未找到可生成报告的历史数据',
    exportPdfButton: '导出 PDF',
    title: '标定压强与 COP 分析报告',
    metaRecordName: '历史文档名称：',
    metaRecordId: '历史文档ID：',
    metaMatrixSize: '矩阵尺寸：',
    metaIncludedSurfaces: '报告包含：',
    metaCollectionTime: '采集时间：',
    metaGeneratedTime: '生成时间：',
    metaReportVersion: '报告版本：',
    sectionOverview: '数据概览',
    metricFrames: '采样帧数',
    metricFramesUnit: '帧',
    metricDuration: '采样时长',
    metricDurationUnit: '秒',
    metricSampleRate: '采样率',
    metricSampleRateUnit: '帧/秒',
    metricMatrixSize: '矩阵尺寸',
    metricMatrixData: '矩阵数据',
    metricMatrixDataValue: '标定压强',
    metricCoordinateUnit: '坐标单位',
    sectionDistribution: (label) => `${label}压强分布与COP轨迹`,
    heatmapAverageTitle: (label) => `${label}平均压强热力图 (${PRESSURE_VISUALIZATION_UNIT})`,
    copChartTitle: (label) => `${label}COP轨迹图 (mm)`,
    heatmapOverlayTitle: (label) => `${label}框选区域叠加图`,
    forceTrendTitle: (label) => `${label}压力总和趋势图 (N)`,
    sectionMetrics: (label) => `${label}统计指标`,
    sectionCop: (label) => `${label}COP分析`,
    copDetailTitle: (label) => `${label}COP轨迹详图`,
    copDxTrendTitle: (label) => `${label}COP偏移趋势图 Dx`,
    copDxLabel: '左右偏移 Dx',
    sectionSelectionOverview: '框选区域总览',
    sectionSelectionDetails: '框选区域详细分析',
    appendixTitle: '附录（计算说明）',
    appendixFormulaTitle: '计算公式',
    appendixFormulaCop: (xFormula, yFormula) => `压强加权重心 ${xFormula}，${yFormula}。`,
    appendixFormulaPath: '轨迹长度为连续有效帧之间的重心移动距离之和。',
    appendixFormulaSpeed: '平均速度为轨迹长度除以采样时长。',
    appendixPhysicsTitle: '物理统计口径',
    appendixPhysicsPeak: '整面最大压强取各帧标定峰值的最大值。平均压强与有效点数取有效帧的平均值，有效点数四舍五入显示为整数。',
    appendixPhysicsForce: '压力总和和受压面积取各帧对应标定结果的平均值。',
    appendixPhysicsSelection: '框选压强、点数和重心取区域内的标定网格。局部总力或面积缺少标定结果时显示为“—”。',
    appendixDataTitle: '数据说明',
    appendixDataGenerated: '本报告基于历史数据统计帧结果自动生成。',
    appendixDataDisclaimer: '数据仅用于压力分布与受力趋势分析，不构成医学诊断。',
    footerTemplate: (time) => `报告生成时间：${time}　|　本报告由压力分析系统自动生成`,
    sectionSurfaceAnalysis: (label) => `${label}压强分布与COP分析`,
    surfaceLabel: '传感面：',
    sensorTypeLabel: '传感器类型：',
    selectionCountLabel: '框选数量：',
    copChartTitleSpaced: (label) => `${label} COP轨迹图 (mm)`,
    heatmapOverlayTitleCompact: (label) => `${label}框选叠加图`,
    forceTrendTitleCompact: (label) => `${label}压力总和趋势 (N)`,
    columnMaxPressure: `最大压强 (${PRESSURE_VISUALIZATION_UNIT})`,
    columnAveragePressure: `平均压强 (${PRESSURE_VISUALIZATION_UNIT})`,
    columnTotalForce: '压力总和 (N)',
    columnAdcSum: 'ADC总和 (ADC)',
    columnAdcMax: 'ADC最大值 (ADC)',
    columnEffectiveArea: '有效面积 (cm²)',
    columnEffectivePoints: '有效点数 (个)',
    columnCopCoordinate: 'COP坐标 (mm)',
    columnLateralOffset: '左右偏移 Dx (mm)',
    columnForeAftOffset: '前后偏移 Dy (mm)',
    columnPathLength: '轨迹长度 (mm)',
    columnAverageSpeed: '平均速度 (mm/s)',
    columnSwayRange: '摆动范围 (mm)',
    columnStability: '稳定性评分',
    noSelectionNote: '该传感面未包含框选区域。',
    columnIndex: '序号',
    columnRegionName: '区域名称',
    columnShapeType: '形状类型',
    columnForceShare: '总力占比 (%)',
    sectionRegionHeatmapTitle: '区域压强叠加图',
    regionAverageTrendTitle: `区域平均压强趋势 (${PRESSURE_VISUALIZATION_UNIT})`,
    averagePressureLabel: '平均压强',
    selectionLocalCopTitle: (label) => `${label}区域局部COP轨迹 (mm)`,
    columnMetric: '指标',
    columnValue: '数值',
    rowLocalCop: '局部COP (mm)',
    regionInfoTitle: '区域信息',
    regionInfoShape: (shape) => `形状类型：${shape}`,
    regionInfoRange: (xStart, xEnd, yStart, yEnd) => `坐标范围：X ${xStart}-${xEnd}，Y ${yStart}-${yEnd}`,
    regionInfoMatrixArea: (width, height) => `矩阵面积：${width} x ${height}`,
    regionInfoSurface: (label) => `所属表面：${label}`,
  },
  en: {
    seat: 'Seat',
    back: 'Back',
    surface: 'Sensing Surface',
    sensor: 'Sensor',
    selectionAreaName: (index) => `Selection Area ${index}`,
    shapeRectangle: 'Rectangle',
    offsetRight: 'right',
    offsetLeft: 'left',
    offsetFront: 'front',
    offsetRear: 'rear',
    xAxisTimeLabel: 'Time',
    axisUnit: (name, unit) => unit ? `${name} (${unit})` : name,
    heatmapDescription: 'The X axis is the horizontal sensor position and the Y axis is the vertical sensor position. Color shows the historical average calibrated pressure at each point.',
    copDescription: 'Center of pressure computed from the per-cell calibrated pressure. The X axis is the lateral offset and the Y axis is the fore-aft offset, both in mm.',
    forceTrendDescription: 'The X axis is the acquisition time (s) and the Y axis is the total force from the calibration formula (N).',
    copDxTrendDescription: 'The X axis is the acquisition time (s) and the Y axis is the lateral offset of the pressure center (mm).',
    heatmapAriaLabel: (title) => `${title}, X axis: horizontal sensor points, Y axis: vertical sensor points`,
    heatmapEmpty: 'No per-cell calibrated pressure',
    heatmapXAxis: 'X (sensor points)',
    heatmapYAxis: 'Y (sensor points)',
    emptyMessage: 'No data available',
    copEmptyMessage: 'No per-cell pressure to compute the center of pressure',
    forceTotalLabel: 'Total Force',
    xDistanceAxis: 'X Axis Distance (mm)',
    yDistanceAxis: 'Y Axis Distance (mm)',
    chartCenterPoint: 'Center',
    chartStartPoint: 'Start',
    chartEndPoint: 'End',
    recordDataError: 'Failed to load report data',
    pdfExportSuccess: (path) => `PDF exported: ${path}`,
    pdfExportFailed: 'Failed to export PDF',
    loadingMessage: 'Generating report data...',
    backButton: 'Back',
    emptyHistoryMessage: 'No history data available for the report',
    exportPdfButton: 'Export PDF',
    title: 'Calibrated Pressure and COP Analysis Report',
    metaRecordName: 'Record Name: ',
    metaRecordId: 'Record ID: ',
    metaMatrixSize: 'Matrix Size: ',
    metaIncludedSurfaces: 'Included Surfaces: ',
    metaCollectionTime: 'Collection Time: ',
    metaGeneratedTime: 'Generated At: ',
    metaReportVersion: 'Report Version: ',
    sectionOverview: 'Data Overview',
    metricFrames: 'Frames',
    metricFramesUnit: 'frames',
    metricDuration: 'Duration',
    metricDurationUnit: 's',
    metricSampleRate: 'Sample Rate',
    metricSampleRateUnit: 'fps',
    metricMatrixSize: 'Matrix Size',
    metricMatrixData: 'Matrix Data',
    metricMatrixDataValue: 'Calibrated Pressure',
    metricCoordinateUnit: 'Coordinate Unit',
    sectionDistribution: (label) => `${label} Pressure Distribution and COP Trajectory`,
    heatmapAverageTitle: (label) => `${label} Average Pressure Heatmap (${PRESSURE_VISUALIZATION_UNIT})`,
    copChartTitle: (label) => `${label} COP Trajectory (mm)`,
    heatmapOverlayTitle: (label) => `${label} Selection Overlay`,
    forceTrendTitle: (label) => `${label} Total Force Trend (N)`,
    sectionMetrics: (label) => `${label} Metrics`,
    sectionCop: (label) => `${label} COP Analysis`,
    copDetailTitle: (label) => `${label} COP Trajectory Detail`,
    copDxTrendTitle: (label) => `${label} COP Offset Trend Dx`,
    copDxLabel: 'Lateral Offset Dx',
    sectionSelectionOverview: 'Selection Area Overview',
    sectionSelectionDetails: 'Selection Area Details',
    appendixTitle: 'Appendix (Calculation Notes)',
    appendixFormulaTitle: 'Formulas',
    appendixFormulaCop: (xFormula, yFormula) => `Pressure-weighted center of pressure ${xFormula}, ${yFormula}.`,
    appendixFormulaPath: 'Path length is the sum of the center-of-pressure movement between consecutive valid frames.',
    appendixFormulaSpeed: 'Average speed is the path length divided by the sampling duration.',
    appendixPhysicsTitle: 'Statistical Definitions',
    appendixPhysicsPeak: 'Surface maximum pressure is the highest calibrated peak across all frames. Average pressure and valid points are averaged over valid frames; valid points are rounded to integers.',
    appendixPhysicsForce: 'Total force and contact area are averaged over the per-frame calibration results.',
    appendixPhysicsSelection: 'Selection pressure, point count and center of pressure use the calibrated grid inside the region. Local force or area shows “—” when the calibration result is missing.',
    appendixDataTitle: 'Data Notes',
    appendixDataGenerated: 'This report is generated automatically from the statistics of the historical frames.',
    appendixDataDisclaimer: 'The data is for pressure distribution and force trend analysis only and does not constitute a medical diagnosis.',
    footerTemplate: (time) => `Report generated at: ${time} | This report was generated automatically by the pressure analysis system`,
    sectionSurfaceAnalysis: (label) => `${label} Pressure Distribution and COP Analysis`,
    surfaceLabel: 'Sensing Surface: ',
    sensorTypeLabel: 'Sensor Type: ',
    selectionCountLabel: 'Selection Areas: ',
    copChartTitleSpaced: (label) => `${label} COP Trajectory (mm)`,
    heatmapOverlayTitleCompact: (label) => `${label} Selection Overlay`,
    forceTrendTitleCompact: (label) => `${label} Total Force Trend (N)`,
    columnMaxPressure: `Maximum Pressure (${PRESSURE_VISUALIZATION_UNIT})`,
    columnAveragePressure: `Average Pressure (${PRESSURE_VISUALIZATION_UNIT})`,
    columnTotalForce: 'Total Force (N)',
    columnAdcSum: 'ADC Sum (ADC)',
    columnAdcMax: 'ADC Max (ADC)',
    columnEffectiveArea: 'Effective Area (cm²)',
    columnEffectivePoints: 'Valid Points',
    columnCopCoordinate: 'COP Coordinate (mm)',
    columnLateralOffset: 'Lateral Offset Dx (mm)',
    columnForeAftOffset: 'Fore-aft Offset Dy (mm)',
    columnPathLength: 'Path Length (mm)',
    columnAverageSpeed: 'Average Speed (mm/s)',
    columnSwayRange: 'Sway Range (mm)',
    columnStability: 'Stability Score',
    noSelectionNote: 'This sensing surface contains no selection areas.',
    columnIndex: 'No.',
    columnRegionName: 'Region Name',
    columnShapeType: 'Shape',
    columnForceShare: 'Force Share (%)',
    sectionRegionHeatmapTitle: 'Region Pressure Overlay',
    regionAverageTrendTitle: `Region Average Pressure Trend (${PRESSURE_VISUALIZATION_UNIT})`,
    averagePressureLabel: 'Average Pressure',
    selectionLocalCopTitle: (label) => `${label} Region Local COP Trajectory (mm)`,
    columnMetric: 'Metric',
    columnValue: 'Value',
    rowLocalCop: 'Local COP (mm)',
    regionInfoTitle: 'Region Info',
    regionInfoShape: (shape) => `Shape: ${shape}`,
    regionInfoRange: (xStart, xEnd, yStart, yEnd) => `Coordinate Range: X ${xStart}-${xEnd}, Y ${yStart}-${yEnd}`,
    regionInfoMatrixArea: (width, height) => `Matrix Area: ${width} x ${height}`,
    regionInfoSurface: (label) => `Surface: ${label}`,
  },
}

const useReportCopy = () => {
  const { i18n } = useTranslation()
  const isEnglish = String(i18n.language || localStorage.getItem('language') || '').toLowerCase().startsWith('en')
  return REPORT_COPY[isEnglish ? 'en' : 'zh']
}

const getForceTotalSeries = (items) => safeArray(items).map((item) => item?.forceSum ?? null)

function Heatmap({ matrix, selections = [], activeSelection = null, title, description }) {
  const copy = useReportCopy()
  const showDescription = description ?? copy.heatmapDescription
  const arr = safeArray(matrix?.arr)
  const { width, height } = inferReportMatrixSize(matrix)
  const max = Math.max(0, ...arr.filter(Number.isFinite))
  const axisLeft = 7
  const axisRight = 2
  const axisTop = 2
  const axisBottom = 7
  return (
    <div className="report-chart">
      <div className="chart-title">{title}</div>
      {showDescription ? <div className="chart-description">{showDescription}</div> : null}
      {arr.some(Number.isFinite) ? <svg
        viewBox={`${-axisLeft} ${-axisTop} ${width + axisLeft + axisRight} ${height + axisTop + axisBottom}`}
        className="heatmap-svg"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={copy.heatmapAriaLabel(title)}
      >
        {arr.map((value, index) => (
          <rect key={index} x={index % width} y={Math.floor(index / width)} width="1" height="1" fill={heatColor(value, max)} />
        ))}
        {selections.map((selection) => {
          const isActive = !activeSelection || activeSelection.id === selection.id
          const rect = selection.rect
          return (
            <g key={selection.id} opacity={isActive ? 1 : 0.35}>
              <rect x={rect.xStart} y={rect.yStart} width={rect.width} height={rect.height} fill="none" stroke={selection.color} strokeWidth="1.2" />
              <text x={rect.xStart + 1} y={Math.max(4, rect.yStart - 1)} fill="#fff" fontSize="3">{selection.name}</text>
            </g>
          )
        })}
        <line x1="0" y1={height} x2={width} y2={height} stroke="#64748b" strokeWidth="0.25" />
        <line x1="0" y1="0" x2="0" y2={height} stroke="#64748b" strokeWidth="0.25" />
        <text x={width / 2} y={height + 5} textAnchor="middle" fill="#475569" fontSize="2.5">{copy.heatmapXAxis}</text>
        <text
          x={-height / 2}
          y={-4.5}
          textAnchor="middle"
          fill="#475569"
          fontSize="2.5"
          transform="rotate(-90)"
        >{copy.heatmapYAxis}</text>
      </svg> : <div className="report-chart-empty">{copy.heatmapEmpty}</div>}
    </div>
  )
}

function ReportEChart({ option, title, className = '', description = '' }) {
  const chartRef = useRef(null)
  const chartInstanceRef = useRef(null)

  useEffect(() => {
    if (!chartRef.current) return undefined
    const chart = echarts.init(chartRef.current, null, { renderer: 'canvas' })
    chartInstanceRef.current = chart
    chart.setOption(option, true)

    const resize = () => chart.resize()
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(resize)
      : null
    observer?.observe(chartRef.current)
    window.addEventListener('resize', resize)

    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', resize)
      chart.dispose()
      chartInstanceRef.current = null
    }
  }, [])

  useEffect(() => {
    chartInstanceRef.current?.setOption(option, true)
  }, [option])

  return (
    <div className="report-chart">
      <div className="chart-title">{title}</div>
      {description ? <div className="chart-description">{description}</div> : null}
      <div ref={chartRef} className={`report-echart ${className}`} />
    </div>
  )
}

function LineChart({
  series = [],
  title,
  color = '#1677ff',
  xLabel: xLabelProp,
  xUnit = 's',
  yLabel: yLabelProp,
  yUnit = 'N',
  sampleRate = 0,
  description = '',
}) {
  const copy = useReportCopy()
  const xLabel = xLabelProp ?? copy.xAxisTimeLabel
  const yLabel = yLabelProp ?? copy.forceTotalLabel
  const source = series.map((value, index) => ({ value: Number.isFinite(value) ? value : null, index }))
  const sampled = downsample(source, 180)
  const sampleRateValue = Number(sampleRate)
  const hasSampleRate = Number.isFinite(sampleRateValue) && sampleRateValue > 0
  const chartData = sampled.map((item) => [
    hasSampleRate ? Number((item.index / sampleRateValue).toFixed(2)) : item.index,
    item.value,
  ])
  const formatAxisName = copy.axisUnit
  const option = useMemo(() => ({
    animation: false,
    grid: { left: 48, right: 14, top: 22, bottom: 44, containLabel: true },
    tooltip: { trigger: 'axis', confine: true },
    xAxis: {
      type: 'value',
      boundaryGap: false,
      name: formatAxisName(xLabel, xUnit),
      nameLocation: 'middle',
      nameGap: 28,
      nameTextStyle: { color: '#475569', fontSize: 11 },
      axisLine: { lineStyle: { color: '#cbdaf0' } },
      axisTick: { show: false },
      axisLabel: {
        color: '#64748b',
        fontSize: 11,
        formatter: (value) => Number(value).toFixed(2).replace(/\.?0+$/, ''),
      },
    },
    yAxis: {
      type: 'value',
      name: formatAxisName(yLabel, yUnit),
      nameLocation: 'middle',
      nameGap: 42,
      nameRotate: 90,
      nameTextStyle: { color: '#475569', fontSize: 11 },
      splitNumber: 4,
      splitLine: { lineStyle: { color: '#e5edf8' } },
      axisLine: { show: true, lineStyle: { color: '#cbdaf0' } },
      axisLabel: {
        color: '#64748b',
        fontSize: 11,
        hideOverlap: true,
        margin: 8,
        formatter: (value) => Number(value).toFixed(2).replace(/\.?0+$/, ''),
      },
    },
    series: [{
      type: 'line',
      data: chartData,
      smooth: true,
      showSymbol: sampled.length <= 60,
      symbolSize: 4,
      lineStyle: { color, width: 2 },
      itemStyle: { color },
      areaStyle: { color: 'rgba(22, 119, 255, 0.08)' },
    }],
  }), [chartData, color, copy, sampled.length, xLabel, xUnit, yLabel, yUnit])

  return series.some(Number.isFinite)
    ? <ReportEChart title={title} option={option} description={description} />
    : <EmptyChart title={title} description={description} />
}

function CopChart({ series = [], title, description }) {
  const copy = useReportCopy()
  const showDescription = description ?? copy.copDescription
  const samples = downsample(series, 180)
  const points = samples.filter((item) => Number.isFinite(item.copX) && Number.isFinite(item.copY))
  const rawMaxAbs = Math.max(40, ...points.flatMap((item) => [Math.abs(item.copX), Math.abs(item.copY)]))
  const maxAbs = Math.ceil(rawMaxAbs / 10) * 10
  const axisInterval = maxAbs / 2
  const start = points[0]
  const end = points[points.length - 1]
  const option = useMemo(() => ({
    animation: false,
    grid: { left: 42, right: 12, top: 26, bottom: 38, containLabel: false },
    tooltip: {
      trigger: 'item',
      confine: true,
      formatter: (params) => {
        const value = params.value || []
        return `${params.seriesName}<br/>Dx: ${formatNumber(value[0])} mm<br/>Dy: ${formatNumber(value[1])} mm`
      },
    },
    xAxis: {
      type: 'value',
      min: -maxAbs,
      max: maxAbs,
      interval: axisInterval,
      name: copy.xDistanceAxis,
      nameLocation: 'middle',
      nameGap: 26,
      nameTextStyle: { color: '#475569', fontSize: 10 },
      splitNumber: 4,
      axisLine: { lineStyle: { color: '#cbdaf0' } },
      axisLabel: {
        color: '#64748b',
        fontSize: 10,
        hideOverlap: true,
        formatter: (value) => String(Math.round(Number(value) || 0)),
      },
      splitLine: { lineStyle: { color: '#e5edf8' } },
    },
    yAxis: {
      type: 'value',
      min: -maxAbs,
      max: maxAbs,
      interval: axisInterval,
      name: copy.yDistanceAxis,
      nameLocation: 'end',
      nameGap: 7,
      nameRotate: 0,
      nameTextStyle: {
        color: '#475569',
        fontSize: 10,
        align: 'left',
        verticalAlign: 'bottom',
        padding: [0, 0, 1, 4],
      },
      splitNumber: 4,
      axisLine: { lineStyle: { color: '#cbdaf0' } },
      axisLabel: {
        color: '#64748b',
        fontSize: 10,
        hideOverlap: true,
        formatter: (value) => String(Math.round(Number(value) || 0)),
      },
      splitLine: { lineStyle: { color: '#e5edf8' } },
    },
    series: [
      {
        name: 'COP',
        type: 'line',
        data: samples.map((item) => [item.copX, item.copY]),
        showSymbol: false,
        lineStyle: { color: '#1d4ed8', width: 2 },
      },
      {
        name: copy.chartCenterPoint,
        type: 'scatter',
        data: [[0, 0]],
        symbolSize: 6,
        itemStyle: { color: '#fa8c16' },
      },
      {
        name: copy.chartStartPoint,
        type: 'scatter',
        data: start ? [[start.copX, start.copY]] : [],
        symbolSize: 7,
        itemStyle: { color: '#16a34a' },
      },
      {
        name: copy.chartEndPoint,
        type: 'scatter',
        data: end ? [[end.copX, end.copY]] : [],
        symbolSize: 7,
        itemStyle: { color: '#dc2626' },
      },
    ],
  }), [axisInterval, copy, end, maxAbs, samples, start])

  return series.some(item => Number.isFinite(item.copX) && Number.isFinite(item.copY))
    ? <ReportEChart title={title} option={option} className="cop-echart" description={showDescription} />
    : <EmptyChart title={title} description={showDescription} message={copy.copEmptyMessage} />
}

function EmptyChart({ title, description, message }) {
  const copy = useReportCopy()
  return (
    <div className="report-chart">
      <div className="chart-title">{title}</div>
      {description ? <div className="chart-description">{description}</div> : null}
      <div className="report-chart-empty">{message ?? copy.emptyMessage}</div>
    </div>
  )
}

function MetricCard({ label, value, unit }) {
  return (
    <div className="metric-card">
      <FilePdfOutlined />
      <div>
        <div className="metric-label">{label}</div>
        <div className="metric-value">{value}<span>{unit}</span></div>
      </div>
    </div>
  )
}

function CopReport() {
  const copy = useReportCopy()
  const navigate = useNavigate()
  const location = useLocation()
  const [loading, setLoading] = useState(true)
  const [payload, setPayload] = useState(null)
  const [exporting, setExporting] = useState(false)
  const query = new URLSearchParams(location.search)
  const date = query.get('date') || query.get('time') || ''
  const source = query.get('source') || ''
  const fileName = query.get('fileName') || ''
  const selectionId = query.get('selectionId') || ''

  useEffect(() => {
    if (!date && !fileName) {
      setLoading(false)
      return
    }
    const requestPayload = { date, source, fileName }
    if (selectionId) {
      const selectionKey = `${COP_REPORT_SELECTION_PREFIX}${selectionId}`
      const selectJson = parseMaybeJson(sessionStorage.getItem(selectionKey))
      if (selectJson && Object.keys(selectJson).length) {
        requestPayload.selectJson = selectJson
      }
      sessionStorage.removeItem(selectionKey)
    }
    setLoading(true)
    axios({
      method: 'post',
      url: `${localAddress}/copReportData`,
      params: buildFallbackParams(requestPayload),
      data: requestPayload,
    }).then((res) => {
      if (res.data?.code !== 0) {
        message.error(res.data?.message || copy.recordDataError)
        setPayload(null)
        return
      }
      setPayload(res.data.data)
    }).catch((err) => {
      message.error(err.message || copy.recordDataError)
      setPayload(null)
    }).finally(() => setLoading(false))
  }, [date, source, fileName, selectionId])

  const analysis = useMemo(() => buildAnalysis(payload, copy), [payload, copy])
  const generatedTime = payload?.generatedAt ? new Date(payload.generatedAt).toLocaleString() : new Date().toLocaleString()

  const backToHome = () => {
    const store = useEquipStore.getState()
    store.setDataStatus('realtime')
    store.setPlaybackHasSelection(false)
    store.setPlaybackRecordDate('')
    store.setHistoryChart({ pressArr: {}, areaArr: {} })
    store.setHistoryStatus({ index: 0, timestamp: '' })
    store.setSelectArr([])
    window.dispatchEvent(new CustomEvent('report-return-realtime'))
    axios.post(`${localAddress}/cancalDbPlay`).catch(() => {})
    navigate('/')
  }

  const exportPdf = async () => {
    setExporting(true)
    try {
      const fileName = `COP_Report_${payload?.name || payload?.date || Date.now()}.pdf`
      if (window.electronAPI?.exportCurrentPagePdf) {
        const result = await window.electronAPI.exportCurrentPagePdf({ fileName })
        if (!result?.canceled) message.success(copy.pdfExportSuccess(result.filePath))
      } else {
        window.print()
      }
    } catch (err) {
      message.error(err.message || copy.pdfExportFailed)
    } finally {
      setExporting(false)
    }
  }

  if (loading) {
    return <AsyncState status="loading" message={copy.loadingMessage} className="cop-report-loading" />
  }
  if (!analysis) {
    return (
      <div className="cop-report-page">
        <div className="report-toolbar">
          <Button icon={<ArrowLeftOutlined />} onClick={backToHome}>{copy.backButton}</Button>
        </div>
        <AsyncState status="empty" message={copy.emptyHistoryMessage} />
      </div>
    )
  }

  const { totalSummary, averageMatrix, metrics, selections, size, sampleRate } = analysis
  const allAnalyses = analysis.analyses || [analysis]
  const collectionTime = getCollectionTime(payload)
  const primaryLabel = getMatrixLabel(analysis.matrixKey, copy)

  return (
    <div className="cop-report-page">
      <div className="report-toolbar">
        <Button icon={<ArrowLeftOutlined />} onClick={backToHome}>{copy.backButton}</Button>
        <Button type="primary" icon={<DownloadOutlined />} loading={exporting} onClick={exportPdf}>{copy.exportPdfButton}</Button>
      </div>

      <main className="cop-report-sheet">
        <h1>{copy.title}</h1>
        <section className="report-meta">
          <div><span>{copy.metaRecordName}</span>{payload.name || payload.date}</div>
          <div><span>{copy.metaRecordId}</span>{payload.id}</div>
          <div><span>{copy.metaMatrixSize}</span>{size.width} x {size.height}</div>
          <div><span>{copy.metaIncludedSurfaces}</span>{allAnalyses.map((item) => getMatrixLabel(item.matrixKey, copy)).join(' / ')}</div>
          <div><span>{copy.metaCollectionTime}</span>{collectionTime}</div>
          <div><span>{copy.metaGeneratedTime}</span>{generatedTime}</div>
          <div><span>{copy.metaReportVersion}</span>v1.0</div>
        </section>

        <ReportSection index="1" title={copy.sectionOverview}>
          <div className="metric-grid">
            <MetricCard label={copy.metricFrames} value={payload.frameCount || analysis.frames.length} unit={copy.metricFramesUnit} />
            <MetricCard label={copy.metricDuration} value={formatNumber(analysis.durationSeconds, 2)} unit={copy.metricDurationUnit} />
            <MetricCard label={copy.metricSampleRate} value={formatNumber(analysis.sampleRate, 1)} unit={copy.metricSampleRateUnit} />
            <MetricCard label={copy.metricMatrixSize} value={`${size.width} x ${size.height}`} unit="" />
            <MetricCard label={copy.metricMatrixData} value={copy.metricMatrixDataValue} unit={PRESSURE_VISUALIZATION_UNIT} />
            <MetricCard label={copy.metricCoordinateUnit} value="mm" unit="" />
          </div>
        </ReportSection>

        <ReportSection index="2" title={copy.sectionDistribution(primaryLabel)}>
          <div className="chart-grid four">
            <Heatmap matrix={averageMatrix} selections={selections} title={copy.heatmapAverageTitle(primaryLabel)} />
            <CopChart series={metrics} title={copy.copChartTitle(primaryLabel)} />
            <Heatmap matrix={averageMatrix} selections={selections} title={copy.heatmapOverlayTitle(primaryLabel)} />
            <LineChart series={getForceTotalSeries(metrics)} title={copy.forceTrendTitle(primaryLabel)} color="#1d4ed8" yLabel={copy.forceTotalLabel} yUnit="N" sampleRate={sampleRate} description={copy.forceTrendDescription} />
          </div>
        </ReportSection>

        <ReportSection index="3" title={copy.sectionMetrics(primaryLabel)}>
          <SurfaceMetricsTable summary={totalSummary} />
        </ReportSection>

        <ReportSection index="4" title={copy.sectionCop(primaryLabel)}>
          <CopMetricsTable summary={totalSummary} />
          <div className="chart-grid two">
            <CopChart series={metrics} title={copy.copDetailTitle(primaryLabel)} />
            <LineChart series={metrics.map((item) => item.copX)} title={copy.copDxTrendTitle(primaryLabel)} color="#1677ff" yLabel={copy.copDxLabel} yUnit="mm" sampleRate={sampleRate} description={copy.copDxTrendDescription} />
          </div>
        </ReportSection>

        <ReportSection index="5" title={copy.sectionSelectionOverview}>
          <SelectionOverview selections={selections} surfaceForce={totalSummary.forceSum} />
        </ReportSection>

        {selections.length ? (
          <ReportSection index="6" title={copy.sectionSelectionDetails}>
            <SelectionDetails selections={selections} averageMatrix={averageMatrix} label={primaryLabel} sampleRate={sampleRate} />
          </ReportSection>
        ) : null}

        {allAnalyses.slice(1).map((surfaceAnalysis, index) => (
          <SurfaceAnalysisReport
            key={surfaceAnalysis.matrixKey}
            analysis={surfaceAnalysis}
            indexLabel={`${selections.length ? 7 : 6}.${index + 1}`}
          />
        ))}

        <ReportSection index={selections.length ? '8' : '7'} title={copy.appendixTitle}>
          <div className="appendix-grid">
            <div>
              <b>{copy.appendixFormulaTitle}</b>
              <p>{copy.appendixFormulaCop('X = Σ(Pᵢ × xᵢ) / ΣPᵢ', 'Y = Σ(Pᵢ × yᵢ) / ΣPᵢ')}</p>
              <p>{copy.appendixFormulaPath}</p>
              <p>{copy.appendixFormulaSpeed}</p>
            </div>
            <div>
              <b>{copy.appendixPhysicsTitle}</b>
              <p>{copy.appendixPhysicsPeak}</p>
              <p>{copy.appendixPhysicsForce}</p>
              <p>{copy.appendixPhysicsSelection}</p>
            </div>
            <div>
              <b>{copy.appendixDataTitle}</b>
              <p>{copy.appendixDataGenerated}</p>
              <p>{copy.appendixDataDisclaimer}</p>
            </div>
          </div>
        </ReportSection>

        <footer>{copy.footerTemplate(generatedTime)}</footer>
      </main>
    </div>
  )
}

function SurfaceAnalysisReport({ analysis, indexLabel }) {
  const copy = useReportCopy()
  const { totalSummary, averageMatrix, metrics, selections, size, matrixKey, sampleRate } = analysis
  const label = getMatrixLabel(matrixKey, copy)
  return (
    <ReportSection index={indexLabel} title={copy.sectionSurfaceAnalysis(label)}>
      <div className="surface-summary">
        <div><span>{copy.surfaceLabel}</span>{label}</div>
        <div><span>{copy.sensorTypeLabel}</span>{getSensorTypeName(matrixKey, copy)}</div>
        <div><span>{copy.metaMatrixSize}</span>{size.width} x {size.height}</div>
        <div><span>{copy.selectionCountLabel}</span>{selections.length}</div>
      </div>
      <div className="chart-grid four">
        <Heatmap matrix={averageMatrix} selections={selections} title={copy.heatmapAverageTitle(label)} />
        <CopChart series={metrics} title={copy.copChartTitleSpaced(label)} />
        <Heatmap matrix={averageMatrix} selections={selections} title={copy.heatmapOverlayTitleCompact(label)} />
        <LineChart series={getForceTotalSeries(metrics)} title={copy.forceTrendTitleCompact(label)} color="#1d4ed8" yLabel={copy.forceTotalLabel} yUnit="N" sampleRate={sampleRate} description={copy.forceTrendDescription} />
      </div>
      <SurfaceMetricsTable summary={totalSummary} />
      <CopMetricsTable summary={totalSummary} />
      <SelectionOverview selections={selections} surfaceForce={totalSummary.forceSum} />
      {selections.length ? (
        <div className="surface-selection-list">
          <SelectionDetails selections={selections} averageMatrix={averageMatrix} label={label} sampleRate={sampleRate} />
        </div>
      ) : null}
    </ReportSection>
  )
}

function SurfaceMetricsTable({ summary }) {
  const copy = useReportCopy()
  return (
    <DataTable
      columns={[
        copy.columnMaxPressure, copy.columnAveragePressure,
        copy.columnTotalForce, copy.columnAdcSum, copy.columnAdcMax, copy.columnEffectiveArea, copy.columnEffectivePoints,
      ]}
      rows={[[
        formatNumber(summary.pMax, 3),
        formatNumber(summary.pAvg, 3),
        formatNumber(summary.forceSum),
        formatNumber(summary.adcSum, 0),
        formatNumber(summary.adcMax, 0),
        formatNumber(summary.effectiveArea),
        formatNumber(summary.effectivePoints, 0),
      ]]}
    />
  )
}

function CopMetricsTable({ summary }) {
  const copy = useReportCopy()
  return (
    <DataTable
      columns={[
        copy.columnCopCoordinate, copy.columnLateralOffset, copy.columnForeAftOffset, copy.columnPathLength,
        copy.columnAverageSpeed, copy.columnSwayRange, copy.columnStability,
      ]}
      rows={[[
        formatCenter(summary),
        formatOffset(summary.copX, copy.offsetRight, copy.offsetLeft),
        formatOffset(summary.copY, copy.offsetFront, copy.offsetRear),
        formatNumber(summary.pathLength),
        formatNumber(summary.avgSpeed),
        Number.isFinite(summary.swayX) && Number.isFinite(summary.swayY)
          ? `${formatNumber(summary.swayX)} / ${formatNumber(summary.swayY)}` : '—',
        formatNumber(summary.stability, 1),
      ]]}
    />
  )
}

function SelectionOverview({ selections, surfaceForce }) {
  const copy = useReportCopy()
  if (!selections.length) return <div className="empty-note">{copy.noSelectionNote}</div>
  return (
    <DataTable
      columns={[
        copy.columnIndex, copy.columnRegionName, copy.columnShapeType, copy.columnEffectiveArea, copy.columnTotalForce, copy.columnForceShare,
        copy.columnMaxPressure, copy.columnAveragePressure,
        copy.columnEffectivePoints, copy.columnCopCoordinate,
      ]}
      rows={selections.map(({ name, shapeType, summary }, index) => [
        index + 1,
        name,
        shapeType,
        formatNumber(summary.effectiveArea),
        formatNumber(summary.forceSum),
        formatNumber(Number.isFinite(summary.forceSum) && surfaceForce > 0 ? 100 * summary.forceSum / surfaceForce : null, 1),
        formatNumber(summary.pMax, 3),
        formatNumber(summary.pAvg, 3),
        formatNumber(summary.effectivePoints, 0),
        formatCenter(summary),
      ])}
    />
  )
}

function SelectionDetails({ selections, averageMatrix, label, sampleRate }) {
  const copy = useReportCopy()
  return selections.map((selection, index) => {
    const { summary } = selection
    return (
      <div className="selection-detail" key={selection.id}>
        <h3><span style={{ background: selection.color }}>{index + 1}</span>{selection.name}</h3>
        <div className="selection-detail-grid">
          <Heatmap matrix={averageMatrix} selections={[selection]} activeSelection={selection} title={copy.sectionRegionHeatmapTitle} />
          <LineChart
            series={selection.series.map(frame => frame.pAvg)}
            title={copy.regionAverageTrendTitle}
            color={selection.color}
            yLabel={copy.averagePressureLabel}
            yUnit={PRESSURE_VISUALIZATION_UNIT}
            sampleRate={sampleRate}
          />
          <CopChart series={selection.series} title={copy.selectionLocalCopTitle(label)} />
          <DataTable
            columns={[copy.columnMetric, copy.columnValue]}
            rows={[
              [copy.columnMaxPressure, formatNumber(summary.pMax, 3)],
              [copy.columnAveragePressure, formatNumber(summary.pAvg, 3)],
              [copy.columnTotalForce, formatNumber(summary.forceSum)],
              [copy.columnEffectiveArea, formatNumber(summary.effectiveArea)],
              [copy.columnEffectivePoints, formatNumber(summary.effectivePoints, 0)],
              [copy.rowLocalCop, formatCenter(summary)],
              [copy.columnAdcSum, formatNumber(summary.adcSum, 0)],
              [copy.columnAdcMax, formatNumber(summary.adcMax, 0)],
            ]}
          />
          <div className="region-info">
            <b>{copy.regionInfoTitle}</b>
            <p>{copy.regionInfoShape(selection.shapeType)}</p>
            <p>{copy.regionInfoRange(selection.rect.xStart, selection.rect.xEnd - 1, selection.rect.yStart, selection.rect.yEnd - 1)}</p>
            <p>{copy.regionInfoMatrixArea(selection.rect.width, selection.rect.height)}</p>
            <p>{copy.regionInfoSurface(getMatrixLabel(selection.sensorPart, copy))}</p>
          </div>
        </div>
      </div>
    )
  })
}

function ReportSection({ index, title, children }) {
  return (
    <section className="report-section">
      <h2><span>{index}.</span>{title}</h2>
      {children}
    </section>
  )
}

function DataTable({ columns, rows }) {
  return (
    <table className="report-table">
      <thead>
        <tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, rowIndex) => (
          <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={`${rowIndex}-${cellIndex}`}>{cell}</td>)}</tr>
        ))}
      </tbody>
    </table>
  )
}

export default CopReport
