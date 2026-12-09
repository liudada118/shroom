import i18next from 'i18next'
import { jetWhite3NoWhite } from '../../assets/util/line'
import { formatGridCell } from '../../util/pressureDigitAtlas'

export function createDigitalGridLegend(container) {
  const element = document.createElement('div')
  element.className = 'digitalGridLegend'
  const label = document.createElement('span')
  const minimum = document.createElement('span')
  const gradient = document.createElement('span')
  gradient.className = 'digitalGridGradient'
  const maximum = document.createElement('span')
  minimum.textContent = '0'
  element.append(label, minimum, gradient, maximum)
  container.appendChild(element)

  let previousKey
  return {
    update(mode, max, autoColor, available) {
      const english = String(i18next.language || '').startsWith('en')
      const key = [mode, max, autoColor, available, english].join('|')
      if (key === previousKey) return
      previousKey = key

      const adc = mode === 'adc'
      const name = adc ? (english ? 'Raw ADC' : '原始 ADC') : (english ? 'Pressure (N/cm²)' : '压强（N/cm²）')
      label.textContent = available ? name : (english ? `No data · ${name}` : `暂无数据 · ${name}`)
      minimum.hidden = gradient.hidden = maximum.hidden = !available
      if (!available) return

      maximum.textContent = formatGridCell(max, mode)
      const stops = Array.from({ length: 13 }, (_, index) => {
        const fraction = index / 12
        return `rgb(${jetWhite3NoWhite(0, max, fraction * max).join(',')}) ${fraction * 100}%`
      })
      gradient.style.background = `linear-gradient(to right, ${stops.join(',')})`
    },
    remove() {
      element.remove()
    },
  }
}
