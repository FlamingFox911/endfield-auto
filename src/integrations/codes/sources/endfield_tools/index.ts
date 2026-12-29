import { DomUtils, parseDocument } from 'htmlparser2'
import { all, first, textOf } from '../shared/html.js'
import type { CodeCandidate } from '../../../../core/codes/types.js'
import { createCodeSourceAdapter } from '../shared/adapter.js'
import { codeToken, type SourceMetadata } from '../shared/helpers.js'

function label(value: string): string {
  return value.replace(/[\x00-\x1f@<>*|\x60]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
}

// The site gives fixed server times, independent of the host's time zone and DST.
function serverDeadline(region: string, value: string): number | undefined {
  const offset = region === 'Asia' ? 8 : region === 'Americas/Europe' ? -5 : undefined
  const match = /^([A-Za-z]+) (\d{1,2}), (\d{4}), (\d{1,2}):(\d{2})$/.exec(value)
  if (offset === undefined || !match) return undefined
  const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(match[1]!.slice(0, 3))
  const [, , day, year, hour, minute] = match.map(Number)
  if (month < 0 || minute > 59 || hour > 23 || day < 1 || day > 31) return undefined
  const local = Date.UTC(year, month, day, hour, minute)
  if (new Date(local).getUTCDate() !== day) return undefined
  return local - offset * 3600000
}

function parseTools(text: string, source: SourceMetadata) {
  const doc = parseDocument(text)
  const open = first(doc, 'section#codes-open, section[aria-labelledby="codes-open-title"]')
  const archive = first(doc, 'section#codes-expired, section[aria-labelledby="codes-expired-title"]')
  if (!open && !archive) throw new Error('Endfield Tools code sections missing')
  const expired = new Set<string>()
  for (const element of archive ? all(archive, '.cd-card .cd-code') : []) {
    const token = codeToken(textOf(element))
    if (token) expired.add(token)
  }

  const candidates: CodeCandidate[] = []
  for (const card of open ? all(open, '.cd-card') : []) {
    const code = codeToken(textOf(first(card, '.cd-code')))
    if (!code) continue
    if (card.attribs.class.split(/\s+/).includes('off') || /expired/i.test(textOf(first(card, '.cd-state')))) {
      expired.add(code)
      continue
    }
    const rewards = all(card, '.cd-rewards > li').map(item => label(textOf(item))).join(', ')
    const times = all(card, '.cd-ends dt').map(term =>
      serverDeadline(textOf(term), textOf(DomUtils.nextElementSibling(term))))
    // Use a global cutoff only when both servers give the same instant.
    const common = times.length === 2 && times[0] === times[1] ? times[0] : undefined
    const note = label(textOf(first(card, '.cd-no-end')))
    const notice = first(card, 'a.cd-source')?.attribs.href
    candidates.push({
      code,
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      sourceTier: source.tier,
      referenceUrl: notice?.startsWith('https://endfield.gryphline.com/') ? notice : source.url,
      rewards: rewards.slice(0, 160) || undefined,
      expiresAt: common === undefined ? undefined : new Date(common).toISOString(),
      expiryNote: /^until\b/i.test(note) ? note : undefined,
    })
  }
  return { candidates, expiredCodes: [...expired] }
}

export const endfieldToolsSource = createCodeSourceAdapter({
  id: 'endfield_tools',
  name: 'Endfield Tools',
  url: 'https://endfieldtools.dev/codes/',
  tier: 'curated',
  extractor: parseTools,
  minIntervalMs: 45 * 60 * 1000,
  maxRequestsPerHour: 4,
})
