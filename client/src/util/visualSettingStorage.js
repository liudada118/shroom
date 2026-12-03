const VISUAL_SETTING_MAP_KEY = 'visualSettingValueBySystemV1'
const LEGACY_SETTING_KEY = 'setValueData'
const VISUAL_DEFAULT_VERSION_KEY = 'visualDefaultVersion'
const PREVIOUS_PRESSURE_SETTINGS_VERSION = '2026-11-18-calibration-pressure-n-cm2-v3'
const VISUAL_DEFAULT_VERSION = '2026-11-19-calibration-pressure-n-cm2-v4'
const DEFAULT_SYSTEM_KEY = 'default'
export const VISUAL_COLOR_SETTING_MIN = 0.001
export const VISUAL_COLOR_SETTING_MAX = 60
export const VISUAL_COLOR_SETTING_STEP = 0.001
export const VISUAL_COLOR_SETTING_DEFAULT = 1
export const VISUAL_PRESSURE_DEFAULTS = Object.freeze({
  gauss: 2, color: VISUAL_COLOR_SETTING_DEFAULT, filter: 0, height: 80, autoColor: 1,
})
const SETTING_KEYS = ['gauss', 'filter', 'height', 'autoColor']
export const DEFAULT_HEIGHT_SETTING_MAX = 10000
export const DEFAULT_FILTER_SETTING_MAX = 60

export function normalizeVisualSettingMax(maxValue = {}) {
  const heightMax = Number(maxValue?.height)
  return {
    ...maxValue,
    color: VISUAL_COLOR_SETTING_MAX,
    filter: DEFAULT_FILTER_SETTING_MAX,
    height: Number.isFinite(heightMax)
      ? Math.max(heightMax, DEFAULT_HEIGHT_SETTING_MAX)
      : DEFAULT_HEIGHT_SETTING_MAX,
  }
}

export function normalizeVisualColorSetting(value, fallback = VISUAL_COLOR_SETTING_DEFAULT) {
  const numeric = Number(value)
  const fallbackValue = Number(fallback)
  const resolved = Number.isFinite(numeric)
    ? numeric
    : (Number.isFinite(fallbackValue) ? fallbackValue : VISUAL_COLOR_SETTING_DEFAULT)
  const clamped = Math.max(VISUAL_COLOR_SETTING_MIN, Math.min(VISUAL_COLOR_SETTING_MAX, resolved))
  return Number((Math.round(clamped / VISUAL_COLOR_SETTING_STEP) * VISUAL_COLOR_SETTING_STEP).toFixed(3))
}

function safeParse(value, fallback) {
  try {
    return value ? JSON.parse(value) : fallback
  } catch {
    return fallback
  }
}

function normalizeSettingValue(value = {}, fallback = {}, maxValue = {}) {
  const normalizedMax = normalizeVisualSettingMax(maxValue)
  const result = {
    ...fallback,
  }
  delete result.coherent
  const legacyColor = Number(value.color ?? value.color3D ?? value.color2D ?? fallback.color)
  if (Number.isFinite(legacyColor)) result.color = normalizeVisualColorSetting(legacyColor)

  SETTING_KEYS.forEach((key) => {
    const raw = Number(value[key])
    if (!Number.isFinite(raw)) return

    const max = Number(normalizedMax?.[key])
    result[key] = Number.isFinite(max) ? Math.min(raw, max) : raw
    if (key === 'filter') result[key] = Math.max(0, result[key])
  })

  return result
}

function isLegacyResetPreset(value) {
  return Number(value?.color) === 5 && Number(value?.filter) === 30
    && Number(value?.gauss) === 2 && Number(value?.height) === 80 && Number(value?.autoColor) === 1
}

export function normalizeVisualSettingDefaults(value = {}, maxValue = {}) {
  return normalizeSettingValue(
    isLegacyResetPreset(value) ? VISUAL_PRESSURE_DEFAULTS : (value ?? {}),
    VISUAL_PRESSURE_DEFAULTS,
    maxValue,
  )
}

