import { Prisma } from '@prisma/client'
import { prisma } from './prisma.js'

// The dashboard tables. With ?page= a list route answers with one page:
//   { items, total, page, pageCount, ...extra }
// and reads ?pageSize=, ?q= (search), ?sort= and ?dir=, ?after= and ?before= (dates), and the
// filters it names. Without ?page= it answers with everything, as storefronts from before
// paging expect.
const PAGE_SIZE = 10
const MAX_PAGE_SIZE = 100

export const isPaged = (query) => query.page !== undefined

// The text to look for in a string column.
export const has = (q) => ({ contains: q, mode: 'insensitive' })

const whole = (value, fallback, max) => {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? Math.min(number, max) : fallback
}

const moment = (value) => {
  const date = new Date(String(value))
  return Number.isNaN(date.getTime()) ? undefined : date
}

// What a table asks for. An unknown sort falls back to `sort`, which is [name, direction].
export function readList(query, sorts, sort) {
  const known = Object.hasOwn(sorts, String(query.sort))
  return {
    page: whole(query.page, 1, 1_000_000),
    pageSize: whole(query.pageSize, PAGE_SIZE, MAX_PAGE_SIZE),
    q: typeof query.q === 'string' ? query.q.trim().slice(0, 100) : '',
    sort: known ? String(query.sort) : sort[0],
    dir: known ? (query.dir === 'desc' ? 'desc' : 'asc') : sort[1],
  }
}

// load({ skip, take }) returns { rows, total }. A page past the end shows the last one.
export async function onePage({ page, pageSize }, load) {
  let { rows, total } = await load({ skip: (page - 1) * pageSize, take: pageSize })
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  if (page > pageCount) {
    page = pageCount
    ;({ rows, total } = await load({ skip: (page - 1) * pageSize, take: pageSize }))
  }
  return { rows, total, page, pageCount }
}

// model, args     what to read (args: include or select)
// where           always applies: it is what the user may see
// search(q)       the columns to search, as a list for OR
// filters         { name: (value) => where, or undefined to ignore the value }
// dates           the column that ?after= and ?before= look at
// sorts, sort     { name: (dir) => orderBy }, and the default [name, direction]
// id              the unique column. Rows that sort equal follow it, so none is on two pages
// map(rows)       turns the rows into the answer
// extra()         more for the answer to a page, such as counts
// all(items)      the answer without ?page=
// loadList returns the answer, for the AI tools. sendList sends it.
export const sendList = async (req, res, spec) => res.json(await loadList(req.query, spec))

export async function loadList(query, { model, args, where = {}, search, filters = {}, dates, sorts, sort, id = 'id', map = (rows) => rows, extra, all = (items) => items }) {
  const asked = readList(isPaged(query) ? query : {}, sorts, sort)
  const orderBy = [sorts[asked.sort](asked.dir), { [id]: asked.dir }].flat()

  if (!isPaged(query)) {
    return all(await map(await prisma[model].findMany({ ...args, where, orderBy })))
  }

  const wanted = [where]
  if (asked.q) wanted.push({ OR: search(asked.q) })
  for (const [name, filter] of Object.entries(filters)) {
    const match = query[name] && filter(String(query[name]))
    if (match) wanted.push(match)
  }
  const [after, before] = [query.after, query.before].map((value) => value && moment(value))
  if (dates && (after || before)) wanted.push({ [dates]: { ...(after && { gte: after }), ...(before && { lt: before }) } })

  const [{ rows, ...paging }, more] = await Promise.all([
    onePage(asked, async (part) => {
      const [rows, total] = await Promise.all([
        prisma[model].findMany({ ...args, where: { AND: wanted }, orderBy, ...part }),
        prisma[model].count({ where: { AND: wanted } }),
      ])
      return { rows, total }
    }),
    extra?.(),
  ])
  return { items: await map(rows), ...paging, ...more }
}

// Filters that several tables share.
export const oneOf = (values, match) => (value) => (values.includes(value) ? match(value) : undefined)
export const yesNo = (yes, no) => (value) => ({ yes, no })[value]

// The steps of an order. It only moves forward, and may skip steps.
export const ORDER_FLOW = ['ORDER_PLACED', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DISPATCH', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED']
export const ORDER_STATUSES = ['AWAITING_PAYMENT', ...ORDER_FLOW, 'CANCELLED']
// What counts as sold, as a filter and in SQL. An order that waits for its online payment may never
// become one.
export const SOLD = { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] }
export const NOT_SOLD = Prisma.sql`('CANCELLED', 'AWAITING_PAYMENT')`
// A store can cancel until the parcel is on its way. From then on there is tracking.
export const CANCELLABLE = ORDER_FLOW.slice(0, ORDER_FLOW.indexOf('SHIPPED'))
export const ON_THE_WAY = ORDER_FLOW.slice(ORDER_FLOW.indexOf('SHIPPED'))
// One status, or several with commas between them.
export const byStatus = (value) => {
  const statuses = value.split(',').filter((status) => ORDER_STATUSES.includes(status))
  return statuses.length ? { status: { in: statuses } } : undefined
}

export const byStock = (value) => {
  const { lowStockThreshold } = prisma.product.fields
  return {
    out: { quantity: 0 },
    low: { quantity: { gt: 0, lte: lowStockThreshold } },
    in: { quantity: { gt: lowStockThreshold }, NOT: { quantity: 0 } },
  }[value]
}

export const byPayment = oneOf(['COD', 'STRIPE', 'ESEWA', 'KHALTI', 'FONEPAY'], (paymentMethod) => ({ paymentMethod }))
export const byOfferType = oneOf(['PERCENT', 'FIXED'], (type) => ({ type }))
export const byRating = oneOf(['1', '2', '3', '4', '5'], (value) => ({ rating: Number(value) }))

// The same words as offerStatus() in the frontend.
export const byOfferStatus = (value) => {
  const now = new Date()
  const { maxUses } = prisma.offer.fields
  const running = { isActive: true, startsAt: { lte: now }, endsAt: { gt: now } }
  return {
    active: { ...running, OR: [{ maxUses: null }, { usedCount: { lt: maxUses } }] },
    used: { ...running, usedCount: { gte: maxUses } },
    scheduled: { isActive: true, startsAt: { gt: now }, endsAt: { gt: now } },
    paused: { isActive: false, endsAt: { gt: now } },
    ended: { endsAt: { lte: now } },
  }[value]
}
