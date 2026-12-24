// The document an AI app reads before it changes a store page. The catalog comes from
// BLOCKS, so a new section or field shows up here without a second list.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { BLOCKS, THEMES } from '../site-blocks.js'
import { DESIGN, PRESETS, SECTION_STYLE } from '../site-design.js'
import { HOVER_STYLES, ICONS, LINK_SITES, NODES, NODE_STYLE, PAGE_COLORS } from '../site-nodes.js'
import { STARTERS } from '../site-starters.js'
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
  ...(field.units && { units: field.units }),
  ...(['number', 'range'].includes(field.kind) && { min: field.min, max: field.max }),
})
// On a page with a theme only some fields can be changed.
const fieldsOf = (fields, theme) => Object.fromEntries(Object.entries(fields).filter(([, field]) => !theme || field.themes).map(([key, field]) => [key, fieldOf(field)]))

const sectionOf = (type, block) => ({
  type,
  label: block.label,
  ...(block.theme && { theme: block.theme }),
  ...(block.once && { once: true }),
  ...(block.hint && { hint: block.hint }),
  fields: Object.fromEntries(Object.entries(block.fields).map(([key, field]) => [key, fieldOf(field)])),
})

// The elements of a free section, short: an app reads this before every change.
const short = (field) => field.kind === 'choice' ? Object.keys(field.options).join(' | ')
  : field.kind === 'number' ? `${field.min} to ${field.max}`
    : field.kind === 'size' ? `like 320${field.units[0]}, in ${field.units.join(' or ')}` : field.kind === 'text' ? `text, up to ${field.max}` : field.kind
const freeGuide = () => ({
  elements: Object.fromEntries(Object.entries(NODES).map(([type, node]) => [type, {
    label: node.label, ...(node.hint && { hint: node.hint }), ...(node.holds && { children: true }), ...(node.in && { onlyInside: node.in }),
    props: Object.fromEntries(Object.entries(node.props).map(([key, field]) => [key, short(field)])),
  }])),
  style: Object.assign({}, ...Object.values(NODE_STYLE).map(({ fields }) => Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.kind === 'color' ? 'color' : short(field)])))),
  hoverStyle: HOVER_STYLES,
  colors: `#rrggbb, #rrggbbaa, or by name: ${PAGE_COLORS.map((name) => `$${name}`).join(' ')} and $ with a name from tokens`,
  icons: ICONS,
  linkSites: LINK_SITES,
  example: STARTERS.electro.page,
  styles: Object.fromEntries(Object.entries(STARTERS).map(([id, { label, text }]) => [id, `${label}. ${text}`])),
})

export async function pageGuide(storeId) {
  const site = await siteState(storeId)
  const theme = site.draft?.page.theme ?? null
  const sections = Object.entries(BLOCKS)
    .filter(([type, block]) => (block.theme ?? null) === theme && !site.control.blockedSections.includes(type))
    .map(([type, block]) => sectionOf(type, block))
  return {
    document: DOC,
    send: 'JSON page data. Yetiwize draws it with its own React components. Do not send React, JSX or HTML. CSS only through update_template_design.',
    theme,
    themes: THEMES,
    look: { background: '#rrggbb', text: '#rrggbb', accent: '#rrggbb' },
    design: Object.assign({}, ...Object.values(DESIGN).map(({ fields }) => fieldsOf(fields, theme))),
    sectionStyle: fieldsOf(SECTION_STYLE, theme),
    ...(!theme && { examples: PRESETS }),
    ...(!theme && !site.control.blockedSections.includes('free') && { free: freeGuide() }),
    limits: { sections: site.control.maxSections, cssBytes: site.control.customCss ? site.control.maxCssBytes : 0, canChangeDesign: site.control.customization && !site.control.suspended },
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
