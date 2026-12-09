import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { clearUserOperationCache, initializeUserOperationCache } from '../client/src/util/userOperationCache.js'

const require = createRequire(import.meta.url)
const { state } = require('../server/state')
const { resetUserOperationPreferences, migratePackagedUserPreferences, loadPersistedDataDirection, saveDataDirection } = require('../server/services/DataService')
const defaults = { filter: 0, gauss: 2, coherent: 1 }

test('clearing display and user preferences preserves imported files, current and legacy templates and unknown keys', () => {
  const preferences = ['visualSettingValueBySystemV1', 'setValueData', 'visualDefaultVersion', 'bedz',
    'renderMetricMode', 'threeAdcColor', 'matrixDataDirection', 'pressureMetricMode', 'language', 'carValuej']
  const protectedKeys = ['csvArr', 'selectionTemplatesV1', 'selectionTemplatesBackupV1', 'selectAreaTemplates', 'other']
  const entries = new Set([...preferences, ...protectedKeys])
  const storage = { removeItem: key => entries.delete(key) }
  clearUserOperationCache(storage)
  clearUserOperationCache(storage)
  assert.deepEqual([...entries], protectedKeys)
})

function configureTestPreferences(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'seat-preferences-'))
  const previous = { ...state }
  t.after(() => {
    Object.assign(state, previous)
    fs.rmSync(directory, { recursive: true, force: true })
  })
  const download = path.join(directory, 'downloadPath.json')
  const direction = path.join(directory, 'data_direction.json')
  Object.assign(state, {
    _dbPath: directory, _dataDirectionPath: direction,
    dataDirection: { byKey: { 'endi-back': { rotateDegree: 180 } } },
    downloadPath: 'custom', frameProcessingConfig: { filter: 8, gauss: 1, coherent: 1 },
    processingConfigLocked: false, colFlag: false,
  })
  fs.writeFileSync(download, JSON.stringify({ path: 'custom' }))
  fs.writeFileSync(direction, JSON.stringify({ dataDirection: state.dataDirection }))
  return { directory, download, direction }
}

test('only preference files and their live values reset, and the default orientation survives reloading', t => {
  const { directory, download } = configureTestPreferences(t)
  const protectedFiles = ['serial_cache.json', 'pressure_config.json', 'endi.db', 'import.csv']
  for (const file of protectedFiles) fs.writeFileSync(path.join(directory, file), 'preserve')
  assert.equal(resetUserOperationPreferences(defaults), true)
  assert.equal(state.downloadPath, null)
  assert.deepEqual(JSON.parse(fs.readFileSync(download, 'utf8')), { path: null })
  assert.deepEqual(state.frameProcessingConfig, defaults)
  assert.equal(state.dataDirection.byKey['endi-back'].left, false)
  assert.equal(state.dataDirection.byKey['endi-sit'].rotateDegree, 270)
  const expectedDirection = state.dataDirection
  state.dataDirection = {}
  assert.deepEqual(loadPersistedDataDirection(), expectedDirection)
  for (const file of protectedFiles) assert.equal(fs.readFileSync(path.join(directory, file), 'utf8'), 'preserve')
  assert.equal(resetUserOperationPreferences(defaults), true)
})

test('an active collection or locked capture preserves all preferences on disk and in memory', t => {
  const { download, direction } = configureTestPreferences(t)
  const saved = fs.readFileSync(direction, 'utf8')
  for (const lock of ['colFlag', 'processingConfigLocked']) {
    state[lock] = true
    assert.equal(resetUserOperationPreferences(defaults), false)
    assert.equal(state.downloadPath, 'custom')
    assert.equal(state.frameProcessingConfig.filter, 8)
    assert.equal(fs.readFileSync(direction, 'utf8'), saved)
    assert.equal(JSON.parse(fs.readFileSync(download, 'utf8')).path, 'custom')
    state[lock] = false
  }
})

