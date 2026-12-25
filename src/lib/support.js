// Support tickets: a store asks, and the admins of the marketplace answer. Every message belongs to a
// ticket, and every ticket to a store. The vendor routes look for a ticket with the store of whoever
// is signed in, so one store never finds the ticket of another.
import { getContact } from './contact.js'
import { AppError } from './http.js'
import { countTry } from './limits.js'
import { has, oneOf } from './lists.js'
import { smsAdmin } from './sms-news.js'
import { escapeHtml, getSmtpRecord, sendMail } from './mail.js'
import { prisma } from './prisma.js'
import { siteUrl } from './site-url.js'
import { imageList, optionalText, text } from './validate.js'

export const CATEGORIES = {
  ACCOUNT: 'Account Issues',
  ORDERS: 'Orders & Sales',
  PRODUCTS: 'Products',
  PAYMENTS: 'Payments & Withdrawals',
  BILLING: 'Subscription & Billing',
  TECHNICAL: 'Technical Issues',
  OTHER: 'Other',
}
export const STATUSES = { OPEN: 'Open', IN_PROGRESS: 'In Progress', WAITING_FOR_VENDOR: 'Waiting for Vendor', RESOLVED: 'Resolved', CLOSED: 'Closed' }
const DONE = ['RESOLVED', 'CLOSED']
const MAX_BODY = 5000

const messageSelect = { id: true, author: true, fromSupport: true, body: true, images: true, event: true, createdAt: true }
const rowSelect = { id: true, number: true, subject: true, category: true, status: true, unreadByStore: true, unreadByAdmin: true, createdAt: true, updatedAt: true }
const adminSelect = {
  ...rowSelect,
  store: { select: { id: true, name: true, username: true, logo: true, email: true, contact: true, user: { select: { name: true, email: true } } } },
  assignedTo: { select: { id: true, name: true } },
}
const names = { categories: CATEGORIES, statuses: STATUSES }

const forStore = ({ unreadByStore, unreadByAdmin, ...ticket }) => ({ ...ticket, unread: unreadByStore })
const forAdmin = ({ unreadByStore, unreadByAdmin, ...ticket }) => ({ ...ticket, unread: unreadByAdmin })

// ---- The lists. For loadList, see lists.js.

