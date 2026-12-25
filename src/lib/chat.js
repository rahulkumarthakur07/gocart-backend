// WhatsApp, tawk.to and Google Analytics on a store's own pages. Only the few values below are kept, never the
// script a store pastes: the storefront builds the link and the widget from them.
import { prisma } from './prisma.js'
import { AppError } from './http.js'
import { accessForStore, assertIntegrationAllowed, getIntegration, serializeIntegration } from './integrations.js'
import { optionalText, text } from './validate.js'

const parsers = {
  whatsapp(body) {
    const number = text(body.number, 'WhatsApp number', 40)
    const digits = number.replace(/\D/g, '')
    if (!/^\+[1-9]/.test(number) || digits.length < 8 || digits.length > 15) {
      throw new AppError(400, 'Enter the WhatsApp number with its country code')
    }
    return { number, message: optionalText(body.message, 'Message', 500) ?? '' }
  },
  // The chat link, or the whole widget code, from tawk.to. Both contain "property/widget".
  tawk(body) {
    const [, propertyId, widgetId] = text(body.code, 'tawk.to code', 5000).match(/tawk\.to\/(?:chat\/)?([a-z0-9]{10,40})\/([a-z0-9]{3,40})/i) || []
    if (!propertyId) throw new AppError(400, 'Paste the direct chat link or the widget code from tawk.to')
    return { propertyId, widgetId }
  },
  ga4(body) {
    const measurementId = text(body.measurementId, 'Measurement ID', 30).toUpperCase()
    if (!/^G-[A-Z0-9]{6,15}$/.test(measurementId)) throw new AppError(400, 'Enter the Measurement ID, such as G-AB12CD34EF. It is under Admin, Data streams in Google Analytics.')
    return { measurementId }
  },
}

function assertKnown(key) {
  if (!Object.hasOwn(parsers, key)) throw new AppError(404, 'Integration not found')
}

const show = (key, row, store) => {
  const settings = row?.settings ?? {}
  return {
    enabled: Boolean(row?.enabled),
    ...(key === 'ga4' ? { measurementId: settings.measurementId ?? '' } : key === 'whatsapp'
      // The store's own phone number is a good first guess.
      ? { number: settings.number ?? (/^\+[1-9]/.test(store.contact) ? store.contact : ''), message: settings.message ?? `Hi ${store.name}, I have a question.` }
      : { code: settings.propertyId ? `https://tawk.to/chat/${settings.propertyId}/${settings.widgetId}` : '' }),
  }
}

export async function getChatSettings(store, key) {
  assertKnown(key)
  await assertIntegrationAllowed(store.id, key)
  return show(key, await prisma.storeIntegration.findUnique({ where: { storeId_key: { storeId: store.id, key } } }), store)
}

export async function saveChatSettings(store, key, body) {
  assertKnown(key)
  await assertIntegrationAllowed(store.id, key)
  const enabled = body.enabled === true
  // It can be turned off without filling anything in.
  const filled = { whatsapp: body.number, tawk: body.code, ga4: body.measurementId }[key]
  const settings = enabled || filled ? parsers[key](body) : {}
  const data = { enabled, settings }
  const row = await prisma.storeIntegration.upsert({
    where: { storeId_key: { storeId: store.id, key } },
    create: { storeId: store.id, key, ...data },
    update: data,
  })
  return show(key, row, store)
}

// What the store's pages show: { whatsapp, tawk }, each null unless it is on and still allowed.
export async function publicChat(storeId) {
  const chat = { whatsapp: null, tawk: null }
  const rows = await prisma.storeIntegration.findMany({ where: { storeId, enabled: true, key: { in: Object.keys(chat) } } })
  if (!rows.length) return chat
  const access = await accessForStore(storeId)
  for (const { key, settings } of rows) {
    if (serializeIntegration(getIntegration(key), access).allowed) chat[key] = settings
  }
  return chat
}

// { storeId: measurementId } for the stores of a cart or an order. A Measurement ID is no secret: it is
// in the code of every page that uses it. Each store only ever gets events about its own products.
export async function publicAnalytics(storeIds) {
  const rows = await prisma.storeIntegration.findMany({ where: { storeId: { in: storeIds }, enabled: true, key: 'ga4' } })
  const known = await Promise.all(rows.map(async ({ storeId, settings }) => {
    const { allowed } = serializeIntegration(getIntegration('ga4'), await accessForStore(storeId))
    return allowed && settings.measurementId ? [storeId, settings.measurementId] : null
  }))
  return Object.fromEntries(known.filter(Boolean))
}
