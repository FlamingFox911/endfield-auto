import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { CodeWatchService } from '../dist/core/codes/service.js'
import { CodeStore } from '../dist/core/codes/store.js'
import { resolveCodeSources } from '../dist/integrations/codes/sources/index.js'
import { buildCodesListEmbed, buildCodeDiscoveryBatchEmbed } from '../dist/integrations/discord/format.js'
import { toTelegramTextMessages } from '../dist/integrations/telegram/format.js'

const ids = ['gachafeed', 'endfield_tools', 'game8', 'pocket_tactics']
function candidate(code, id = 'game8', extra = {}) {
  return { code, sourceId: id, sourceName: id, sourceUrl: 'https://example.org', sourceTier: 'curated', ...extra }
}

async function setup(t, selected = ['game8']) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'endfield-code-tests-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const store = new CodeStore(dir)
  const state = { version: 2, codes: {}, sourceState: {} }
  const replies = {}
  const sources = resolveCodeSources(selected).sources.map(source => ({
    ...source,
    fetch: async () => {
      const reply = replies[source.id]
      if (reply instanceof Error) throw reply
      return reply ?? { candidates: [] }
    },
  }))
  const sent = []
  const options = {
    enabled: true, mode: 'active', leaseSeconds: 120, timeoutMs: 1000, maxRequestsPerHour: 12,
    sources, store, state, notifier: { send: async payload => sent.push(payload) },
    buildDiscoveryPayload: codes => ({ content: codes.map(c => c.code).join(',') }),
  }
  const create = (changes = {}) => new CodeWatchService({ ...options, ...changes })
  const due = () => {
    for (const s of Object.values(state.sourceState)) delete s.lastCheckedAt
  }
  return { state, store, replies, create, due, sent }
}

test('migration prunes only invalid history, rechecks old validators, and preserves notification deduplication', async t => {
  const { state, store, replies, create, sent } = await setup(t)
  state.version = 1
  const now = new Date().toISOString()
  for (const code of ['ATTENTION', 'ENDFIELDV2', 'OLDGIFT']) {
    state.codes[code] = { code, firstSeenAt: now, lastSeenAt: now, firstNotifiedAt: now, sources: [] }
  }
  state.sourceState.game8 = { lastEtag: 'old', lastContentHash: 'stale', lastModified: 'yesterday' }
  replies.game8 = { candidates: [candidate('ENDFIELDV2'), candidate('ATTENTION')] }
  const service = create()
  assert.deepEqual(state.sourceState.game8, {})
  await service.run('startup')
  const saved = await store.load()
  assert.equal(saved.version, 2)
  assert.deepEqual(Object.keys(saved.codes), ['ENDFIELDV2', 'OLDGIFT'])
  assert.equal(saved.codes.ENDFIELDV2.firstNotifiedAt, now)
  assert.deepEqual(create({ state: saved }).listLatest().map(c => c.status), ['Active', 'Unverified'])
  assert.deepEqual(sent, [])
})

test('explicit expiration overrides a stale active page even after reload or a 304', async t => {
  const { store, replies, create, due, sent } = await setup(t, ['pocket_tactics', 'game8'])
  replies.pocket_tactics = { candidates: [candidate('OLDGIFT', 'pocket_tactics')] }
  replies.game8 = { candidates: [], expiredCodes: ['OLDGIFT', 'NEVERSEEN'] }
  const service = create()
  const result = await service.run('startup')
  assert.equal(result.newCodes.length, 0)
  assert.deepEqual(service.listLatest().map(c => c.status), ['Expired'])
  due()
  replies.game8 = { notModified: true, candidates: [] }
  await service.run('scheduled')
  due()
  replies.game8 = { candidates: [], expiredCodes: [] }
  await service.run('scheduled')
  assert.equal(create({ state: await store.load() }).listLatest()[0].status, 'Expired')
  assert.deepEqual(sent, [])
})

