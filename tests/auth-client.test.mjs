import assert from 'node:assert/strict'
import test from 'node:test'
import { EndfieldAuthClient, EndfieldAuthError } from '../dist/integrations/endfield/auth.js'
import { EndfieldClient } from '../dist/integrations/endfield/client.js'

const profile = { id: 'main', cred: 'old-cred', signToken: 'old-sign', skGameRole: '3_role_2', platform: '3', vName: '1.0.0' }
const binding = { list: [{ appCode: 'endfield', bindingList: [{ gameId: 3, roles: [{ roleId: 'role', serverId: '2' }] }] }] }

function mockFetch(t, replies) {
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    assert.ok(replies.length, 'Unexpected extra HTTP request')
    const reply = replies.shift()
    if (reply instanceof Error) throw reply
    return new Response(typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status ?? 200 })
  }
  t.after(() => { globalThis.fetch = original })
  return calls
}

test('account token is exchanged without a password and verified against the configured game role', async t => {
  const calls = mockFetch(t, [
    { body: { status: 0, data: { code: 'one-use-code' } } },
    { body: { code: 0, data: { cred: 'new-cred', token: 'new-sign' } } },
    { body: { code: 0, data: binding } },
  ])
  const result = await new EndfieldAuthClient({ appCode: 'configured-app' }).renewSession(profile, 'session%2Btoken')
  assert.deepEqual(result, { cred: 'new-cred', signToken: 'new-sign' })
  assert.equal(calls[0].url, 'https://as.gryphline.com/user/oauth2/v2/grant')
  assert.deepEqual(JSON.parse(calls[0].options.body), { token: 'session+token', appCode: 'configured-app', type: 0 })
  assert.deepEqual(JSON.parse(calls[1].options.body), { kind: 1, code: 'one-use-code' })
  assert.equal(calls[0].options.headers.cred, undefined)
  assert.equal(calls[2].options.headers.cred, 'new-cred')
  assert.ok(calls[2].options.headers.sign)
  assert.ok(calls.every(call => call.options.signal instanceof AbortSignal && call.options.redirect === 'error'))
  assert.equal(profile.cred, 'old-cred')
})

test('rejected account tokens produce a reconnect instruction without echoing the response', async t => {
  const calls = mockFetch(t, [{ status: 401, body: { status: 3, msg: 'secret-response-value' } }])
  await assert.rejects(new EndfieldAuthClient().renewSession(profile, 'secret-token'), error => {
    assert.ok(error instanceof EndfieldAuthError && error.loginRequired)
    assert.match(error.message, /sign in to SKPORT and update the account token/)
    assert.doesNotMatch(error.message, /secret/)
    return true
  })
  assert.equal(calls.length, 1)
})

test('an account token belonging to a different role cannot replace the selected account', async t => {
  mockFetch(t, [
    { body: { status: 0, data: { code: 'code' } } },
    { body: { code: 0, data: { cred: 'new-cred', token: 'new-sign' } } },
    { body: { code: 0, data: { list: [] } } },
  ])
  await assert.rejects(new EndfieldAuthClient().renewSession(profile, 'token'), /does not own the configured Endfield role/)
})

test('incomplete credential pairs are rejected before binding verification', async t => {
  const calls = mockFetch(t, [
    { body: { status: 0, data: { code: 'code' } } },
    { body: { code: 0, data: { cred: 'new-cred' } } },
  ])
  await assert.rejects(new EndfieldAuthClient().renewSession(profile, 'token'), /incomplete data/)
  assert.equal(calls.length, 2)
})

test('invalid JSON and transport errors do not leak response bodies or request secrets', async t => {
  mockFetch(t, [{ body: 'secret-invalid-body' }, new Error('secret-transport-detail')])
  const client = new EndfieldAuthClient()
  for (const pattern of [/invalid JSON/, /request failed or timed out/]) {
    await assert.rejects(client.refreshSignToken(profile), error => {
      assert.match(error.message, pattern)
      assert.doesNotMatch(error.message, /secret/)
      return true
    })
  }
})

test('GET status preserves login error codes and prevents an unauthenticated POST', async t => {
  const calls = mockFetch(t, [{ status: 401, body: { code: 10002, message: 'User is not logged in' } }])
  const result = await new EndfieldClient().attend(profile)
  assert.equal(result.apiCode, 10002)
  assert.equal(result.httpStatus, 401)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].options.method, 'GET')
})

test('POST status preserves login error codes even when the server uses HTTP 200', async t => {
  mockFetch(t, [
    { body: { code: 0, data: { hasToday: false, calendar: [] } } },
    { body: { code: 10002, message: 'User is not logged in' } },
  ])
  const result = await new EndfieldClient().attend(profile)
  assert.equal(result.ok, false)
  assert.equal(result.apiCode, 10002)
  assert.equal(result.httpStatus, 200)
})
