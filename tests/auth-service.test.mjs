import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { AuthService } from '../dist/core/auth/service.js'
import { ProfileRepository } from '../dist/core/profiles/repository.js'
import { EndfieldAuthError } from '../dist/integrations/endfield/auth.js'

const loginFailure = { ok: false, apiCode: 10002, httpStatus: 401, message: 'User is not logged in' }
const signingFailure = { ok: false, apiCode: 10000, httpStatus: 401, message: 'Request exception' }

async function fixture(t, overrides = {}) {
  const root = path.resolve('.data/test_data')
  await fs.mkdir(root, { recursive: true })
  const directory = await fs.mkdtemp(path.join(root, 'auth-tests-'))
  t.after(async () => {
    assert.equal(path.dirname(directory), root)
    assert.ok(path.basename(directory).startsWith('auth-tests-'))
    await fs.rm(directory, { recursive: true, force: true })
  })
  const profile = { id: 'main', cred: 'old-cred', signToken: 'old-sign', skGameRole: '3_role_2', platform: '3', vName: '1.0.0', accountToken: 'account-secret' }
  const profilesFile = { profiles: [profile] }
  const repository = new ProfileRepository(path.join(directory, 'profiles.json'))
  await repository.save(profilesFile)
  const calls = { signing: 0, session: 0 }
  const authClient = {
    async refreshSignToken() { calls.signing++; return { signToken: 'refreshed-sign' } },
    async renewSession(_profile, token) {
      calls.session++
      assert.equal(token, 'account-secret')
      return { cred: 'new-cred', signToken: 'new-sign' }
    },
    ...overrides,
  }
  const service = new AuthService({ authClient, profileRepository: repository, profilesFile, formatProfileLabel: p => p.id })
  return { profile, profilesFile, repository, calls, service, directory }
}

test('lost login renews and durably saves a matched credential/token pair', async t => {
  const f = await fixture(t)
  await f.service.recover(f.profile, loginFailure)
  assert.deepEqual(f.calls, { signing: 0, session: 1 })
  assert.equal(f.profile.cred, 'new-cred')
  assert.equal(f.profile.signToken, 'new-sign')
  const saved = await f.repository.load()
  assert.equal(saved.profiles[0].cred, 'new-cred')
  assert.equal(saved.profiles[0].signToken, 'new-sign')
  assert.equal(saved.profiles[0].accountToken, 'account-secret')
  assert.deepEqual(await fs.readdir(f.directory), ['profiles.json'])
})

test('signing errors preserve the login credential and use the signing refresh', async t => {
  const f = await fixture(t)
  await f.service.recover(f.profile, signingFailure)
  assert.deepEqual(f.calls, { signing: 1, session: 0 })
  assert.equal(f.profile.cred, 'old-cred')
  assert.equal(f.profile.signToken, 'refreshed-sign')
})

test('a rejected signing refresh falls back to account-token renewal', async t => {
  const f = await fixture(t, { async refreshSignToken() { throw new EndfieldAuthError('Session rejected', true) } })
  await f.service.refreshIfPossible()
  assert.equal(f.calls.session, 1)
  assert.equal(f.profile.cred, 'new-cred')
})

test('a profile with an account token can bootstrap its credentials', async t => {
  const f = await fixture(t)
  delete f.profile.cred
  delete f.profile.signToken
  await f.repository.save(f.profilesFile)
  const loaded = await f.repository.load()
  assert.equal(loaded.profiles[0].cred, '')
  assert.equal(loaded.profiles[0].accountToken, 'account-secret')
  await f.service.refreshIfPossible()
  assert.equal(f.profile.cred, 'new-cred')
})

test('credential-only profiles receive an actionable reconnect error without stale-token retries', async t => {
  const f = await fixture(t)
  delete f.profile.accountToken
  await assert.rejects(f.service.recover(f.profile, loginFailure), /set accountToken in the profile/)
  assert.deepEqual(f.calls, { signing: 0, session: 0 })
})

