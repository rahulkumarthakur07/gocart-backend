// What admins allow stores to do with their page, and the log of what happened to it. Vendors
// can read their own limits in GET /api/vendor/site. Only admin routes write any of this.
import { AppError } from './http.js'
import { prisma } from './prisma.js'
import { BLOCKS, MAX_SECTIONS } from './site-blocks.js'
import { CSS_BYTES } from './site-css.js'
import { bool, idList, integer, optionalText } from './validate.js'

const SETTINGS_ID = 'default'
const DEFAULTS = { customization: true, customCss: true, maxSections: MAX_SECTIONS, maxCssBytes: CSS_BYTES, blockedSections: [] }
const OPEN = { customization: true, customCss: true, suspended: false, reason: '' }
const KEEP = 200

export async function siteSettings(client = prisma) {
  const row = await client.siteSettings.findUnique({ where: { id: SETTINGS_ID } })
  return Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [key, row?.[key] ?? value]))
}

// The rules of the platform and of this store together. The stricter one counts.
export async function siteControl(storeId, client = prisma) {
  const settings = await siteSettings(client)
  const own = (await client.storeSiteControl.findUnique({ where: { storeId } })) ?? OPEN
  return {
    customization: settings.customization && own.customization,
    customCss: settings.customCss && own.customCss,
    maxSections: settings.maxSections,
    maxCssBytes: settings.maxCssBytes,
    blockedSections: settings.blockedSections,
    suspended: own.suspended,
    reason: own.reason,
  }
}

// For parsePage.
export const limitsOf = (control, storeId) => ({
  maxSections: control.maxSections, blocked: control.blockedSections, storeId, maxCssBytes: control.maxCssBytes,
})

export async function saveSiteSettings(body) {
  const data = {}
  for (const key of ['customization', 'customCss']) if (body[key] !== undefined) data[key] = bool(body[key], 'The switch')
  if (body.maxSections !== undefined) data.maxSections = integer(body.maxSections, 'Sections', { min: 5, max: 40 })
  if (body.maxCssBytes !== undefined) data.maxCssBytes = integer(body.maxCssBytes, 'CSS size', { min: 1000, max: 50_000 })
  if (body.blockedSections !== undefined) {
    data.blockedSections = idList(body.blockedSections, 'Sections')
    const wrong = data.blockedSections.find((type) => !Object.hasOwn(BLOCKS, type) || BLOCKS[type].always)
    if (wrong) throw new AppError(400, `${wrong.slice(0, 40)} cannot be turned off`)
  }
  await prisma.siteSettings.upsert({ where: { id: SETTINGS_ID }, create: { id: SETTINGS_ID, ...data }, update: data })
  return siteSettings()
}

export async function saveStoreControl(storeId, body, actor) {
  if (!(await prisma.store.count({ where: { id: storeId } }))) throw new AppError(404, 'Store not found')
  const data = {}
  for (const key of ['customization', 'customCss', 'suspended']) if (body[key] !== undefined) data[key] = bool(body[key], 'The switch')
  if (body.reason !== undefined) data.reason = optionalText(body.reason, 'Reason', 300) ?? ''
  const before = (await prisma.storeSiteControl.findUnique({ where: { storeId } })) ?? OPEN
  await prisma.storeSiteControl.upsert({ where: { storeId }, create: { storeId, ...data }, update: data })
  const names = { customization: 'Design', customCss: 'Custom CSS', suspended: 'Suspended' }
  const changes = Object.keys(names).filter((key) => data[key] !== undefined && data[key] !== before[key]).map((key) => `${names[key]}: ${data[key] ? 'on' : 'off'}`)
  if (changes.length) await logSite(prisma, storeId, 'control', actor, [changes.join(', '), data.reason].filter(Boolean).join('. '))
}

// kind: published, reverted, unpublished, changed, refused or control. Inside a transaction the
// line is only there if the change is.
export async function logSite(client, storeId, kind, actor, detail = '') {
  await client.storeSiteEvent.create({ data: { storeId, kind, actor, detail: detail.slice(0, 300) } })
  // Saves and refusals can come in any number, so only the newest stay. The rest is kept.
  if (!['changed', 'refused'].includes(kind) || Math.random() > 0.05) return
  const oldest = await client.storeSiteEvent.findFirst({ where: { storeId, kind }, orderBy: { id: 'desc' }, skip: KEEP, select: { id: true } })
  if (oldest) await client.storeSiteEvent.deleteMany({ where: { storeId, kind, id: { lte: oldest.id } } })
}

// Runs a change. One that was refused because it tried something forbidden is logged, outside
// the transaction that was undone.
export async function watched(storeId, actor, run) {
  try {
    return await run()
  } catch (error) {
    if (error?.violation) await logSite(prisma, storeId, 'refused', actor, error.message).catch((failed) => console.error('A refusal could not be logged:', failed.message))
    throw error
  }
}
