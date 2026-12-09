import React, { useEffect, useState } from 'react'
import { Button, Input, message, Spin, Tag } from 'antd'
import { ArrowLeftOutlined, FolderOpenOutlined, SaveOutlined } from '@ant-design/icons'
import axios from 'axios'
import { useTranslation } from 'react-i18next'
import { localAddress } from '../../../util/constant'
import ClearUserCacheButton from '../ClearUserCacheButton'
import './MacConfig.scss'

const MAC_CONFIG_COPY = {
  zh: {
    title: '设备密钥配置',
    back: '返回主页',
    save: '保存',
    format: '格式',
    formatValue: 'MAC地址:类型,MAC地址:类型',
    example: '示例',
    availableTypes: '可用类型',
    loading: '加载配置中...',
    placeholder: '请输入设备配置，格式：MAC地址:类型,MAC地址:类型',
    detected: (count) => `已识别 ${count} 个设备：`,
    syncSuccess: '已成功写入本地缓存文件 (serial_cache.json)',
    syncError: '写入失败，请确认后端服务已启动',
    invalidConfig: '请输入有效的 MAC 地址配置',
    invalidConfigDetail: '配置存在错误，请修正后再保存',
    saveSuccess: (count) => `配置已保存，${count} 个设备已写入本地缓存`,
    saveFailed: '保存失败',
    unknownError: '未知错误',
    itemFormatError: (n) => `第 ${n} 项格式错误，应为 MAC地址:类型`,
    itemMacError: (n, mac) => `第 ${n} 项 MAC/Unique ID 格式错误：${mac}`,
    itemTypeError: (n, type) => `第 ${n} 项设备类型不支持：${type}`,
    duplicateMac: (mac) => `MAC/Unique ID 重复配置：${mac}`,
    deviceConfigInvalid: '设备配置有误',
    verifyFailed: (expected, actual) => `写入验证失败：期望 ${expected} 个，实际 ${actual} 个`,
    calibrationTitle: '标定文件',
    calibrationFile: '当前文件',
    calibrationVersion: '算法版本',
    calibrationPath: '文件路径',
    calibrationLoading: '读取标定信息...',
    selectCalibrationFile: '选择标定文件',
    calibrationImporting: '正在导入...',
    calibrationImportSuccess: '标定文件已导入，新的采集将使用该标定',
    calibrationImportFailed: '标定文件导入失败',
    calibrationDesktopOnly: '请在桌面应用中选择标定文件',
    calibrationMissing: '未读取到标定文件信息',
  },
  en: {
    title: 'Device Key Configuration',
    back: 'Back to Main',
    save: 'Save',
    format: 'Format',
    formatValue: 'MAC address:type,MAC address:type',
    example: 'Example',
    availableTypes: 'Available types',
    loading: 'Loading configuration...',
    placeholder: 'Enter device configuration. Format: MAC address:type,MAC address:type',
    detected: (count) => `${count} device${count === 1 ? '' : 's'} detected:`,
    syncSuccess: 'Saved to local cache file (serial_cache.json)',
    syncError: 'Write failed. Please confirm the backend service is running.',
    invalidConfig: 'Please enter a valid MAC address configuration',
    invalidConfigDetail: 'The configuration contains errors. Fix them before saving.',
    saveSuccess: (count) => `Configuration saved. ${count} device${count === 1 ? '' : 's'} written to local cache.`,
    saveFailed: 'Save failed',
    unknownError: 'Unknown error',
    itemFormatError: (n) => `Item ${n} has an invalid format. Expected MAC address:type`,
    itemMacError: (n, mac) => `Item ${n} has an invalid MAC/Unique ID: ${mac}`,
    itemTypeError: (n, type) => `Item ${n} has an unsupported device type: ${type}`,
    duplicateMac: (mac) => `Duplicate MAC/Unique ID: ${mac}`,
    deviceConfigInvalid: 'Invalid device configuration',
    verifyFailed: (expected, actual) => `Write verification failed: expected ${expected}, found ${actual}`,
    calibrationTitle: 'Calibration File',
    calibrationFile: 'Current File',
    calibrationVersion: 'Algorithm Version',
    calibrationPath: 'File Path',
    calibrationLoading: 'Loading calibration info...',
    selectCalibrationFile: 'Select Calibration File',
    calibrationImporting: 'Importing...',
    calibrationImportSuccess: 'Calibration file imported. New acquisitions will use it.',
    calibrationImportFailed: 'Failed to import calibration file',
    calibrationDesktopOnly: 'Select a calibration file in the desktop app',
    calibrationMissing: 'No calibration file information',
  },
}

