import { prisma } from './prisma.js'
import { roundMoney } from './currency.js'
import { AppError } from './http.js'
import { integer } from './validate.js'
import { SOLD } from './lists.js'

const DAY = 24 * 60 * 60 * 1000
const MAX_DAYS = 366

// Days are UTC days, like the dates on the charts.
export const startOfDay = (date = new Date()) => new Date(date.toISOString().slice(0, 10))
const addDays = (date, days) => new Date(date.getTime() + days * DAY)
const dayName = (date) => date.toISOString().slice(0, 10)

// `end` is the first moment after the last day, so queries use gte from and lt end.
function period(from, days, previousFrom, previousDays = days) {
  const range = (start, count) => ({
    from: start,
    end: addDays(start, count),
    days: count,
    label: { from: dayName(start), to: dayName(addDays(start, count - 1)) },
  })
  return { ...range(from, days), previous: range(previousFrom, previousDays) }
}

const lastDays = (days, today) => period(addDays(today, 1 - days), days, addDays(today, 1 - 2 * days))

// A week starts on Monday. The current week and month end today, and are compared with the
// same days of the week or month before.
const PRESETS = {
  week(today) {
    const passed = (today.getUTCDay() + 6) % 7
    const monday = addDays(today, -passed)
    return period(monday, passed + 1, addDays(monday, -7))
  },
  '7d': (today) => lastDays(7, today),
  '30d': (today) => lastDays(30, today),
  month(today) {
    const [year, month] = [today.getUTCFullYear(), today.getUTCMonth()]
    const days = today.getUTCDate()
    const daysBefore = new Date(Date.UTC(year, month, 0)).getUTCDate()
    return period(new Date(Date.UTC(year, month, 1)), days, new Date(Date.UTC(year, month - 1, 1)), Math.min(days, daysBefore))
  },
}

function parseDay(value, label) {
  const name = String(value ?? '')
  const day = new Date(`${name}T00:00:00Z`)
  if (!/^2\d{3}-\d{2}-\d{2}$/.test(name) || Number.isNaN(day.getTime()) || dayName(day) !== name) {
    throw new AppError(400, `${label} must be a date`)
  }
  return day
}

// The period a report covers: ?range= with a preset, ?from=&to= with both days included, or
// ?days= up to today. Without any of them it is `fallback`.
export function parsePeriod(query, fallback, today = startOfDay()) {
  if (query.from || query.to) {
    const from = parseDay(query.from, 'Start date')
    const to = parseDay(query.to, 'End date')
    if (to < from) throw new AppError(400, 'The end date cannot be before the start date')
    const days = Math.round((to - from) / DAY) + 1
    if (days > MAX_DAYS) throw new AppError(400, `Choose ${MAX_DAYS} days or fewer`)
    return period(from, days, addDays(from, -days))
  }
  if (query.days) return lastDays(integer(query.days, 'days', { min: 1, max: MAX_DAYS }), today)
  const range = String(query.range || fallback)
  if (!Object.hasOwn(PRESETS, range)) throw new AppError(400, 'Unknown date range')
  return PRESETS[range](today)
}

export const hasPeriod = ({ range, days, from, to }) => Boolean(range || days || from || to)

export const during = ({ from, end }) => ({ gte: from, lt: end })

// What an order, or the sum of several, is worth without what was refunded.
export const netTotal = (order) => (order?.total ?? 0) - (order?.refunded ?? 0)

// Orders and their value in a period, without cancelled ones. Every order is a sale; the
// revenue only adds up those in `currency`.
export async function salesDuring(where, range, currency) {
  const rows = await prisma.order.groupBy({
    by: ['currencyCode'],
    where: { ...where, status: SOLD, createdAt: during(range) },
    _count: { _all: true },
    _sum: { total: true, refunded: true },
  })
  const own = rows.find((row) => row.currencyCode === currency.code)
  const sales = rows.reduce((sum, row) => sum + row._count._all, 0)
  return {
    sales,
    revenue: roundMoney(netTotal(own?._sum), currency.decimalPlaces),
    otherCurrencyOrders: sales - (own?._count._all ?? 0),
  }
}

// The sales of a period next to those of the period before it.
export async function compareSales(where, range, currency) {
  const [now, before] = await Promise.all([
    salesDuring(where, range, currency),
    salesDuring(where, range.previous, currency),
  ])
  return { ...range.label, ...now, previous: { ...range.previous.label, sales: before.sales, revenue: before.revenue } }
}

// Visitors of a store next to its orders. Orders from before visits were first recorded are
// left out of `conversion`: nobody counted the visitors behind them.
export async function storeTraffic(storeId, { from, end }) {
  const [totals, first] = await Promise.all([
    prisma.$queryRaw`
      SELECT COUNT(DISTINCT "visitorId")::int AS "visitors",
             COUNT(DISTINCT "visitorId") FILTER (WHERE "productId" IS NOT NULL)::int AS "productVisitors",
             COUNT("productId")::int AS "productViews"
      FROM "StoreVisit" WHERE "storeId" = ${storeId} AND "day" >= ${from} AND "day" < ${end}`,
    prisma.storeVisit.findFirst({ where: { storeId }, orderBy: { day: 'asc' }, select: { day: true } }),
  ])
  const placed = (since) =>
    prisma.order.count({ where: { storeId, status: SOLD, createdAt: { gte: since, lt: end } } })
  const [orders, trackedOrders] = await Promise.all([
    placed(from),
    first ? placed(first.day > from ? first.day : from) : 0,
  ])
  const [{ visitors, productVisitors, productViews }] = totals
  return {
    visitors,
    productVisitors,
    productViews,
    orders,
    trackedOrders,
    trackedSince: first?.day ?? null,
    // Orders per 100 visitors, with one decimal. Null without visitors.
    conversion: visitors ? Math.round((trackedOrders / visitors) * 1000) / 10 : null,
  }
}

export function visitorsPerDay(storeId, { from, end }) {
  return prisma.$queryRaw`
    SELECT "day", COUNT(DISTINCT "visitorId")::int AS "visitors"
    FROM "StoreVisit" WHERE "storeId" = ${storeId} AND "day" >= ${from} AND "day" < ${end}
    GROUP BY "day"`
}

// One row for every day of the period, so quiet days show as 0. Sales are in `currency`.
export function daySeries({ from, days }, orders, currency) {
  const rows = new Map()
  for (let n = 0; n < days; n += 1) {
    const date = dayName(addDays(from, n))
    rows.set(date, { date, visitors: 0, orders: 0, sales: 0 })
  }
  for (const order of orders) {
    const row = rows.get(dayName(order.createdAt))
    row.orders += 1
    if (order.currencyCode === currency.code) row.sales = roundMoney(row.sales + netTotal(order), currency.decimalPlaces)
  }
  return rows
}
