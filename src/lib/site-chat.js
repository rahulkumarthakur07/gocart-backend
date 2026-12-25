// The tawk.to chat on the landing page. Only the two ids are kept, never a script.
import { AppError } from './http.js'
import { prisma } from './prisma.js'
import { bool, optionalText } from './validate.js'

const ID = 'default'
const findRow = () => prisma.siteChatSettings.findUnique({ where: { id: ID } })

export async function getSiteChat() {
  const row = await findRow()
  return { enabled: Boolean(row?.enabled), propertyId: row?.propertyId ?? '', widgetId: row?.widgetId ?? '' }
}

// What the landing page gets: the two ids, or null while the chat is off.
export async function publicSiteChat() {
  const { enabled, propertyId, widgetId } = await getSiteChat()
  return enabled && propertyId && widgetId ? { propertyId, widgetId } : null
}

export async function saveSiteChat(body) {
  const enabled = bool(body.enabled, 'Enabled')
  const propertyId = optionalText(body.propertyId, 'Property ID', 40) ?? ''
  const widgetId = optionalText(body.widgetId, 'Widget ID', 40) ?? ''
  if (enabled && !(propertyId && widgetId)) throw new AppError(400, 'Enter the property ID and the widget ID to turn on the chat')
  if (propertyId && !/^[a-z0-9]{10,40}$/i.test(propertyId)) throw new AppError(400, 'The property ID has only letters and digits, such as 5f1a2b3c4d5e6f7a8b9c0d1e')
  if (widgetId && !/^[a-z0-9]{3,40}$/i.test(widgetId)) throw new AppError(400, 'The widget ID has only letters and digits, such as default or 1abc2def3')
  const data = { enabled, propertyId, widgetId }
  await prisma.siteChatSettings.upsert({ where: { id: ID }, create: { id: ID, ...data }, update: data })
  return getSiteChat()
}