function migrateVisualDefaultValue(value, resetUnits) {
  if (!value || typeof value !== 'object') return value
  const nextValue = { ...value }
  // Earlier ADC/kPa settings need new units. A previously restored preset
  // can also contain the old ADC filter even after the units had migrated.
  if (resetUnits || isLegacyResetPreset(nextValue)) {
    nextValue.color = VISUAL_PRESSURE_DEFAULTS.color
    nextValue.filter = VISUAL_PRESSURE_DEFAULTS.filter
  }
  delete nextValue.coherent
  delete nextValue.color3D
  delete nextValue.color2D
  return nextValue
}

function migrateVisualDefaultMap() {
  const map = safeParse(localStorage.getItem(VISUAL_SETTING_MAP_KEY), {})
  const previousVersion = localStorage.getItem(VISUAL_DEFAULT_VERSION_KEY)
  if (previousVersion === VISUAL_DEFAULT_VERSION) {
    return map
  }

  const resetUnits = previousVersion !== PREVIOUS_PRESSURE_SETTINGS_VERSION
  let changed = false
  const nextMap = { ...map }
  Object.keys(nextMap).forEach((key) => {
    if (!nextMap[key] || typeof nextMap[key] !== 'object') return
    const migratedValue = migrateVisualDefaultValue(nextMap[key], resetUnits)
    if (migratedValue === nextMap[key]) return
    nextMap[key] = migratedValue
    changed = true
  })

  const legacyValue = safeParse(localStorage.getItem(LEGACY_SETTING_KEY), null)
  if (legacyValue && typeof legacyValue === 'object') {
    const migratedLegacyValue = migrateVisualDefaultValue(legacyValue, resetUnits)
    if (migratedLegacyValue !== legacyValue) {
      localStorage.setItem(LEGACY_SETTING_KEY, JSON.stringify(migratedLegacyValue))
    }
  }

  if (changed) {
    localStorage.setItem(VISUAL_SETTING_MAP_KEY, JSON.stringify(nextMap))
  }
  localStorage.setItem(VISUAL_DEFAULT_VERSION_KEY, VISUAL_DEFAULT_VERSION)
  return nextMap
}

export function loadVisualSettingValue(system, fallback = {}, maxValue = {}) {
  if (typeof localStorage === 'undefined') {
    return normalizeSettingValue(fallback, fallback, maxValue)
  }

  const map = migrateVisualDefaultMap()
  if (system && map?.[system]) {
    return normalizeSettingValue(map[system], fallback, maxValue)
  }

  const legacyValue = safeParse(localStorage.getItem(LEGACY_SETTING_KEY), null)
  if (legacyValue && typeof legacyValue === 'object') {
    const normalized = normalizeSettingValue(legacyValue, fallback, maxValue)
    if (system) saveVisualSettingValue(system, normalized)
    return normalized
  }

  return normalizeSettingValue(fallback, fallback, maxValue)
}

export function saveVisualSettingValue(system, value) {
  if (typeof localStorage === 'undefined') return

  const normalizedSystem = system || DEFAULT_SYSTEM_KEY
  const map = migrateVisualDefaultMap()
  const nextValue = { ...(value || {}) }
  if (Object.prototype.hasOwnProperty.call(nextValue, 'color')) {
    nextValue.color = normalizeVisualColorSetting(nextValue.color)
  }
  delete nextValue.color3D
  delete nextValue.color2D
  delete nextValue.coherent
  map[normalizedSystem] = nextValue
  map[DEFAULT_SYSTEM_KEY] = nextValue
  localStorage.setItem(VISUAL_SETTING_MAP_KEY, JSON.stringify(map))
  localStorage.setItem(LEGACY_SETTING_KEY, JSON.stringify(nextValue))
  localStorage.setItem(VISUAL_DEFAULT_VERSION_KEY, VISUAL_DEFAULT_VERSION)
}
