export const PRESSURE_VISUALIZATION_UNIT = 'N/cm²'

// The delivered calibration owns every grid value. The UI changes its unit
// once, without estimating a pressure from ADC or filling historical gaps.
export function prepareCalibratedPressureMatrix(values, width, height) {
  const count = Number(width) * Number(height)
  if (!Number.isInteger(count) || count <= 0) return []
  if (!Array.isArray(values) || values.length !== count) return Array(count).fill(null)
  return values.map(value => Number.isFinite(value) && value >= 0 ? value * 0.1 : null)
}
