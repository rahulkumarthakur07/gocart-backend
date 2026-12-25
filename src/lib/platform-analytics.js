// The figures of the admin dashboard, all counted from the database.
//
// Days are those of REPORT_TIME_ZONE, Nepal unless it says otherwise: an order placed at one in the
// morning in Kathmandu counts for that day. (The dashboards of the stores count UTC days.)
// Money is in the default currency. Orders in another one are counted but cannot be added to it.
// A cancelled order is never a sale. Gross is before refunds, net is after them.
import { Prisma } from '@prisma/client'
import { ACTIONS } from './admin-log.js'
import { hasPeriod, parsePeriod, startOfDay } from './analytics.js'
import { liveStoreWhere, trialWhere } from './catalog.js'
import { getDefaultCurrency, roundMoney } from './currency.js'
import { prisma } from './prisma.js'
import { NOT_SOLD } from './lists.js'

const DAY = 24 * 60 * 60 * 1000
const zone = () => process.env.REPORT_TIME_ZONE || 'Asia/Kathmandu'

// How far the clocks of the zone are ahead of UTC at a moment.
function aheadAt(date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone(), hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(date).map(({ type, value }) => [type, Number(value)]))
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(date.getTime() / 1000) * 1000
}
// The moment a day starts there. `day` is the same day at midnight UTC.
const startThere = (day) => new Date(day.getTime() - aheadAt(new Date(day.getTime() - aheadAt(day))))
const todayThere = () => startOfDay(new Date(Date.now() + aheadAt(new Date())))
const dayName = (date) => date.toISOString().slice(0, 10)

// The period of the request, or of `fallback`, with its edges where the days start there.
export function platformPeriod(query, fallback = '30d') {
  const real = (range) => ({ ...range, days: range.days, from: startThere(range.from), end: startThere(range.end), firstDay: range.from })
  const range = parsePeriod(hasPeriod(query) ? query : {}, fallback, todayThere())
  return { ...real(range), previous: real(range.previous) }
}

const within = ({ from, end }, column = Prisma.sql`o."createdAt"`) => Prisma.sql`${column} >= ${from} AND ${column} < ${end}`
const everything = Prisma.sql`TRUE`
const dayOf = (column) => Prisma.sql`to_char(${column} AT TIME ZONE 'UTC' AT TIME ZONE ${zone()}, 'YYYY-MM-DD')`

async function sales(where, currency) {
  const [row] = await prisma.$queryRaw`
    SELECT COUNT(*)::int AS "orders",
           COALESCE(SUM(o."total") FILTER (WHERE o."currencyCode" = ${currency.code}), 0) AS "gross",
           COALESCE(SUM(o."refunded") FILTER (WHERE o."currencyCode" = ${currency.code}), 0) AS "refunded",
           (COUNT(*) FILTER (WHERE o."currencyCode" <> ${currency.code}))::int AS "otherCurrencyOrders"
    FROM "Order" o WHERE o."status" NOT IN ${NOT_SOLD} AND ${where}`
  const [gross, refunded] = [row.gross, row.refunded].map((sum) => roundMoney(Number(sum), currency.decimalPlaces))
  return { orders: row.orders, gross, refunded, net: roundMoney(gross - refunded, currency.decimalPlaces), otherCurrencyOrders: row.otherCurrencyOrders }
}

// One row for every day, so that quiet days show as 0.
function fillDays({ firstDay, days }, rows, empty) {
  const known = new Map(rows.map(({ date, ...row }) => [date, row]))
  return Array.from({ length: days }, (_, n) => dayName(new Date(firstDay.getTime() + n * DAY))).map((date) => ({ date, ...empty, ...known.get(date) }))
}