test('persistence failure leaves both in-memory credentials unchanged', async t => {
  const f = await fixture(t)
  f.repository.save = async () => { throw new Error('disk full') }
  await assert.rejects(f.service.recover(f.profile, loginFailure), /disk full/)
  assert.equal(f.profile.cred, 'old-cred')
  assert.equal(f.profile.signToken, 'old-sign')
})

test('rejected account-token renewal propagates to the caller without changing credentials', async t => {
  const f = await fixture(t, { async renewSession() { throw new EndfieldAuthError('Sign in again', true) } })
  await assert.rejects(f.service.recover(f.profile, loginFailure), /Sign in again/)
  assert.equal(f.profile.cred, 'old-cred')
})

test('overlapping renewals for one profile share the same exchange', async t => {
  const f = await fixture(t)
  await Promise.all([f.service.recover(f.profile, loginFailure), f.service.recover(f.profile, loginFailure)])
  assert.equal(f.calls.session, 1)
})

test('a requested login renewal waits for an in-progress signing refresh', async t => {
  const f = await fixture(t)
  await Promise.all([f.service.recover(f.profile, signingFailure), f.service.recover(f.profile, loginFailure)])
  assert.deepEqual(f.calls, { signing: 1, session: 1 })
  assert.equal(f.profile.signToken, 'new-sign')
})

test('a signing refresh that falls back to renewal also satisfies an overlapping login failure', async t => {
  const f = await fixture(t, { async refreshSignToken() { throw new EndfieldAuthError('Session rejected', true) } })
  await Promise.all([f.service.recover(f.profile, signingFailure), f.service.recover(f.profile, loginFailure)])
  assert.equal(f.calls.session, 1)
  assert.equal(f.profile.cred, 'new-cred')
})

test('parallel refreshes use each profile account token and preserve every update on disk', async t => {
  const tokens = []
  const f = await fixture(t, {
    async renewSession(p, token) {
      tokens.push([p.id, token])
      return { cred: `cred-${p.id}`, signToken: `sign-${p.id}` }
    },
  })
  const second = { ...f.profile, id: 'second', accountToken: 'second-account-secret' }
  f.profilesFile.profiles.push(second)
  await Promise.all([f.service.recover(f.profile, loginFailure), f.service.recover(second, loginFailure)])
  const saved = await f.repository.load()
  assert.deepEqual(tokens, [['main', 'account-secret'], ['second', 'second-account-secret']])
  assert.deepEqual(saved.profiles.map(p => [p.cred, p.signToken]), [['cred-main', 'sign-main'], ['cred-second', 'sign-second']])
  assert.deepEqual(saved.profiles.map(p => p.accountToken), ['account-secret', 'second-account-secret'])
})

test('automatic renewal rejects a stale signing-secret override during profile validation', async t => {
  const f = await fixture(t)
  f.profile.signSecret = 'fixed-key'
  await assert.rejects(f.repository.save(f.profilesFile), /Remove the signing override/)
})

test('profile validation rejects a blank account token and trims surrounding whitespace', async t => {
  const f = await fixture(t)
  f.profile.accountToken = '   '
  await assert.rejects(f.repository.save(f.profilesFile))
  f.profile.accountToken = '  account-secret  '
  await f.repository.save(f.profilesFile)
  assert.equal((await f.repository.load()).profiles[0].accountToken, 'account-secret')
})

test('malformed profile JSON does not expose account tokens in the reported error', async t => {
  const f = await fixture(t)
  const secret = 'sensitive-account-token'
  await fs.writeFile(f.repository.profilePath, `{"profiles":[{"accountToken":"${secret}" broken}]}`)
  await assert.rejects(f.repository.load(), error => {
    assert.match(error.message, /invalid JSON/)
    assert.doesNotMatch(error.message, /sensitive-account-token/)
    assert.equal(error.cause, undefined)
    return true
  })
})
