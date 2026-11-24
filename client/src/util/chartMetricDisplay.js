import { getPressureMetricDisplay } from './pressureMetrics.js'

export const CHART_PRESSURE_UNIT = 'N/cm²'

// The calibration and stored samples remain kPa. Convert only the chart's
// presentation value so changing units cannot alter force, area or downloads.
export function chartPressureFromKPa(value) {
  if (!['number', 'string'].includes(typeof value) || (typeof value === 'string' && !value.trim())) return null
  const numeric = Number(value)
  return Number.isFinite(numeric) ? numeric * 0.1 : null
}

// ADC is a visualization mode, never a physical calibration/export unit.
export function getChartMetricDisplay(mode, t, language) {
  if (mode !== 'adc') {
    const display = getPressureMetricDisplay(mode, t, language)
    if (mode !== 'pressure') return display
    const english = String(language || '').toLowerCase().startsWith('en')
    return { ...display,
      curveLabel: english ? 'Average Pressure Curve' : '平均压强曲线',
      axisLabel: english ? 'Average pressure (kPa)' : '平均压强(kPa)',
    }
  }
  const english = String(language || '').toLowerCase().startsWith('en')
  const label = (key, zh, en) => {
    const translated = t?.(key)
    return translated && translated !== key ? translated : english ? en : zh
  }
  return {
    mode: 'adc', nextMode: 'pressure', unit: 'ADC', name: 'ADC',
    valuePrefix: 'adc', trendField: 'adcArr', unitLabel: 'ADC',
    curveLabel: label('adcCurve', 'ADC总和曲线', 'Total ADC Curve'),
    axisLabel: label('adcTotal', 'ADC总和', 'Total ADC') + '(ADC)',
    labels: {
      average: label('adcAverage', '平均ADC', 'Average ADC'),
      max: label('adcMax', '最大ADC', 'Maximum ADC'),
      total: label('adcTotal', 'ADC总和', 'Total ADC'),
    },
  }
}