async function overview() {
  const [vendors, activeVendors, suspendedVendors, pendingVendors, customers, users, products, byStatus] = await Promise.all([
    prisma.store.count(),
    prisma.store.count({ where: { AND: [liveStoreWhere(), { user: { suspendedAt: null } }] } }),
    // Approved once, and turned off since. Or the owner is kept out.
    prisma.store.count({ where: { OR: [{ status: 'approved', isActive: false }, { user: { suspendedAt: { not: null } } }] } }),
    prisma.store.count({ where: { status: 'pending' } }),
    // Everybody who shops, with an account or without.
    prisma.user.count({ where: { role: 'CUSTOMER', staff: { is: null } } }),
    prisma.user.count({ where: { isGuest: false } }),
    prisma.product.count(),
    prisma.order.groupBy({ by: ['status'], _count: true }),
  ])
  const count = (status) => byStatus.find((row) => row.status === status)?._count ?? 0
  const orders = byStatus.reduce((sum, row) => sum + row._count, 0)
  return {
    vendors, activeVendors, suspendedVendors, pendingVendors, customers, users, products,
    orders, completedOrders: count('DELIVERED'), cancelledOrders: count('CANCELLED'), openOrders: orders - count('DELIVERED') - count('CANCELLED'),
  }
}

// Every store counts once. One whose paid period is over has "expired", whatever its status says:
// it has the limits of the free plan until it is renewed (lib/plans.js). Monthly recurring revenue is
// what the running paid plans cost for their 30 days. One that was cancelled or is only tried out
// will not be paid again, so it is left out.
async function subscriptions(range, currency) {
  const now = new Date()
  const [rows, trials, plans, revenue, periodRevenue] = await Promise.all([
    prisma.subscription.findMany({ select: { status: true, currentPeriodEnd: true, plan: { select: { id: true, price: true } } } }),
    prisma.store.count({ where: trialWhere(true) }),
    prisma.plan.findMany({ select: { id: true, name: true, price: true }, orderBy: { sortOrder: 'asc' } }),
    paidFor({}, currency),
    paidFor({ createdAt: { gte: range.from, lt: range.end } }, currency),
  ])
  const expired = rows.filter((row) => row.currentPeriodEnd && row.currentPeriodEnd <= now)
  const running = rows.filter((row) => !expired.includes(row))
  const paid = running.filter((row) => row.plan.price > 0)
  return {
    total: rows.length,
    active: running.filter((row) => ['active', 'past_due'].includes(row.status)).length,
    free: running.length - paid.length,
    paid: paid.length,
    expired: expired.length,
    trialing: trials + running.filter((row) => row.status === 'trialing').length,
    canceled: running.filter((row) => row.status === 'canceled').length,
    mrr: roundMoney(paid.filter((row) => ['active', 'past_due'].includes(row.status)).reduce((sum, row) => sum + row.plan.price, 0), currency.decimalPlaces),
    revenue,
    periodRevenue,
    plans: plans.map((plan) => ({ ...plan, stores: running.filter((row) => row.plan.id === plan.id).length })),
  }
}

async function paidFor(where, currency) {
  const { _sum } = await prisma.subscriptionPeriod.aggregate({ where: { ...where, currencyCode: currency.code }, _sum: { price: true } })
  return roundMoney(_sum.price ?? 0, currency.decimalPlaces)
}

async function topVendors(range, currency) {
  const rows = await prisma.$queryRaw`
    SELECT s."id", s."name", s."username", s."logo", COUNT(*)::int AS "orders",
           COALESCE(SUM(o."total" - o."refunded") FILTER (WHERE o."currencyCode" = ${currency.code}), 0) AS "sales"
    FROM "Order" o JOIN "Store" s ON s."id" = o."storeId"
    WHERE o."status" NOT IN ${NOT_SOLD} AND ${within(range)}
    GROUP BY s."id" ORDER BY "sales" DESC, "orders" DESC, s."id" LIMIT 5`
  return rows.map((row) => ({ ...row, sales: roundMoney(Number(row.sales), currency.decimalPlaces) }))
}

