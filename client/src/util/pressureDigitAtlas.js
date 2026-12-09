// Pack only the values present in this frame, rather than using a fixed
// pressure range as an atlas index. Color saturation must never clip numbers.
export function formatPressureCell(value) {
  return Number.isFinite(value) ? value.toFixed(3) : '—'
}

export function formatGridCell(value, mode) {
  if (mode !== 'adc') return formatPressureCell(value)
  return Number.isFinite(value) ? String(Number(value.toFixed(3))) : '—'
}

export function buildPressureDigitPalette(values, capacity = 4096, mode = 'pressure') {
  const entries = []
  const byText = new Map()
  const indices = Array.from(values || [], value => {
    const text = formatGridCell(value, mode)
    if (!byText.has(text)) {
      if (entries.length >= capacity) throw new RangeError('Pressure digit atlas capacity exceeded')
      byText.set(text, entries.length)
      entries.push({ text, value: Number.isFinite(value) ? Number(text) : null })
    }
    return byText.get(text)
  })
  return { entries, indices, signature: entries.map(entry => entry.text).join('|') }
}
