import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveCodeSources } from '../dist/integrations/codes/sources/index.js'

const ids = ['gachafeed', 'endfield_tools', 'game8', 'pocket_tactics']
const [rss, tools, game8, pocket] = resolveCodeSources(ids).sources

function fetchText(t, source, text, state = {}) {
  t.mock.method(globalThis, 'fetch', async () => new Response(text))
  return source.fetch({ state, timeoutMs: 1000 })
}

test('Game8 ignores the notice, narrative matches, arbitrary inputs and the archive', async t => {
  const result = await fetchText(t, game8, '<p>EVERYTHING is available. VIEWING is limited.</p>' +
    '<table><tr><td>Attention!</td><td>See Version 2.0 Redeem Codes</td></tr></table>' +
    '<table><tr><th>Redeem Codes</th><th>Rewards</th></tr>' +
    '<tr><td><input class="a-clipboard__textInput" value="ENDFIELDV2" readonly></td><td>Sticker</td></tr>' +
    '<tr><td><button data-clipboard-text="ALLFIELD">Copy</button> Expires 1/5/2027</td></tr>' +
    '<tr><td>NOTICE<input value="REJECTME"></td><td data-clipboard-text="WRONGCOL"></td></tr>' +
    '<tr><td><input class="a-clipboard__textInput" value="TWO WORDS"></td></tr>' +
    '<tr><td><b>OLDFIELD</b><br>Expired 01/29/2026</td></tr></table>' +
    '<h2>Expired Codes</h2><table><tr><th>Redeem Codes</th><th>Reward</th></tr>' +
    '<tr><td><input class="a-clipboard__textInput" value="PASTCODE"></td></tr></table>')
  assert.deepEqual(result.candidates.map(c => c.code), ['ENDFIELDV2', 'ALLFIELD'])
  assert.equal(result.candidates[1].expiresOn, '2027-01-05')
  assert.deepEqual(result.expiredCodes, ['OLDFIELD', 'PASTCODE'])
})

test('Pocket Tactics limits extraction to the active list', async t => {
  const result = await fetchText(t, pocket,
    '<p><strong>Here are the new Arknights: Endfield codes:</strong></p>' +
    '<ul><li><strong>ENDFIELDGIFT</strong> - 150</li></ul>' +
    '<h2>Expired codes</h2><ul><li><strong>ENDFIELDSTEAM</strong> - 100</li></ul>')
  assert.deepEqual(result.candidates.map(c => c.code), ['ENDFIELDGIFT'])
})

test('RSS uses exact Endfield GUIDs and publication times, ignoring prose, duplicates and other games', async t => {
  const data = '<rss><channel><title>Arknights: Endfield codes</title>' +
    '<item><guid isPermaLink="false">endfield:ENDFIELDV2</guid>' +
    '<pubDate>Tue, 29 Dec 2026 13:07:03 GMT</pubDate></item>' +
    '<item><guid>endfield:ENDFIELDV2</guid></item>' +
    '<item><guid>other:WRONGGAME</guid></item><item><title>ATTENTION!</title></item>' +
    '<item><guid>endfield:BAD CODE</guid></item></channel></rss>'
  const result = await fetchText(t, rss, data)
  assert.deepEqual(result.candidates.map(c => c.code), ['ENDFIELDV2'])
  assert.equal(result.candidates[0].publishedAt, '2026-12-29T13:07:03.000Z')
  assert.match(result.candidates[0].referenceUrl, /\/endfield\/codes\/$/)
  assert.match(fetch.mock.calls[0].arguments[1].headers.accept, /rss/)
})

test('Endfield Tools separates the archive and keeps update deadlines as text', async t => {
  const result = await fetchText(t, tools,
    '<section id="codes-open"><li class="cd-card"><span class="cd-code">ENDFIELDV2</span>' +
    '<ul class="cd-rewards"><li>T-Creds × 107,000</li></ul>' +
    '<p class="cd-no-end">Until the Version 2.0 update</p>' +
    '<a class="cd-source" href="https://endfield.gryphline.com/version_briefing/latest">Official</a></li></section>' +
    '<section id="codes-expired"><div class="cd-card"><span class="cd-code">OLDFIELD</span></div></section>')
  assert.deepEqual(result.expiredCodes, ['OLDFIELD'])
  assert.equal(result.candidates.length, 1)
  const [item] = result.candidates
  assert.equal(item.code, 'ENDFIELDV2')
  assert.equal(item.expiresAt, undefined)
  assert.equal(item.expiryNote, 'Until the Version 2.0 update')
  assert.match(item.rewards, /107,000/)
  assert.equal(item.referenceUrl, 'https://endfield.gryphline.com/version_briefing/latest')
})

test('server times use fixed offsets and only give a global cutoff when they agree', async t => {
  const card = (code, time) => '<div class="cd-card"><span class="cd-code">' + code + '</span>' +
    '<dl class="cd-ends"><div><dt>Asia</dt><dd>Jul 25, 2027, 23:59</dd></div>' +
    '<div><dt>Americas/Europe</dt><dd>Jul 25, 2027, ' + time + '</dd></div></dl></div>'
  const result = await fetchText(t, tools,
    '<section id="codes-open">' + card('SAMEEND', '10:59') + card('DIFFEND', '11:59') + '</section>')
  assert.equal(result.candidates[0].expiresAt, '2027-07-25T15:59:00.000Z')
  assert.equal(result.candidates[1].expiresAt, undefined)
})

test('malformed pages and challenge responses are failures, not empty snapshots', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>Just a moment...</html>'))
  for (const source of [rss, game8, tools, pocket]) {
    await assert.rejects(source.fetch({ state: {}, timeoutMs: 1000 }), /missing|Expected/)
  }
})

test('RSS revalidates with ETag and accepts an unchanged feed without reparsing it', async t => {
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
    assert.equal(headers['if-none-match'], '"abc"')
    return new Response(null, { status: 304 })
  })
  const result = await rss.fetch({ state: { lastEtag: '"abc"', lastContentHash: 'old' }, timeoutMs: 1000 })
  assert.equal(result.notModified, true)
  assert.equal(result.contentHash, 'old')
  assert.deepEqual(result.candidates, [])
})
