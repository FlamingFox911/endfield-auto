import assert from 'node:assert/strict'
import test from 'node:test'
import { AttendanceService } from '../dist/core/attendance/service.js'
import { AuthService } from '../dist/core/auth/service.js'
import { EndfieldAuthError } from '../dist/integrations/endfield/auth.js'

const login = { ok: false, apiCode: 10002, httpStatus: 401, message: 'User is not logged in' }
const signing = { ok: false, apiCode: 10000, httpStatus: 401, message: 'Request exception' }
const success = { ok: true, message: 'Check-in successful' }

function fixture(replies, authOverrides = {}) {
  const profile = {
    id: 'main', cred: 'old-cred', signToken: 'old-sign', accountToken: 'account-secret',
    skGameRole: '3_role_2', platform: '3', vName: '1.0.0',
  }
  const recovered = []
  const auth = new AuthService({
    authClient: {
      async refreshSignToken() {
        recovered.push('signing')
        return { signToken: 'new-sign' }
      },
      async renewSession() {
        recovered.push('session')
        return { cred: 'new-cred', signToken: 'new-sign' }
      },
      ...authOverrides,
    },
    profileRepository: { async save() {} },
    profilesFile: { profiles: [profile] },
    formatProfileLabel: p => p.id,
  })
  let attempts = 0
  const request = () => auth.withRecovery(profile, async () => {
    attempts++
    assert.ok(replies.length, 'Unexpected extra request')
    return replies.shift()
  })
  const state = { lastSuccessByProfile: {} }
  const service = new AttendanceService({
    client: { attend: request, fetchStatus: request },
    profiles: [profile],
    state,
    stateStore: { async save() {} },
    formatProfileLabel: p => p.id,
  })
  return { service, state, recovered, fetchStatus: request, attempts: () => attempts }
}

test('a signing failure followed by a lost session can recover both stages', async () => {
  const f = fixture([signing, login, success])
  const results = await f.service.run('manual')
  assert.deepEqual(f.recovered, ['signing', 'session'])
  assert.equal(f.attempts(), 3)
  assert.equal(results[0].ok, true)
  assert.ok(f.state.lastSuccessByProfile.main)
})

test('an expired account token reaches the run result and never marks attendance successful', async () => {
  const f = fixture([login], {
    async renewSession() { throw new Error('Sign in to SKPORT and update the account token') },
  })
  const results = await f.service.run('manual')
  assert.equal(f.attempts(), 1)
  assert.equal(results[0].ok, false)
  assert.match(results[0].message, /update the account token/)
  assert.equal(f.state.lastSuccessByProfile.main, undefined)
})

test('repeated authentication rejections stop after one attempt of each recovery kind', async () => {
  for (const [failure, mode] of [[login, 'session'], [signing, 'signing']]) {
    const f = fixture([failure, failure])
    const results = await f.service.run('manual')
    assert.deepEqual(f.recovered, [mode])
    assert.equal(f.attempts(), 2)
    assert.equal(results[0].ok, false)
  }
})

test('already-checked-in and non-authentication errors do not renew a session', async () => {
  for (const response of [
    { ok: false, already: true, message: 'Already checked in' },
    { ok: false, httpStatus: 503, message: 'Unavailable' },
  ]) {
    const f = fixture([response])
    const results = await f.service.run('manual')
    assert.deepEqual(f.recovered, [])
    assert.equal(f.attempts(), 1)
    assert.equal(results[0].ok, !!response.already)
  }
})

test('a signing refresh that renews the session does not trigger another recovery', async () => {
  for (const nextFailure of [login, signing]) {
    let refreshes = 0
    const f = fixture([signing, nextFailure], {
      async refreshSignToken() {
        refreshes++
        throw new EndfieldAuthError('Session rejected', true)
      },
    })
    const results = await f.service.run('manual')
    assert.equal(refreshes, 1)
    assert.deepEqual(f.recovered, ['session'])
    assert.equal(f.attempts(), 2)
    assert.equal(results[0].ok, false)
  }
})

test('status requests use the same recovery flow without recording attendance', async () => {
  const status = { ok: true, hasToday: false, message: 'Status fetched' }
  const f = fixture([signing, login, status])
  assert.deepEqual(await f.fetchStatus(), status)
  assert.deepEqual(f.recovered, ['signing', 'session'])
  assert.equal(f.attempts(), 3)
  assert.deepEqual(f.state.lastSuccessByProfile, {})
})

test('status requests preserve the reconnect instruction when renewal fails', async () => {
  const f = fixture([login], {
    async renewSession() { throw new Error('Sign in to SKPORT and update the account token') },
  })
  const result = await f.fetchStatus()
  assert.equal(result.ok, false)
  assert.match(result.message, /update the account token/)
  assert.equal(f.attempts(), 1)
})