test('missing codes become unverified, outages preserve recent evidence and old evidence ages out', async t => {
  const { state, replies, create, due, sent } = await setup(t)
  const service = create()
  replies.game8 = { candidates: [candidate('NEWGIFT')] }
  await service.run('startup')
  due()
  replies.game8 = new Error('HTTP 503')
  await service.run('scheduled')
  assert.equal(service.listLatest()[0].status, 'Active')
  state.sourceState.game8.lastSuccessAt = new Date(Date.now() - 73 * 3600000).toISOString()
  assert.equal(service.listLatest()[0].status, 'Unverified')
  due()
  delete state.sourceState.game8.backoffUntil
  replies.game8 = { candidates: [] }
  await service.run('manual')
  assert.equal(service.listLatest()[0].status, 'Unverified')
  assert.equal(sent.length, 1)
})

test('deadlines persist and expire even when no subsequent scan runs', async t => {
  const { replies, create, store, sent } = await setup(t)
  const expiresAt = new Date(Date.now() + 3600000).toISOString()
  replies.game8 = { candidates: [candidate('NEWGIFT', 'game8', { expiresAt }),
    candidate('PASTGIFT', 'game8', { expiresAt: '2020-01-01T00:00:00Z' })] }
  await create().run('startup')
  assert.deepEqual(sent, [{ content: 'NEWGIFT' }])
  const service = create({ state: await store.load() })
  assert.deepEqual(service.listLatest().map(c => c.status), ['Active', 'Expired'])
  t.mock.method(Date, 'now', () => Date.parse(expiresAt))
  assert.deepEqual(service.listLatest().map(c => c.status), ['Expired', 'Expired'])
})

test('date-only expiration waits for midnight on the last server', async t => {
  const { replies, create } = await setup(t)
  const service = create()
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  replies.game8 = { candidates: [candidate('DAYGIFT', 'game8', { expiresOn: tomorrow })] }
  await service.run('startup')
  let now = Date.parse(tomorrow + 'T23:59:59-05:00')
  t.mock.method(Date, 'now', () => now)
  assert.equal(service.listLatest()[0].status, 'Active')
  now += 1000
  assert.equal(service.listLatest()[0].status, 'Expired')
})

test('polling admits only RSS after 15 minutes, respects article intervals, backoff and request limits', async t => {
  const { create, state } = await setup(t, ids)
  const service = create()
  const setAge = minutes => {
    for (const id of ids) state.sourceState[id] = { lastCheckedAt: new Date(Date.now() - minutes * 60000).toISOString() }
  }
  setAge(14)
  assert.deepEqual((await service.run('manual')).checkedSources, [])
  setAge(15)
  assert.deepEqual((await service.run('scheduled')).checkedSources, ['gachafeed'])
  setAge(45)
  assert.deepEqual((await service.run('scheduled')).checkedSources, ids)
  setAge(60)
  state.sourceState.gachafeed.windowStartedAt = new Date().toISOString()
  state.sourceState.gachafeed.windowRequestCount = 4
  state.sourceState.game8.backoffUntil = new Date(Date.now() + 60000).toISOString()
  assert.deepEqual((await service.run('manual')).checkedSources, ['endfield_tools', 'pocket_tactics'])
})

test('new code alerts deduplicate across sources and show rewards, status and expiration in both integrations', async t => {
  const { create, replies, sent, due, store } = await setup(t, ids)
  replies.gachafeed = { candidates: [candidate('NEWGIFT', 'gachafeed')] }
  replies.endfield_tools = { candidates: [candidate('NEWGIFT', 'endfield_tools',
    { rewards: 'T-Creds × 100', expiryNote: 'Until the next update' })] }
  const service = create()
  const result = await service.run('startup')
  due()
  await service.run('scheduled')
  assert.deepEqual(sent, [{ content: 'NEWGIFT' }])
  const saved = create({ state: await store.load() })
  assert.equal(saved.listLatest(10, true, 'game8').length, 0)
  const list = buildCodesListEmbed(saved.listLatest(10, true, 'gachafeed'))
  assert.match(list.description, /NEWGIFT.*Active.*Until the next update/)
  const batch = buildCodeDiscoveryBatchEmbed(result.notifiedCodes, 'startup')
  assert.match(batch.fields[0].value, /T-Creds/)
  const telegram = toTelegramTextMessages({ embeds: [list, batch] }).join(' ')
  assert.match(telegram, /<code>NEWGIFT<\/code>.*Active/)
  assert.match(telegram, /T-Creds/)
})
