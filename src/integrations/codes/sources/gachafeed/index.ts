import { parseFeed } from 'htmlparser2'
import type { CodeCandidate } from '../../../../core/codes/types.js'
import { createCodeSourceAdapter } from '../shared/adapter.js'
import { codeToken, type SourceMetadata } from '../shared/helpers.js'

const page = 'https://gachafeed.moe/endfield/codes/'

function parseGachafeed(text: string, source: SourceMetadata) {
  const channel = parseFeed(text, { xmlMode: true })
  if (channel?.type !== 'rss' || !/endfield/i.test(channel.title ?? '')) {
    throw new Error('Expected the Endfield RSS channel')
  }
  const codes = new Map<string, CodeCandidate>()
  const items = channel.items
  for (const item of items) {
    const guid = item.id?.trim() ?? ''
    const token = codeToken(/^endfield:(.+)$/i.exec(guid)?.[1])
    if (!token || codes.has(token)) continue
    codes.set(token, {
      code: token,
      sourceId: source.id,
      sourceName: source.name,
      sourceUrl: source.url,
      sourceTier: source.tier,
      publishedAt: item.pubDate && Number.isFinite(item.pubDate.getTime()) ? item.pubDate.toISOString() : undefined,
      referenceUrl: page,
    })
  }
  if (items.length && !codes.size) throw new Error('No recognizable Endfield RSS identifiers')
  return { candidates: [...codes.values()] }
}

export const gachafeedSource = createCodeSourceAdapter({
  id: 'gachafeed',
  name: 'Gachafeed',
  url: 'https://gachafeed.moe/endfield/codes.xml',
  accept: 'application/rss+xml, application/xml, text/xml',
  tier: 'curated',
  extractor: parseGachafeed,
  minIntervalMs: 15 * 60 * 1000,
  maxRequestsPerHour: 4,
})
