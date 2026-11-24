import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Button, message } from 'antd'
import { ArrowLeftOutlined, DownloadOutlined, FilePdfOutlined } from '@ant-design/icons'
import axios from 'axios'
import * as echarts from 'echarts'
import { useLocation, useNavigate } from 'react-router-dom'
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
const formatOffset = (value, positive, negative) => Number.isFinite(value)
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

const getMatrixLabel = (key) => {
  if (String(key).includes('back')) return '靠背'
  if (String(key).includes('sit')) return '坐垫'
  return key || '传感面'
}

const getSensorTypeName = (key) => {
  if (String(key).includes('back')) return '靠背'
  if (String(key).includes('sit')) return '坐垫'
  return String(key || '').replace(/endi-?/ig, '') || '传感器'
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

const normalizeSelections = (selectValue, matrixKey, matrixSize) => {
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
      name: item.selectionName || item.name || item.regionName || item.templateName || `框选区域${index + 1}`,
      shapeType: item.shapeType || item.type || '矩形',
      sensorPart: item.sensorPart || item.matrixKey || matrixKey,
      createdAt: item.createdAt || item.created_at || '',
      color: item.color || item.bgc || ['#ff4d4f', '#fa8c16', '#52c41a', '#1677ff'][index % 4],
      rect,
    }
  }).filter(Boolean)
}

const buildSingleAnalysis = (payload, matrixKey) => {
  const frames = safeArray(payload?.frames)
  const firstMatrix = frames.find(frame => Array.isArray(frame.data?.[matrixKey]?.arr))?.data[matrixKey]
  if (!firstMatrix) return null
  const size = inferReportMatrixSize(firstMatrix)
  const selections = normalizeSelections(payload?.select, matrixKey, size)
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

const buildAnalysis = (payload) => {
  const analyses = getReportMatrixKeys(payload)
    .map((key) => buildSingleAnalysis(payload, key))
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

const HEATMAP_DESCRIPTION = 'X轴为横向点位，Y轴为纵向点位。颜色表示各点的历史平均标定压强。'
const COP_DESCRIPTION = '基于逐格标定压强计算的重心。X轴为左右偏移，Y轴为前后偏移，单位均为 mm。'
const FORCE_TREND_DESCRIPTION = 'X轴表示采集时间（s），Y轴表示标定公式的压力总和（N）。'
const COP_DX_TREND_DESCRIPTION = 'X轴表示采集时间（s），Y轴表示压强重心的左右偏移（mm）。'

const getForceTotalSeries = (items) => safeArray(items).map((item) => item?.forceSum ?? null)

function Heatmap({ matrix, selections = [], activeSelection = null, title, description = HEATMAP_DESCRIPTION }) {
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
      {description ? <div className="chart-description">{description}</div> : null}
      {arr.some(Number.isFinite) ? <svg
        viewBox={`${-axisLeft} ${-axisTop} ${width + axisLeft + axisRight} ${height + axisTop + axisBottom}`}
        className="heatmap-svg"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label={`${title}，X轴为横向传感点，Y轴为纵向传感点`}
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
        <text x={width / 2} y={height + 5} textAnchor="middle" fill="#475569" fontSize="2.5">X（传感点）</text>
        <text
          x={-height / 2}
          y={-4.5}
          textAnchor="middle"
          fill="#475569"
          fontSize="2.5"
          transform="rotate(-90)"
        >Y（传感点）</text>
      </svg> : <div className="report-chart-empty">暂无逐格标定压强</div>}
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
  xLabel = '时间',
  xUnit = 's',
  yLabel = '压力总和',
  yUnit = 'N',
  sampleRate = 0,
  description = '',
}) {
  const source = series.map((value, index) => ({ value: Number.isFinite(value) ? value : null, index }))
  const sampled = downsample(source, 180)
  const sampleRateValue = Number(sampleRate)
  const hasSampleRate = Number.isFinite(sampleRateValue) && sampleRateValue > 0
  const chartData = sampled.map((item) => [
    hasSampleRate ? Number((item.index / sampleRateValue).toFixed(2)) : item.index,
    item.value,
  ])
  const formatAxisName = (name, unit) => unit ? `${name}（${unit}）` : name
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
  }), [chartData, color, sampled.length, xLabel, xUnit, yLabel, yUnit])

  return series.some(Number.isFinite)
    ? <ReportEChart title={title} option={option} description={description} />
    : <EmptyChart title={title} description={description} />
}