const getLanguageKey = (language) => String(language || '').toLowerCase().startsWith('en') ? 'en' : 'zh'
const SUPPORTED_DEVICE_TYPES = ['car-back', 'car-sit', 'bed', 'endi-back', 'endi-sit', 'carY-back', 'carY-sit', 'hand']
const CONTINUOUS_MAC_RE = /^[0-9A-F]{12,32}$/
const COLON_MAC_RE = /^([0-9A-F]{2}:){5,15}[0-9A-F]{2}$/

function normalizeMac(mac) {
  return String(mac || '').trim().toUpperCase()
}

function isValidMac(mac) {
  const normalized = normalizeMac(mac)
  return CONTINUOUS_MAC_RE.test(normalized) || COLON_MAC_RE.test(normalized)
}

function inferDeviceClass(type) {
  if (type === 'hand') return 'hand'
  if (type === 'bed') return 'bed'
  if (type.startsWith('carY-')) return 'carY'
  if (type.startsWith('endi-') || type.startsWith('car-')) return 'foot'
  return type
}

function validateConfigString(str, copy = MAC_CONFIG_COPY.zh) {
  if (!str || !str.trim()) return { devices: [], errors: [] }

  const items = str.split(',').map(s => s.trim()).filter(Boolean)
  const devices = []
  const errors = []
  const seen = new Set()

  items.forEach((item, index) => {
    const lastColon = item.lastIndexOf(':')
    if (lastColon <= 0 || lastColon === item.length - 1) {
      errors.push(copy.itemFormatError(index + 1))
      return
    }

    const mac = normalizeMac(item.substring(0, lastColon))
    const type = item.substring(lastColon + 1).trim()

    if (!isValidMac(mac)) {
      errors.push(copy.itemMacError(index + 1, mac))
      return
    }
    if (!SUPPORTED_DEVICE_TYPES.includes(type)) {
      errors.push(copy.itemTypeError(index + 1, type))
      return
    }
    if (seen.has(mac)) {
      errors.push(copy.duplicateMac(mac))
      return
    }

    seen.add(mac)
    devices.push({ mac, type, deviceClass: inferDeviceClass(type) })
  })

  return { devices, errors }
}

function configToString(config) {
  if (!config || !Array.isArray(config) || config.length === 0) return ''
  return config.map(d => `${d.mac}:${d.type}`).join(',')
}

export async function getMacConfig() {
  try {
    const res = await axios.get(`${localAddress}/cache/devices`, { timeout: 3000 })
    const devices = res.data?.data || {}
    const entries = Object.entries(devices)
    if (entries.length > 0) {
      return entries.map(([mac, info]) => ({
        mac,
        type: info.type || '',
      }))
    }
  } catch (e) {
    console.warn('[MacConfig] 读取后端缓存失败:', e.message)
  }
  return null
}

export async function hasMacConfig() {
  const config = await getMacConfig()
  return config !== null && config.length > 0
}