// What came back for a refund is not counted as sold. Before coupons and delivery.
async function topProducts(range, currency) {
  const rows = await prisma.$queryRaw`
    WITH back AS (
      SELECT ri."orderItemId", SUM(ri."quantity") AS "quantity"
      FROM "OrderReturnItem" ri JOIN "OrderReturn" r ON r."id" = ri."returnId" AND r."status" = 'REFUNDED'
      GROUP BY 1
    )
    SELECT p."id", p."name", p."images"[1] AS "image", s."name" AS "store",
           SUM(i."quantity" - COALESCE(back."quantity", 0))::int AS "units",
           COALESCE(SUM(i."price" * (i."quantity" - COALESCE(back."quantity", 0))) FILTER (WHERE o."currencyCode" = ${currency.code}), 0) AS "sales"
    FROM "OrderItem" i
    JOIN "Order" o ON o."id" = i."orderId"
    JOIN "Product" p ON p."id" = i."productId"
    JOIN "Store" s ON s."id" = p."storeId"
    LEFT JOIN back ON back."orderItemId" = i."id"
    WHERE o."status" NOT IN ${NOT_SOLD} AND ${within(range)}
    GROUP BY p."id", s."name" HAVING SUM(i."quantity" - COALESCE(back."quantity", 0)) > 0
    ORDER BY "units" DESC, "sales" DESC, p."id" LIMIT 5`
  return rows.map((row) => ({ ...row, sales: roundMoney(Number(row.sales), currency.decimalPlaces) }))
}

export async function platformAnalytics(query) {
  const range = platformPeriod(query)
  const currency = await getDefaultCurrency()
  const today = todayThere()
  const since = (preset) => platformPeriod({ range: preset })
  const oneDay = { from: startThere(today), end: startThere(new Date(today.getTime() + DAY)) }

  const [platform, subscription, all, now, before, day, week, month, last30, orderDays, vendorDays, vendorsBefore, vendors, products, newVendors, newSubscriptions, activity] = await Promise.all([
    overview(),
    subscriptions(range, currency),
    sales(everything, currency),
    sales(within(range), currency),
    sales(within(range.previous), currency),
    sales(within(oneDay), currency),
    sales(within(since('week')), currency),
    sales(within(since('month')), currency),
    sales(within(since('30d')), currency),
    prisma.$queryRaw`
      SELECT ${dayOf(Prisma.sql`o."createdAt"`)} AS "date", COUNT(*)::int AS "orders",
             COALESCE(SUM(o."total" - o."refunded") FILTER (WHERE o."currencyCode" = ${currency.code}), 0)::float AS "sales"
      FROM "Order" o WHERE o."status" NOT IN ${NOT_SOLD} AND ${within(range)} GROUP BY 1`,
    prisma.$queryRaw`
      SELECT ${dayOf(Prisma.sql`s."createdAt"`)} AS "date", COUNT(*)::int AS "added"
      FROM "Store" s WHERE ${within(range, Prisma.sql`s."createdAt"`)} GROUP BY 1`,
    prisma.store.count({ where: { createdAt: { lt: range.from } } }),
    topVendors(range, currency),
    topProducts(range, currency),
    prisma.store.findMany({ select: { id: true, name: true, username: true, logo: true, status: true, isActive: true, trialEndsAt: true, createdAt: true, user: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 5 }),
    prisma.subscriptionPeriod.findMany({ select: { id: true, planName: true, price: true, currencyCode: true, isRenewal: true, startsAt: true, endsAt: true, createdAt: true, store: { select: { id: true, name: true } } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 5 }),
    prisma.adminEvent.findMany({ select: { id: true, actor: true, action: true, target: true, detail: true, createdAt: true }, orderBy: { id: 'desc' }, take: 6 }),
  ])

  let total = vendorsBefore
  return {
    timeZone: zone(),
    currency,
    overview: platform,
    subscriptions: subscription,
    sales: { all, today: day, week, month, last30 },
    period: {
      ...range.label, ...now, previous: { ...range.previous.label, ...before },
      series: fillDays(range, orderDays, { orders: 0, sales: 0 }).map((row) => ({ ...row, sales: roundMoney(row.sales, currency.decimalPlaces) })),
      vendorSeries: fillDays(range, vendorDays, { added: 0 }).map((row) => ({ ...row, vendors: (total += row.added) })),
      topVendors: vendors,
      topProducts: products,
    },
    recent: {
      vendors: newVendors,
      subscriptions: newSubscriptions,
      activity: activity.map((row) => ({ ...row, label: ACTIONS[row.action] ?? row.action })),
    },
  }
}
