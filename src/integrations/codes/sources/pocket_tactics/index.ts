import { DomUtils, parseDocument } from 'htmlparser2'
import { all, first, textOf } from '../shared/html.js'
import { createCodeSourceAdapter } from '../shared/adapter.js'
import { buildCodeCandidatesFromSet, codeToken, parseIsoDateOrUndefined, type SourceMetadata } from '../shared/helpers.js'

function parsePocketTacticsCandidates(text: string, source: SourceMetadata) {
  const doc = parseDocument(text)
  const publishedAt = parseIsoDateOrUndefined(
    /updated:\s*([A-Za-z]+\s+\d{1,2},\s+\d{4})/i.exec(text)?.[1],
  )
  const heading = all(doc, 'p, h2, h3').find(el =>
    /^(?:here are the )?(?:new|active) arknights\s*:?\s*endfield codes\b/i.test(textOf(el)),
  )
  const list = heading && DomUtils.nextElementSibling(heading)
  if (list?.name !== 'ul') throw new Error('Pocket Tactics active code section missing')
  const codes = new Set<string>()
  for (const item of all(list, ':scope > li')) {
    const token = codeToken(textOf(first(item, ':scope > strong, :scope > b')))
    if (token && !/\bexpired\b/i.test(textOf(item))) codes.add(token)
  }
  return { candidates: buildCodeCandidatesFromSet(codes, source, publishedAt) }
}

export const pocketTacticsSource = createCodeSourceAdapter({
  id: 'pocket_tactics',
  name: 'Pocket Tactics Endfield Codes',
  url: 'https://www.pockettactics.com/arknights-endfield/codes',
  tier: 'curated',
  extractor: parsePocketTacticsCandidates,
  minIntervalMs: 45 * 60 * 1000,
  maxRequestsPerHour: 4,
})