async function saveToBackend(devices, copy = MAC_CONFIG_COPY.zh, retries = 2) {
  let lastErr = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const saveRes = await axios.post(`${localAddress}/cache/devices/bulk`, { devices }, { timeout: 3000 })
      if (saveRes.data?.code !== 0) {
        const serverMessage = saveRes.data?.data?.errors?.[0]?.message || saveRes.data?.message || copy.deviceConfigInvalid
        lastErr = new Error(serverMessage)
        break
      }

      const verifyRes = await axios.get(`${localAddress}/cache/devices`, { timeout: 3000 })
      const cachedDevices = verifyRes.data?.data || {}
      const cachedCount = Object.keys(cachedDevices).length
      if (cachedCount >= devices.length) {
        return { success: true, count: cachedCount }
      }
      lastErr = new Error(copy.verifyFailed(devices.length, cachedCount))
    } catch (err) {
      lastErr = err
      if (attempt < retries) {
        await new Promise(resolve => setTimeout(resolve, 500))
      }
    }
  }
  return { success: false, error: lastErr }
}

export default function MacConfig({ onBack, showBackButton = Boolean(onBack) }) {
  const { i18n } = useTranslation()
  const copy = MAC_CONFIG_COPY[getLanguageKey(i18n.language || localStorage.getItem('language'))]
  const [inputValue, setInputValue] = useState('')
  const [parsed, setParsed] = useState([])
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)
  const [syncStatus, setSyncStatus] = useState(null)
  const [validationErrors, setValidationErrors] = useState([])
  const [calibration, setCalibration] = useState(null)
  const [calibrationLoading, setCalibrationLoading] = useState(true)
  const [calibrationImporting, setCalibrationImporting] = useState(false)

  useEffect(() => {
    let cancelled = false
    axios.get(`${localAddress}/getPressureConfig`).then((res) => {
      if (!cancelled && res.data?.code === 0) setCalibration(res.data.data?.config || null)
    }).catch((err) => {
      console.warn('[MacConfig] 读取标定信息失败:', err.message)
    }).finally(() => {
      if (!cancelled) setCalibrationLoading(false)
    })
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    let cancelled = false
    async function loadConfig() {
      setLoading(true)
      try {
        const config = await getMacConfig()
        if (!cancelled && config && config.length > 0) {
          const str = configToString(config)
          const validation = validateConfigString(str, copy)
          setInputValue(str)
          setParsed(validation.devices)
          setValidationErrors(validation.errors)
        }
      } catch (e) {
        console.warn('[MacConfig] 加载配置失败:', e.message)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    loadConfig()
    return () => { cancelled = true }
  }, [])

  const handleInputChange = (e) => {
    const val = e.target.value
    const validation = validateConfigString(val, copy)
    setInputValue(val)
    setParsed(validation.devices)
    setValidationErrors(validation.errors)
    setSyncStatus(null)
  }

  const handleImportCalibration = async () => {
    const selectCalibrationFile = window.electronAPI?.selectCalibrationFile
    if (!selectCalibrationFile) {
      message.info(copy.calibrationDesktopOnly)
      return
    }
    let sourcePath = ''
    try {
      sourcePath = await selectCalibrationFile()
    } catch (err) {
      message.error(err?.message || copy.calibrationImportFailed)
      return
    }
    if (!sourcePath) return

    setCalibrationImporting(true)
    try {
      const res = await axios.post(`${localAddress}/importPressureFormula`, { sourcePath })
      if (res.data?.code !== 0) {
        message.error(res.data?.message || copy.calibrationImportFailed)
        return
      }
      setCalibration(res.data.data?.config || null)
      message.success(copy.calibrationImportSuccess)
    } catch (err) {
      message.error(err?.response?.data?.message || err?.message || copy.calibrationImportFailed)
    } finally {
      setCalibrationImporting(false)
    }
  }

  const handleSave = async () => {
    const validation = validateConfigString(inputValue, copy)
    setParsed(validation.devices)
    setValidationErrors(validation.errors)

    if (validation.errors.length > 0) {
      message.warning(validation.errors[0] || copy.invalidConfigDetail)
      return
    }
    if (validation.devices.length === 0) {
      message.warning(copy.invalidConfig)
      return
    }

    setSaving(true)
    setSyncStatus(null)
    try {
      const result = await saveToBackend(validation.devices, copy)
      if (result.success) {
        message.success(copy.saveSuccess(result.count))
        setSyncStatus('success')
      } else {
        message.error(`${copy.saveFailed}: ${result.error?.message || copy.unknownError}`)
        setSyncStatus('error')
        return
      }
      if (onBack) setTimeout(() => onBack(), 600)
    } catch (err) {
      message.error(`${copy.saveFailed}: ${err.message}`)
      setSyncStatus('error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mac-config-dark">
      <div className="mac-config-inner">
        <div className="mac-header">
          <div className="mac-header-left">
            {showBackButton && onBack && (
              <Button
                type="text"
                icon={<ArrowLeftOutlined style={{ color: '#aaa' }} />}
                onClick={onBack}
                className="back-btn"
              >
                {copy.back}
              </Button>
            )}
            <h2>{copy.title}</h2>
          </div>
          <Button
            type="primary"
            icon={<SaveOutlined />}
            onClick={handleSave}
            loading={saving}
            className="save-btn"
          >
            {copy.save}
          </Button>
        </div>

        <div className="mac-hint">
          {copy.format}: <code>{copy.formatValue}</code>
          <br />
          {copy.example}: <code>AA:BB:CC:DD:EE:FF:endi-back,11:22:33:44:55:66:endi-sit</code>
          <br />
          <span className="mac-types">
            {copy.availableTypes}: endi-back, endi-sit, carY-back, carY-sit, hand, bed, car-back, car-sit
          </span>
        </div>

        {loading ? (
          <div style={{ textAlign: 'center', padding: '2rem' }}>
            <Spin tip={copy.loading} />
          </div>
        ) : (
          <Input.TextArea
            className="mac-input"
            value={inputValue}
            onChange={handleInputChange}
            placeholder={copy.placeholder}
            autoSize={{ minRows: 3, maxRows: 8 }}
            spellCheck={false}
          />
        )}

        {parsed.length > 0 && (
          <div className="mac-preview">
            <span className="preview-label">{copy.detected(parsed.length)}</span>
            <div className="preview-tags">
              {parsed.map((d, i) => (
                <Tag key={i} className="preview-tag">
                  <span className="tag-type">{d.type}</span>
                  <span className="tag-mac">{d.mac}</span>
                </Tag>
              ))}
            </div>
          </div>
        )}

        {validationErrors.length > 0 && (
          <div className="mac-validation-errors">
            {validationErrors.map((error, index) => (
              <div key={index}>{error}</div>
            ))}
          </div>
        )}

        <div className="mac-calibration">
          <div className="mac-calibration-head">
            <div className="mac-calibration-title">{copy.calibrationTitle}</div>
            <Button
              icon={<FolderOpenOutlined />}
              loading={calibrationImporting}
              disabled={calibrationLoading}
              onClick={handleImportCalibration}
            >
              {copy.selectCalibrationFile}
            </Button>
          </div>
          {calibrationLoading ? (
            <div className="mac-calibration-meta">{copy.calibrationLoading}</div>
          ) : calibration ? (
            <div className="mac-calibration-meta">
              <div><span>{copy.calibrationFile}: </span><code>{calibration.pressureFormulaFile || '-'}</code></div>
              <div><span>{copy.calibrationVersion}: </span><code>{calibration.algorithmVersion || '-'}</code></div>
              <div className="mac-calibration-path" title={calibration.algorithmPath || ''}>
                <span>{copy.calibrationPath}: </span><code>{calibration.algorithmPath || '-'}</code>
              </div>
            </div>
          ) : (
            <div className="mac-calibration-meta">{copy.calibrationMissing}</div>
          )}
        </div>

        {syncStatus === 'success' && (
          <div className="mac-sync-status success">{copy.syncSuccess}</div>
        )}
        {syncStatus === 'error' && (
          <div className="mac-sync-status error">{copy.syncError}</div>
        )}
        <div><ClearUserCacheButton /></div>
      </div>
    </div>
  )
}
