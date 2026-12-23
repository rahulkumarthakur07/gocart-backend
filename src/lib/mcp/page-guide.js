// The document an AI app reads before it changes a store page. The catalog comes from
// BLOCKS, so a new section or field shows up here without a second list.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { BLOCKS, THEMES } from '../site-blocks.js'
import { siteState } from '../sites.js'

const DOC = readFileSync(path.join(import.meta.dirname, '../../../docs/mcp-page.md'), 'utf8')

const fieldOf = (field) => ({
  kind: field.kind,
  label: field.label,
  ...(field.max && { max: field.max }),
  ...(field.options && { choices: Object.keys(field.options) }),
  ...(field.layout && { layout: true }),
  ...(field.fallback && { emptyShows: field.fallback }),
  ...(field.hint && { hint: field.hint }),
})

const sectionOf = (type, block) => ({
  type,
  label: block.label,
  ...(block.theme && { theme: block.theme }),
  ...(block.once && { once: true }),
  ...(block.hint && { hint: block.hint }),
  fields: Object.fromEntries(Object.entries(block.fields).map(([key, field]) => [key, fieldOf(field)])),
})

export async function pageGuide(storeId) {
  const site = await siteState(storeId)
  const theme = site.draft?.page.theme ?? null
  const sections = Object.entries(BLOCKS)
    .filter(([, block]) => (block.theme ?? null) === theme)
    .map(([type, block]) => sectionOf(type, block))
  return {
    document: DOC,
    send: 'JSON page data. Yetiwize draws it with its own React components. Do not send React, JSX, HTML or CSS.',
    theme,
    themes: THEMES,
    look: { background: '#rrggbb', text: '#rrggbb', accent: '#rrggbb' },
    sections,
    current: site.draft && {
      name: site.name,
      basedOn: site.draft.basedOn,
      page: site.draft.page,
      live: site.live,
      publishAsk: site.publishAsk,
      versions: site.versions.map(({ number, live, note, publishedBy, createdAt }) => ({ number, live, note, publishedBy, createdAt })),
    },
    publish: 'publish_template only asks. The owner presses Yes or No on Template. You cannot unpublish or switch versions.',
  }
}
