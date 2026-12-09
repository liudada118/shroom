// A selection template or an imported CSV may exist only in browser storage.
// Enumerate the application preferences so those records survive a reset.
const preferenceKeys = [
  'visualSettingValueBySystemV1', 'setValueData', 'visualDefaultVersion',
  'pressureMetricMode', 'renderMetricMode', 'threeAdcColor',
  'matrixDataDirection', 'bedz', 'language',
  'carValuej', 'carValueg', 'carValue', 'carValuel', 'carValuef', 'carValueInit',
]

export function clearUserOperationCache(storage) {
  for (const key of preferenceKeys) storage.removeItem(key)
}

export async function initializeUserOperationCache(storage, migration, isCollectionLocked) {
  if (!migration) return
  const completedKey = 'userOperationCacheReset:' + migration
  if (storage.getItem(completedKey) === 'done') return
  if (await isCollectionLocked() || storage.getItem(completedKey) === 'done') return
  clearUserOperationCache(storage)
  storage.setItem(completedKey, 'done')
}
