import React, { useRef, useState } from 'react'
import { Button, message } from 'antd'
import { ClearOutlined } from '@ant-design/icons'
import axios from 'axios'
import { useTranslation } from 'react-i18next'
import { resetPressureColorRange } from '../../assets/util/line'
import { useEquipStore } from '../../store/equipStore'
import { localAddress } from '../../util/constant'
import { FORCE_METRIC_MODE } from '../../util/pressureMetrics'
import { clearUserOperationCache } from '../../util/userOperationCache'

const labels = {
  zh: {
    title: '清除用户操作缓存',
    details: '恢复显示、方向、视角、语言和导出目录。保留历史、模板、导入文件和设备配置。',
    busy: '请先停止采集，再清除用户操作缓存。',
    done: '已清除用户操作缓存',
    failed: '清除失败，请检查本地服务后重试。',
  },
  en: {
    title: 'Clear user preferences',
    details: 'Reset display, orientation, camera, language and export folder preferences. Keep recordings, templates, imports and device settings.',
    busy: 'Stop recording before clearing user preferences.',
    done: 'User preferences cleared',
    failed: 'Could not clear preferences. Check the local service and try again.',
  },
}

export default function ClearUserCacheButton() {
  const { i18n } = useTranslation()
  const copy = labels[String(i18n.language).toLowerCase().startsWith('en') ? 'en' : 'zh']
  const [clearing, setClearing] = useState(false)
  const inFlight = useRef(false)
  const collecting = useEquipStore(state => state.collecting)

  async function clearPreferences() {
    if (inFlight.current || collecting) return
    inFlight.current = true
    setClearing(true)
    try {
      const { data } = await axios.post(`${localAddress}/preferences/reset`)
      if (data?.code !== 0) {
        message.error(data?.data?.locked ? copy.busy : copy.failed)
        return
      }
      clearUserOperationCache(window.localStorage)
      resetPressureColorRange()
      useEquipStore.setState({
        settingValue: { ...useEquipStore.getState().settingValueOptimal },
        pressureMetricMode: FORCE_METRIC_MODE,
        renderMetricMode: 'pressure',
        threeAdcColor: 255,
        num2DZoom: 100,
      })
      await i18n.changeLanguage('zh')
      message.success(copy.done)
    } catch {
      message.error(copy.failed)
    } finally {
      inFlight.current = false
      setClearing(false)
    }
  }

  return (
    <div style={{ display: 'grid', justifyItems: 'start', gap: 6 }}>
      <Button icon={<ClearOutlined aria-hidden="true" />} loading={clearing} disabled={collecting} onClick={clearPreferences}>
        {copy.title}
      </Button>
      <small role="status" style={{ color: '#8190a1' }}>{collecting ? copy.busy : copy.details}</small>
    </div>
  )
}