function CopChart({ series = [], title, description = COP_DESCRIPTION }) {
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
      name: 'X轴距离（mm）',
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
      name: 'Y轴距离（mm）',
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
        name: '中心点',
        type: 'scatter',
        data: [[0, 0]],
        symbolSize: 6,
        itemStyle: { color: '#fa8c16' },
      },
      {
        name: '起点',
        type: 'scatter',
        data: start ? [[start.copX, start.copY]] : [],
        symbolSize: 7,
        itemStyle: { color: '#16a34a' },
      },
      {
        name: '终点',
        type: 'scatter',
        data: end ? [[end.copX, end.copY]] : [],
        symbolSize: 7,
        itemStyle: { color: '#dc2626' },
      },
    ],
  }), [axisInterval, end, maxAbs, samples, start])

  return series.some(item => Number.isFinite(item.copX) && Number.isFinite(item.copY))
    ? <ReportEChart title={title} option={option} className="cop-echart" description={description} />
    : <EmptyChart title={title} description={description} message="暂无可计算重心的逐格压强" />
}

function EmptyChart({ title, description, message = '暂无可用数据' }) {
  return (
    <div className="report-chart">
      <div className="chart-title">{title}</div>
      {description ? <div className="chart-description">{description}</div> : null}
      <div className="report-chart-empty">{message}</div>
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
        message.error(res.data?.message || '报告数据读取失败')
        setPayload(null)
        return
      }
      setPayload(res.data.data)
    }).catch((err) => {
      message.error(err.message || '报告数据读取失败')
      setPayload(null)
    }).finally(() => setLoading(false))
  }, [date, source, fileName, selectionId])

  const analysis = useMemo(() => buildAnalysis(payload), [payload])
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
        if (!result?.canceled) message.success(`PDF 已导出：${result.filePath}`)
      } else {
        window.print()
      }
    } catch (err) {
      message.error(err.message || 'PDF 导出失败')
    } finally {
      setExporting(false)
    }
  }

  if (loading) {
    return <AsyncState status="loading" message="正在生成报告数据..." className="cop-report-loading" />
  }
  if (!analysis) {
    return (
      <div className="cop-report-page">
        <div className="report-toolbar">
          <Button icon={<ArrowLeftOutlined />} onClick={backToHome}>返回</Button>
        </div>
        <AsyncState status="empty" message="未找到可生成报告的历史数据" />
      </div>
    )
  }

  const { totalSummary, averageMatrix, metrics, selections, size, sampleRate } = analysis
  const allAnalyses = analysis.analyses || [analysis]
  const collectionTime = getCollectionTime(payload)
  const primaryLabel = getMatrixLabel(analysis.matrixKey)

  return (
    <div className="cop-report-page">
      <div className="report-toolbar">
        <Button icon={<ArrowLeftOutlined />} onClick={backToHome}>返回</Button>
        <Button type="primary" icon={<DownloadOutlined />} loading={exporting} onClick={exportPdf}>导出 PDF</Button>
      </div>

      <main className="cop-report-sheet">
        <h1>标定压强与 COP 分析报告</h1>
        <section className="report-meta">
          <div><span>历史文档名称：</span>{payload.name || payload.date}</div>
          <div><span>历史文档ID：</span>{payload.id}</div>
          <div><span>矩阵尺寸：</span>{size.width} x {size.height}</div>
          <div><span>报告包含：</span>{allAnalyses.map((item) => getMatrixLabel(item.matrixKey)).join(' / ')}</div>
          <div><span>采集时间：</span>{collectionTime}</div>
          <div><span>生成时间：</span>{generatedTime}</div>
          <div><span>报告版本：</span>v1.0</div>
        </section>

        <ReportSection index="1" title="数据概览">
          <div className="metric-grid">
            <MetricCard label="采样帧数" value={payload.frameCount || analysis.frames.length} unit="帧" />
            <MetricCard label="采样时长" value={formatNumber(analysis.durationSeconds, 2)} unit="秒" />
            <MetricCard label="采样率" value={formatNumber(analysis.sampleRate, 1)} unit="帧/秒" />
            <MetricCard label="矩阵尺寸" value={`${size.width} x ${size.height}`} unit="" />
            <MetricCard label="矩阵数据" value="标定压强" unit={PRESSURE_VISUALIZATION_UNIT} />
            <MetricCard label="坐标单位" value="mm" unit="" />
          </div>
        </ReportSection>

        <ReportSection index="2" title={`${primaryLabel}压强分布与COP轨迹`}>
          <div className="chart-grid four">
            <Heatmap matrix={averageMatrix} selections={selections} title={`${primaryLabel}平均压强热力图 (${PRESSURE_VISUALIZATION_UNIT})`} />
            <CopChart series={metrics} title={`${primaryLabel}COP轨迹图 (mm)`} />
            <Heatmap matrix={averageMatrix} selections={selections} title={`${primaryLabel}框选区域叠加图`} />
            <LineChart series={getForceTotalSeries(metrics)} title={`${primaryLabel}压力总和趋势图 (N)`} color="#1d4ed8" yLabel="压力总和" yUnit="N" sampleRate={sampleRate} description={FORCE_TREND_DESCRIPTION} />
          </div>
        </ReportSection>

        <ReportSection index="3" title={`${primaryLabel}统计指标`}>
          <SurfaceMetricsTable summary={totalSummary} />
        </ReportSection>

        <ReportSection index="4" title={`${primaryLabel}COP分析`}>
          <CopMetricsTable summary={totalSummary} />
          <div className="chart-grid two">
            <CopChart series={metrics} title={`${primaryLabel}COP轨迹详图`} />
            <LineChart series={metrics.map((item) => item.copX)} title={`${primaryLabel}COP偏移趋势图 Dx`} color="#1677ff" yLabel="左右偏移 Dx" yUnit="mm" sampleRate={sampleRate} description={COP_DX_TREND_DESCRIPTION} />
          </div>
        </ReportSection>

        <ReportSection index="5" title="框选区域总览">
          <SelectionOverview selections={selections} surfaceForce={totalSummary.forceSum} />
        </ReportSection>

        {selections.length ? (
          <ReportSection index="6" title="框选区域详细分析">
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

        <ReportSection index={selections.length ? '8' : '7'} title="附录（计算说明）">
          <div className="appendix-grid">
            <div>
              <b>计算公式</b>
              <p>压强加权重心 X = Σ(Pᵢ × xᵢ) / ΣPᵢ，Y = Σ(Pᵢ × yᵢ) / ΣPᵢ。</p>
              <p>轨迹长度为连续有效帧之间的重心移动距离之和。</p>
              <p>平均速度为轨迹长度除以采样时长。</p>
            </div>
            <div>
              <b>物理统计口径</b>
              <p>整面最大压强取各帧标定峰值的最大值。平均压强与有效点数取有效帧的平均值，有效点数四舍五入显示为整数。</p>
              <p>压力总和和受压面积取各帧对应标定结果的平均值。</p>
              <p>框选压强、点数和重心取区域内的标定网格。局部总力或面积缺少标定结果时显示为“—”。</p>
            </div>
            <div>
              <b>数据说明</b>
              <p>本报告基于历史数据统计帧结果自动生成。</p>
              <p>数据仅用于压力分布与受力趋势分析，不构成医学诊断。</p>
            </div>
          </div>
        </ReportSection>

        <footer>报告生成时间：{generatedTime}　|　本报告由压力分析系统自动生成</footer>
      </main>
    </div>
  )
}

function SurfaceAnalysisReport({ analysis, indexLabel }) {
  const { totalSummary, averageMatrix, metrics, selections, size, matrixKey, sampleRate } = analysis
  const label = getMatrixLabel(matrixKey)
  return (
    <ReportSection index={indexLabel} title={`${label}压强分布与COP分析`}>
      <div className="surface-summary">
        <div><span>传感面：</span>{label}</div>
        <div><span>传感器类型：</span>{getSensorTypeName(matrixKey)}</div>
        <div><span>矩阵尺寸：</span>{size.width} x {size.height}</div>
        <div><span>框选数量：</span>{selections.length}</div>
      </div>
      <div className="chart-grid four">
        <Heatmap matrix={averageMatrix} selections={selections} title={`${label}平均压强热力图 (${PRESSURE_VISUALIZATION_UNIT})`} />
        <CopChart series={metrics} title={`${label} COP轨迹图 (mm)`} />
        <Heatmap matrix={averageMatrix} selections={selections} title={`${label}框选叠加图`} />
        <LineChart series={getForceTotalSeries(metrics)} title={`${label}压力总和趋势 (N)`} color="#1d4ed8" yLabel="压力总和" yUnit="N" sampleRate={sampleRate} description={FORCE_TREND_DESCRIPTION} />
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
  return (
    <DataTable
      columns={[
        `最大压强 (${PRESSURE_VISUALIZATION_UNIT})`, `平均压强 (${PRESSURE_VISUALIZATION_UNIT})`,
        '压力总和 (N)', 'ADC总和 (ADC)', 'ADC最大值 (ADC)', '有效面积 (cm²)', '有效点数 (个)',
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
  return (
    <DataTable
      columns={['COP坐标 (mm)', '左右偏移 Dx (mm)', '前后偏移 Dy (mm)', '轨迹长度 (mm)', '平均速度 (mm/s)', '摆动范围 (mm)', '稳定性评分']}
      rows={[[
        formatCenter(summary),
        formatOffset(summary.copX, '右', '左'),
        formatOffset(summary.copY, '前', '后'),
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
  if (!selections.length) return <div className="empty-note">该传感面未包含框选区域。</div>
  return (
    <DataTable
      columns={[
        '序号', '区域名称', '形状类型', '有效面积 (cm²)', '压力总和 (N)', '总力占比 (%)',
        `最大压强 (${PRESSURE_VISUALIZATION_UNIT})`, `平均压强 (${PRESSURE_VISUALIZATION_UNIT})`,
        '有效点数 (个)', 'COP坐标 (mm)',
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
  return selections.map((selection, index) => {
    const { summary } = selection
    return (
      <div className="selection-detail" key={selection.id}>
        <h3><span style={{ background: selection.color }}>{index + 1}</span>{selection.name}</h3>
        <div className="selection-detail-grid">
          <Heatmap matrix={averageMatrix} selections={[selection]} activeSelection={selection} title="区域压强叠加图" />
          <LineChart
            series={selection.series.map(frame => frame.pAvg)}
            title={`区域平均压强趋势 (${PRESSURE_VISUALIZATION_UNIT})`}
            color={selection.color}
            yLabel="平均压强"
            yUnit={PRESSURE_VISUALIZATION_UNIT}
            sampleRate={sampleRate}
          />
          <CopChart series={selection.series} title={`${label}区域局部COP轨迹 (mm)`} />
          <DataTable
            columns={['指标', '数值']}
            rows={[
              [`最大压强 (${PRESSURE_VISUALIZATION_UNIT})`, formatNumber(summary.pMax, 3)],
              [`平均压强 (${PRESSURE_VISUALIZATION_UNIT})`, formatNumber(summary.pAvg, 3)],
              ['压力总和 (N)', formatNumber(summary.forceSum)],
              ['有效面积 (cm²)', formatNumber(summary.effectiveArea)],
              ['有效点数 (个)', formatNumber(summary.effectivePoints, 0)],
              ['局部COP (mm)', formatCenter(summary)],
              ['ADC总和 (ADC)', formatNumber(summary.adcSum, 0)],
              ['ADC最大值 (ADC)', formatNumber(summary.adcMax, 0)],
            ]}
          />
          <div className="region-info">
            <b>区域信息</b>
            <p>形状类型：{selection.shapeType}</p>
            <p>坐标范围：X {selection.rect.xStart}-{selection.rect.xEnd - 1}，Y {selection.rect.yStart}-{selection.rect.yEnd - 1}</p>
            <p>矩阵面积：{selection.rect.width} x {selection.rect.height}</p>
            <p>所属表面：{getMatrixLabel(selection.sensorPart)}</p>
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
