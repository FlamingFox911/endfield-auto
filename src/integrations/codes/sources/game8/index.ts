import { DomUtils, parseDocument } from 'htmlparser2'
import { all, first, textOf } from '../shared/html.js'
import { createCodeSourceAdapter } from '../shared/adapter.js'
import { buildCodeCandidatesFromSet, codeToken, parseIsoDateOrUndefined, type SourceMetadata } from '../shared/helpers.js'

function parseGame8Candidates(text: string, source: SourceMetadata) {
  // Keep adjacent words separate when flattening cells with line breaks.
  const doc = parseDocument(text.replace(/<br\s*\/?>/gi, ' '))
  const publishedAt = parseIsoDateOrUndefined(
    /last updated[:\s]*([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4})/i.exec(text)?.[1],
  )
  const active = new Set<string>()
  const expired = new Set<string>()
  const deadlines = new Map<string, string>()
  let tables = 0
  for (const table of all(doc, 'table')) {
    const rows = all(table, ':scope > tr, :scope > thead > tr, :scope > tbody > tr')
    if (!rows.length) continue
    const headers = all(rows[0], ':scope > th')
    if (!/^redeem codes?$/i.test(textOf(headers[0]))
      || !/^rewards?$/i.test(textOf(headers[1]))) continue
    tables++
    let heading = DomUtils.prevElementSibling(table)
    while (heading && !/^h[234]$/.test(heading.name)) heading = DomUtils.prevElementSibling(heading)
    const archivedTable = /\bexpired\b/i.test(textOf(heading))
    for (const row of rows.slice(1)) {
      const cell = first(row, ':scope > td')
      if (!cell) continue
      const copy = first(cell, 'input.a-clipboard__textInput, [data-clipboard-text]')
      const token = codeToken(copy?.attribs['data-clipboard-text'] ?? copy?.attribs.value)
      const description = textOf(cell)
      if (archivedTable || /\bexpired\b/i.test(description)) {
        // Archived rows use bold text instead of copy buttons. Never announce them.
        const archived = token ?? codeToken(textOf(first(cell, 'b, strong')))
        if (archived) expired.add(archived)
        continue
      }
      if (!token) continue
      active.add(token)
      const date = /\bexpires:?\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\b/i.exec(description)
      if (date) {
        const day = [date[3], date[1].padStart(2, '0'), date[2].padStart(2, '0')].join('-')
        if (parseIsoDateOrUndefined(day)?.startsWith(day)) deadlines.set(token, day)
      }
    }
  }
  if (!tables) throw new Error('Game8 redemption tables missing')
  const candidates = buildCodeCandidatesFromSet(active, source, publishedAt)
  for (const candidate of candidates) candidate.expiresOn = deadlines.get(candidate.code)
  return { candidates, expiredCodes: [...expired] }
}

export const game8Source = createCodeSourceAdapter({
  id: 'game8',
  name: 'Game8 Endfield Codes',
  url: 'https://game8.co/games/Arknights-Endfield/archives/571509',
  tier: 'curated',
  extractor: parseGame8Candidates,
  minIntervalMs: 45 * 60 * 1000,
  maxRequestsPerHour: 4,
})
