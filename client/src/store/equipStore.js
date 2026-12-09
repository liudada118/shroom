import { create } from 'zustand'
import { maxObj } from '../assets/util/constant'
import { loadVisualSettingValue, normalizeVisualSettingMax, VISUAL_PRESSURE_DEFAULTS } from '../util/visualSettingStorage'
import { FORCE_METRIC_MODE, normalizePressureMetricMode } from '../util/pressureMetrics'

// ─── 持久化设置值 ────────────────────────────────────────
function loadSettingValue() {
  return loadVisualSettingValue('default', VISUAL_PRESSURE_DEFAULTS, maxObj.bed)
}

const initialSettings = loadSettingValue()
const initialMaxData = normalizeVisualSettingMax(maxObj['bed'])
const PRESSURE_METRIC_MODE_STORAGE_KEY = 'pressureMetricMode'

function normalizeAdcColor(value) {
  const number = Number(value)
  return value == null || !Number.isFinite(number) ? 255 : Math.max(1, Math.min(255, Math.round(number)))
}

function loadPressureMetricMode() {
  if (typeof localStorage === 'undefined') return FORCE_METRIC_MODE
  return normalizePressureMetricMode(localStorage.getItem(PRESSURE_METRIC_MODE_STORAGE_KEY))
}

// ─── Store 定义 ──────────────────────────────────────────
export const useEquipStore = create((set) => ({
  // 实时数据
  status: {},
  equipStamp: 0,
  displayStatus: {},
  metricStatus: { pressure: {}, force: {} },
  cop: {},

  // 系统配置
  systemType: 'endi',
  systemTypeArr: [],
  displayType: 'all',
  display: 'point3D',
  // 进入数据对比前的视图（display/displayType），退出对比时用来还原
  contrastReturnView: null,

  // 设备状态
  equipStatus: {},
  connectState: 'idle',  // 'idle' | 'connecting' | 'connected' | 'rescanning' | 'failed' | 'deviceError'
  connectionError: null,
  macInfo: {},              // 设备 MAC 信息 { portPath: { uniqueId, version } }
  dataQuality: {},          // 数据质量状态 { type/port: dataQuality }

  // 可视化设置
  settingValue: initialSettings,
  settingValueMax: initialMaxData,
  settingValueOptimal: VISUAL_PRESSURE_DEFAULTS,
  num2DZoom: 100,
  pressureMetricMode: loadPressureMetricMode(),
  renderMetricMode: 'pressure',
  threeAdcColor: normalizeAdcColor(typeof localStorage !== 'undefined' ? localStorage.getItem('threeAdcColor') : null),
  threeDisplayStatus: { adc: {}, pressure: {}, force: {} },

  // 框选工具
  selectArr: [],

  // 历史数据
  history: {},
  historyChart: {
    pressArr: {},
    areaArr: {},
    pressureArr: {},
    forceArr: {},
    pressureAreaArr: {},
    forceAreaArr: {},
  },
  dataStatus: 'realtime',  // 'realtime' | 'history' | 'replay' | 'contrast'
  playbackHasSelection: false,
  playbackRecordDate: '',
  collecting: false,

  // 对比数据
  contrast: {},

  // ─── Actions ─────────────────────────────────────────
  setStatus: (s) => set({ status: s }),
  setEquipStamp: (s) => set({ equipStamp: s }),
  setDisplayStatus: (s) => set({ displayStatus: s }),
  setMetricStatus: (s) => set({ metricStatus: s }),
  setEquipCop: (s) => set({ cop: s }),

  setSystemType: (s) => set({ systemType: s }),
  setSystemTypeArr: (s) => set({ systemTypeArr: s }),
  setDisplayType: (s) => set({ displayType: s }),
  setDisplay: (s) => set({ display: s }),
  setContrastReturnView: (s) => set({ contrastReturnView: s }),

  setEquipStatus: (s) => set({ equipStatus: s }),
  setConnectState: (s) => set({ connectState: s }),
  setConnectionError: (s) => set({ connectionError: s }),
  setMacInfo: (s) => set({ macInfo: s }),
  setDataQuality: (s) => set({ dataQuality: s }),

  setSettingValue: (s) => set({ settingValue: s }),
  setSettingValueMax: (s) => set({ settingValueMax: s }),
  setSettingValueOptimal: (s) => set({ settingValueOptimal: s }),
  setNum2DZoom: (s) => set({ num2DZoom: s }),
  setThreeAdcColor: (value) => {
    const threeAdcColor = normalizeAdcColor(value)
    if (typeof localStorage !== 'undefined') localStorage.setItem('threeAdcColor', String(threeAdcColor))
    set({ threeAdcColor })
  },
  setThreeDisplayStatus: (value) => set({ threeDisplayStatus: value }),
  setPressureMetricMode: (mode) => {
    const nextMode = normalizePressureMetricMode(mode)
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PRESSURE_METRIC_MODE_STORAGE_KEY, nextMode)
    }
    set({ pressureMetricMode: nextMode })
  },

  setSelectArr: (s) => set({ selectArr: s }),

  setHistoryStatus: (history) => set({ history }),
  setHistoryChart: (s) => set({ historyChart: s }),
  setDataStatus: (s) => set({ dataStatus: s }),
  setPlaybackHasSelection: (s) => set({ playbackHasSelection: Boolean(s) }),
  setPlaybackRecordDate: (s) => set({ playbackRecordDate: s || '' }),
  setCollecting: (s) => set({ collecting: Boolean(s) }),

  setContrast: (s) => set({ contrast: s }),
}))

// ─── Getters (用于非 React 上下文) ───────────────────────
export const getStatus = () => useEquipStore.getState().status
export const getsetDisplayStatus = () => useEquipStore.getState().displayStatus
export const getSysType = () => useEquipStore.getState().systemType
export const getSettingValue = () => ({
  ...useEquipStore.getState().settingValue,
  filter: 0,
  gauss: 0,
  coherent: 1,
  autoColor: Number(useEquipStore.getState().settingValue.autoColor) > 0 ? 1 : 0,
  color: useEquipStore.getState().settingValue.color,
})
export const getFrameProcessingSettingValue = () => ({
  ...useEquipStore.getState().settingValue,
  coherent: 1,
})
export const getDisplayType = () => useEquipStore.getState().displayType
export const getSettingValueOptimal = () => useEquipStore.getState().settingValueOptimal
export const getSelectArr = () => useEquipStore.getState().selectArr