const list = {
  model: 'supportTicket',
  filters: {
    status: oneOf(['ACTIVE', ...Object.keys(STATUSES)], (status) => ({ status: status === 'ACTIVE' ? { notIn: DONE } : status })),
    category: oneOf(Object.keys(CATEGORIES), (category) => ({ category })),
  },
  dates: 'createdAt',
  sorts: {
    updated: (dir) => ({ updatedAt: dir }),
    created: (dir) => ({ createdAt: dir }),
    number: (dir) => ({ number: dir }),
    subject: (dir) => ({ subject: dir }),
    status: (dir) => ({ status: dir }),
  },
  sort: ['updated', 'desc'],
}
const byWords = (q) => {
  const number = Number(q.replace(/^#/, ''))
  return [{ subject: has(q) }, { messages: { some: { body: has(q) } } }, ...(Number.isInteger(number) && number > 0 && number < 2 ** 31 ? [{ number }] : [])]
}
const countByStatus = async (where) => Object.fromEntries((await prisma.supportTicket.groupBy({ by: ['status'], where, _count: true })).map((row) => [row.status, row._count]))

export const storeTickets = (storeId) => ({
  ...list,
  args: { select: rowSelect },
  where: { storeId },
  search: byWords,
  map: (rows) => rows.map(forStore),
  extra: async () => ({ ...names, counts: await countByStatus({ storeId }) }),
})

export const adminTickets = (adminId) => ({
  ...list,
  args: { select: adminSelect },
  search: (q) => [...byWords(q), { store: { name: has(q) } }, { store: { email: has(q) } }, { store: { user: { name: has(q) } } }],
  filters: {
    ...list.filters,
    assigned: (value) => ({ assignedToId: { me: adminId, nobody: null }[value] === undefined ? value : { me: adminId, nobody: null }[value] }),
  },
  sorts: { ...list.sorts, store: (dir) => ({ store: { name: dir } }) },
  map: (rows) => rows.map(forAdmin),
  extra: async () => ({ ...names, counts: await countByStatus(), staff: await supportStaff() }),
})

// Admins are the people who answer.
const supportStaff = () => prisma.user.findMany({ where: { role: 'ADMIN', suspendedAt: null }, select: { id: true, name: true }, orderBy: { name: 'asc' } })

export const unreadForStore = (storeId) => prisma.supportTicket.count({ where: { storeId, unreadByStore: true } })
export const unreadForAdmin = () => prisma.supportTicket.count({ where: { unreadByAdmin: true } })

// ---- One ticket. where: { id }, for a store with its storeId.

export async function readTicket(where, side, { markRead = true } = {}) {
  const ticket = await prisma.supportTicket.findFirst({ where, select: { ...(side === 'admin' ? adminSelect : rowSelect), messages: { select: messageSelect, orderBy: { id: 'asc' } } } })
  if (!ticket) throw new AppError(404, 'Ticket not found')
  if (markRead) await prisma.supportTicket.updateMany({ where: { id: ticket.id }, data: side === 'admin' ? { unreadByAdmin: false } : { unreadByStore: false } })
  return { ...(side === 'admin' ? forAdmin(ticket) : forStore(ticket)), ...names, ...(side === 'admin' && { staff: await supportStaff() }) }
}

// Pictures that this person, or somebody of their store, has uploaded. Nobody else's can be named.
async function attachments(value, { userId, storeId }) {
  const images = [...new Set(imageList(value ?? [], 'A message'))]
  if (!images.length) return images
  const mine = await prisma.upload.count({ where: { url: { in: images }, OR: [{ userId }, ...(storeId ? [{ storeId }] : [])] } })
  if (mine !== images.length) throw new AppError(400, 'Upload the pictures again')
  return images
}

async function messageOf(body, owner) {
  const images = await attachments(body.images, owner)
  const words = images.length ? optionalText(body.message, 'Message', MAX_BODY) ?? '' : text(body.message, 'Message', MAX_BODY)
  return { body: words, images }
}

export async function openTicket({ store, user }, body) {
  const subject = text(body.subject, 'Subject', 150)
  const category = String(body.category ?? '')
  if (!Object.hasOwn(CATEGORIES, category)) throw new AppError(400, 'Choose a category from the list')
  text(body.message, 'Description', MAX_BODY)
  const message = await messageOf(body, { userId: user.id, storeId: store.id })
  await countTry(['ticket', store.id], 10, 60)
  const { id } = await prisma.supportTicket.create({
    data: { storeId: store.id, openedById: user.id, subject, category, messages: { create: { ...message, authorId: user.id, author: user.name, fromSupport: false } } },
  })
  mailAdmins(id, 'New support ticket', message.body)
  smsAdmin('admin_ticket', id, `${store.name} has opened a support ticket: ${subject}`)
  return readTicket({ id, storeId: store.id }, 'store')
}

// Changes a ticket while it is locked, so a reply and a change of status at once are both kept.
const change = (where, fn) => prisma.$transaction(async (tx) => {
  const found = await tx.supportTicket.findFirst({ where, select: { id: true } })
  if (!found) throw new AppError(404, 'Ticket not found')
  await tx.$queryRaw`SELECT "id" FROM "SupportTicket" WHERE "id" = ${found.id} FOR UPDATE`
  const ticket = await tx.supportTicket.findUniqueOrThrow({ where: { id: found.id } })
  const data = await fn(ticket, tx)
  if (data) await tx.supportTicket.update({ where: { id: ticket.id }, data: { ...data, updatedAt: new Date() } })
  return ticket
})
const noteStatus = (tx, ticket, user, fromSupport, status) =>
  tx.supportMessage.create({ data: { ticketId: ticket.id, authorId: user.id, author: user.name, fromSupport, event: status } })

export async function replyAsStore({ store, user }, id, body) {
  const message = await messageOf(body, { userId: user.id, storeId: store.id })
  await countTry(['ticket-reply', store.id], 60, 60)
  await change({ id, storeId: store.id }, async (ticket, tx) => {
    if (ticket.status === 'CLOSED') throw new AppError(409, 'This ticket is closed. Open a new one.')
    await tx.supportMessage.create({ data: { ...message, ticketId: id, authorId: user.id, author: user.name, fromSupport: false } })
    // It is up to support again.
    const status = ['WAITING_FOR_VENDOR', 'RESOLVED'].includes(ticket.status) ? 'OPEN' : ticket.status
    if (status !== ticket.status) await noteStatus(tx, ticket, user, false, status)
    return { status, unreadByAdmin: true }
  })
  mailAdmins(id, 'New reply', message.body)
  return readTicket({ id, storeId: store.id }, 'store')
}

// body: { message, images?, status? }. Without a status the ticket waits for the vendor.
export async function replyAsSupport(user, id, body) {
  const message = await messageOf(body, { userId: user.id })
  const status = body.status === undefined ? 'WAITING_FOR_VENDOR' : knownStatus(body.status)
  await change({ id }, async (ticket, tx) => {
    await tx.supportMessage.create({ data: { ...message, ticketId: id, authorId: user.id, author: user.name, fromSupport: true } })
    if (status !== ticket.status) await noteStatus(tx, ticket, user, true, status)
    // Whoever answers first looks after it.
    return { status, unreadByStore: true, unreadByAdmin: false, assignedToId: ticket.assignedToId ?? user.id }
  })
  mailStore(id, message.body)
  return readTicket({ id }, 'admin')
}

function knownStatus(value) {
  if (!Object.hasOwn(STATUSES, String(value))) throw new AppError(400, 'Choose a status from the list')
  return String(value)
}

// { status?, assignedToId? }. assignedToId null is for nobody. Returns what changed, for the log.
export async function changeTicket(user, id, body) {
  const status = body.status === undefined ? undefined : knownStatus(body.status)
  let assignee
  if (body.assignedToId) {
    assignee = await prisma.user.findFirst({ where: { id: String(body.assignedToId), role: 'ADMIN', suspendedAt: null }, select: { id: true, name: true } })
    if (!assignee) throw new AppError(400, 'Choose an admin from the list')
  }
  const changed = []
  const { number } = await change({ id }, async (ticket, tx) => {
    const data = {}
    if (status && status !== ticket.status) {
      Object.assign(data, { status, unreadByStore: true })
      await noteStatus(tx, ticket, user, true, status)
      changed.push(STATUSES[status])
    }
    if (body.assignedToId !== undefined && (assignee?.id ?? null) !== ticket.assignedToId) {
      data.assignedToId = assignee?.id ?? null
      changed.push(assignee ? `Assigned to ${assignee.name}` : 'Assigned to nobody')
    }
    return changed.length ? data : null
  })
  return { number, changed, ticket: await readTicket({ id }, 'admin') }
}

// ---- Mail. Sent after the answer, from the platform. The dashboards show the same without it.

async function mail(to, ticket, intro, words, path) {
  const settings = await getSmtpRecord()
  const people = [...new Set(to.filter(Boolean))]
  if (!settings?.enabled || !people.length) return
  const link = siteUrl(path)
  const quote = words.length > 600 ? `${words.slice(0, 600)}…` : words || 'A picture was added.'
  await Promise.allSettled(people.map((address) => sendMail({
    to: address,
    settings,
    subject: `[#${ticket.number}] ${ticket.subject.replace(/\s+/g, ' ')}`,
    text: `${intro}\n\n${quote}\n\nOpen the ticket: ${link}`,
    html: `
      <div style="font-family: Outfit, Arial, sans-serif; color: #334155; max-width: 520px;">
        <p>${escapeHtml(intro)}</p>
        <p style="white-space: pre-wrap; border-left: 3px solid #e2e8f0; padding-left: 12px;">${escapeHtml(quote)}</p>
        <p><a href="${escapeHtml(link)}" style="display: inline-block; background: #1e293b; color: #ffffff; padding: 10px 20px; border-radius: 8px; text-decoration: none;">Open the ticket</a></p>
      </div>`,
  })))
}
const later = (promise) => promise.catch((error) => console.error('[Yetiwize support mail]', error.message))
const mailInfo = (id) => prisma.supportTicket.findUniqueOrThrow({ where: { id }, include: { store: { select: { name: true, email: true, user: { select: { email: true } } } }, assignedTo: { select: { email: true } } } })

// To whoever looks after the ticket, else to the support address of the marketplace, else to every admin.
function mailAdmins(id, what, words) {
  later((async () => {
    const ticket = await mailInfo(id)
    const { email } = await getContact()
    const to = ticket.assignedTo ? [ticket.assignedTo.email]
      : email ? [email]
        : (await prisma.user.findMany({ where: { role: 'ADMIN', suspendedAt: null }, select: { email: true } })).map((admin) => admin.email)
    await mail(to, ticket, `${what} from ${ticket.store.name}`, words, `/admin/support?open=${id}`)
  })())
}

function mailStore(id, words) {
  later((async () => {
    const ticket = await mailInfo(id)
    await mail([ticket.store.email || ticket.store.user.email], ticket, 'Yetiwize support answered your ticket', words, `/store/support?open=${id}`)
  })())
}