test('a failed direction write preserves the previous download preference and allows retry', t => {
  const { directory, download, direction } = configureTestPreferences(t)
  state._dataDirectionPath = path.join(directory, 'occupied')
  fs.mkdirSync(state._dataDirectionPath)
  assert.throws(() => resetUserOperationPreferences(defaults))
  assert.equal(state.downloadPath, 'custom')
  assert.equal(JSON.parse(fs.readFileSync(download, 'utf8')).path, 'custom')
  assert.equal(state.dataDirection.byKey['endi-back'].rotateDegree, 180)
  state._dataDirectionPath = direction
  assert.equal(resetUserOperationPreferences(defaults), true)
})

function browserStorage(entries = []) {
  const values = new Map(entries)
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  }
}

test('packaged browser preferences migrate once per origin and survive later launches', async () => {
  const upgrade = browserStorage([['language', 'en'], ['renderMetricMode', 'adc'], ['csvArr', 'imported']])
  for (const storage of [browserStorage(), upgrade]) {
    await initializeUserOperationCache(storage, '1.1.8', async () => false)
    assert.equal(storage.getItem('language'), null)
    assert.equal(storage.getItem('renderMetricMode'), null)
    storage.setItem('renderMetricMode', 'adc')
    await initializeUserOperationCache(storage, '1.1.8', async () => assert.fail('already migrated'))
    assert.equal(storage.getItem('renderMetricMode'), 'adc')
  }
  assert.equal(upgrade.getItem('csvArr'), 'imported')
})

test('a second window waiting for capture status preserves choices made after the first window migrated', async () => {
  const storage = browserStorage([['language', 'en']])
  let finishCheck
  const secondWindow = initializeUserOperationCache(storage, '1.1.8', () => new Promise(resolve => { finishCheck = resolve }))
  await initializeUserOperationCache(storage, '1.1.8', async () => false)
  storage.setItem('language', 'en')
  finishCheck(false)
  await secondWindow
  assert.equal(storage.getItem('language'), 'en')
})

test('development, a capture lock or a failed lock check never erase browser preferences', async () => {
  const storage = browserStorage([['language', 'en']])
  await initializeUserOperationCache(storage, '', async () => assert.fail('development must skip checks'))
  await initializeUserOperationCache(storage, '1.1.8', async () => true)
  await assert.rejects(initializeUserOperationCache(storage, '1.1.8', async () => { throw Error('offline') }))
  assert.equal(storage.getItem('userOperationCacheReset:1.1.8'), null)
  assert.equal(storage.getItem('language'), 'en')
  await initializeUserOperationCache(storage, '1.1.8', async () => false)
  assert.equal(storage.getItem('language'), null)
})

test('upgrades reset once across concurrent launches and preserve subsequent user changes', async t => {
  const { directory, direction } = configureTestPreferences(t)
  assert.deepEqual(await Promise.all([
    migratePackagedUserPreferences(directory), migratePackagedUserPreferences(directory),
  ]), [true, true])
  const { byKey } = JSON.parse(fs.readFileSync(direction, 'utf8')).dataDirection
  for (const system of ['endi', 'car', 'carY']) {
    assert.equal(byKey[system + '-back'].data_direction, 'horizontal')
    assert.equal(byKey[system + '-sit'].data_direction, 'rotate270')
  }
  saveDataDirection({ byKey: { 'endi-back': { rotateDegree: 90 } } })
  state.downloadPath = 'new choice'
  assert.equal(await migratePackagedUserPreferences(directory), true)
  assert.equal(loadPersistedDataDirection().byKey['endi-back'].rotateDegree, 90)
  assert.equal(state.downloadPath, 'new choice')
})

test('fresh profiles receive defaults and interrupted migrations are retried after failure', async t => {
  const { directory, direction, download } = configureTestPreferences(t)
  fs.rmSync(direction)
  fs.rmSync(download)
  state.colFlag = true
  assert.equal(await migratePackagedUserPreferences(directory), false)
  assert.equal(fs.existsSync(direction), false)
  state.colFlag = false
  fs.mkdirSync(direction)
  await assert.rejects(migratePackagedUserPreferences(directory))
  fs.rmdirSync(direction)
  assert.equal(await migratePackagedUserPreferences(directory), true)
  assert.equal(loadPersistedDataDirection().byKey['endi-sit'].rotateDegree, 270)
})
