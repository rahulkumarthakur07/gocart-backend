// Tracked links: what a store shares, who opened it, and which orders came from it.
import { randomInt } from 'node:crypto'
import { daySeries, during, netTotal, startOfDay } from './analytics.js'
import { isLiveStore } from './catalog.js'
import { roundMoney } from './currency.js'
import { prisma } from './prisma.js'
import { siteUrl } from './site-url.js'
import { readVisitorId, worksAt } from './visitors.js'
import { SOLD } from './lists.js'

// An order counts for a link opened at most this long before it.
export const ATTRIBUTION_DAYS = 7

// Without letters and digits that look alike: people type these over from a poster.
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'
const newCode = () => Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')

export async function freeCode(client) {
  let code = newCode()
  while (await client.shareLink.findUnique({ where: { code }, select: { id: true } })) code = newCode()
  return code
}

export const linkInclude = {
  store: { select: { username: true } },
  product: { select: { id: true, name: true, images: true } },
}

const pathOf = ({ kind, productId, store }) => `/b/${store.username}${kind === 'PRODUCT' ? `/products/${productId}` : ''}`

// A phone called CUBOT is not one.
const BOT = /\b(?!cubot)\w*bot\b|crawler|spider|slurp|facebookexternalhit|facebookcatalog|meta-external|whatsapp\/|preview|headless/i
const isAutomatic = (req) =>
  /prefetch|prerender/i.test(`${req.get('purpose') ?? ''} ${req.get('sec-purpose') ?? ''} ${req.get('x-moz') ?? ''}`) || BOT.test(req.get('user-agent') ?? '')

// Somebody opened /l/{code}. Null when it leads nowhere. `counted` is false for the people of
// the store and for bots, which are sent on all the same.
export async function openLink(req, code, visitorId) {
  const link = await prisma.shareLink.findUnique({
    where: { code },
    include: {
      store: { select: { username: true, status: true, isActive: true, trialEndsAt: true } },
      product: { select: { storeId: true, published: true } },
    },
  })
  if (!link?.isActive || !isLiveStore(link.store)) return null
  if (link.kind === 'PRODUCT' && !(link.product?.published && link.product.storeId === link.storeId)) return null

  const counted = !worksAt(req.user, link.storeId) && !isAutomatic(req)
  if (counted) {
    const createdAt = new Date()
    await prisma.shareLinkClick.create({ data: { linkId: link.id, visitorId, createdAt, day: startOfDay(createdAt) } })
  }
  return { path: pathOf(link), storeId: link.storeId, linkId: link.id, counted }
}

// The link each store's order came from, as a Map of store id to link id. The browser says which
// links it remembers. They count if this visitor opened them in time and they still work, so
// anything wrong or old is left out and never stops an order. The links are locked: one that is
// deleted at this moment cannot make the order fail.
export async function linksForOrders(tx, { user, visitorId, shareLinkIds }) {
  const visitor = readVisitorId(visitorId)
  const ids = Array.isArray(shareLinkIds) ? shareLinkIds.filter((id) => typeof id === 'string' && /^\w{1,40}$/.test(id)).slice(0, 100) : []
  if (!visitor || !ids.length) return new Map()
  const since = new Date(Date.now() - ATTRIBUTION_DAYS * 24 * 60 * 60 * 1000)
  const links = await tx.$queryRaw`
    SELECT "id", "storeId" FROM "ShareLink"
    WHERE "id" = ANY(${ids}) AND "isActive" AND EXISTS (
      SELECT 1 FROM "ShareLinkClick"
      WHERE "linkId" = "ShareLink"."id" AND "visitorId" = ${visitor} AND "day" >= ${startOfDay(since)} AND "createdAt" >= ${since})
    ORDER BY "id" FOR KEY SHARE`
  const own = links.filter(({ storeId }) => !worksAt(user, storeId))
  // The browser remembers one link per store. If it names more, the first one counts.
  own.sort((a, b) => ids.indexOf(b.id) - ids.indexOf(a.id))
  return new Map(own.map(({ id, storeId }) => [storeId, id]))
}

// What this viewer may see. Orders need the plan's sales reports, sales are for the owner too.
export const linkFeatures = (plan, owner) => ({
  clicks: plan.shareLinkStats,
  orders: plan.salesReports,
  sales: plan.salesReports && owner,
})

// The columns that count clicks. In a period somebody counts once a day, overall only once.
const NO_CLICKS = { clicks: 0, people: 0, allClicks: 0, allPeople: 0, lastClickedAt: null }

const clicksPerLink = (ids, { from, end }) => prisma.$queryRaw`
  SELECT "linkId",
         COUNT(*) FILTER (WHERE "day" >= ${from} AND "day" < ${end})::int AS "clicks",
         COUNT(DISTINCT ("visitorId", "day")) FILTER (WHERE "day" >= ${from} AND "day" < ${end})::int AS "people",
         COUNT(*)::int AS "allClicks",
         COUNT(DISTINCT "visitorId")::int AS "allPeople",
         MAX("createdAt") AS "lastClickedAt"
  FROM "ShareLinkClick" WHERE "linkId" = ANY(${ids}) GROUP BY "linkId"`

// Somebody who opened two links of the store is one person here.
const clicksOfStore = (storeId, { from, end }) => prisma.$queryRaw`
  SELECT COUNT(*) FILTER (WHERE "day" >= ${from} AND "day" < ${end})::int AS "clicks",
         COUNT(DISTINCT ("visitorId", "day")) FILTER (WHERE "day" >= ${from} AND "day" < ${end})::int AS "people",
         COUNT(*)::int AS "allClicks",
         COUNT(DISTINCT "visitorId")::int AS "allPeople",
         MAX(c."createdAt") AS "lastClickedAt"
  FROM "ShareLinkClick" c JOIN "ShareLink" l ON l."id" = c."linkId" WHERE l."storeId" = ${storeId}`

const attributed = (where, range) => ({ ...where, status: SOLD, createdAt: during(range) })

// Like every sales figure: all orders count, the money only of those in `currency`.
async function ordersPerLink(where, range, currency) {
  const rows = await prisma.order.groupBy({
    by: ['shareLinkId', 'currencyCode'],
    where: attributed(where, range),
    _count: { _all: true },
    _sum: { total: true, refunded: true },
  })
  const links = new Map()
  for (const { shareLinkId, currencyCode, _count, _sum } of rows) {
    const link = links.get(shareLinkId) || { orders: 0, sales: 0, otherCurrencyOrders: 0 }
    link.orders += _count._all
    if (currencyCode === currency.code) link.sales = roundMoney(link.sales + netTotal(_sum), currency.decimalPlaces)
    else link.otherCurrencyOrders += _count._all
    links.set(shareLinkId, link)
  }
  return links
}

const NO_ORDERS = { orders: 0, sales: 0, otherCurrencyOrders: 0 }

// The numbers a viewer sees. What they may not see is null.
function figures(clicks = NO_CLICKS, { orders, sales, otherCurrencyOrders } = NO_ORDERS, features) {
  const shown = (feature, value) => (features[feature] ? value : null)
  return {
    clicks: shown('clicks', clicks.clicks),
    people: shown('clicks', clicks.people),
    orders: shown('orders', orders),
    sales: shown('sales', sales),
    otherCurrencyOrders: shown('sales', otherCurrencyOrders),
    // Orders per 100 people, with one decimal. Null without people.
    conversion: features.clicks && features.orders && clicks.people ? Math.round((orders / clicks.people) * 1000) / 10 : null,
    lastClickedAt: shown('clicks', clicks.lastClickedAt),
    lifetime: shown('clicks', { clicks: clicks.allClicks, people: clicks.allPeople }),
  }
}

export async function serializeLinks(links, { range, currency, features }) {
  const ids = links.map(({ id }) => id)
  const [clicks, orders] = await Promise.all([
    clicksPerLink(ids, range),
    features.orders ? ordersPerLink({ shareLinkId: { in: ids } }, range, currency) : new Map(),
  ])
  const clicksOf = new Map(clicks.map((row) => [row.linkId, row]))
  return links.map(({ id, code, kind, name, note, product, isActive, createdAt, ...link }) => ({
    id,
    code,
    url: siteUrl(`/l/${code}`),
    kind,
    name,
    note,
    product: product && { id: product.id, name: product.name, image: product.images[0] ?? null },
    // Null once the product is gone.
    destination: kind === 'PRODUCT' && !product ? null : pathOf({ kind, ...link }),
    isActive,
    createdAt,
    ...figures(clicksOf.get(id), orders.get(id), features),
  }))
}

// All links of the store together.
export async function storeLinkTotals(storeId, { range, currency, features }) {
  const [[clicks], orders] = await Promise.all([
    clicksOfStore(storeId, range),
    features.orders ? ordersPerLink({ storeId, shareLinkId: { not: null } }, range, currency) : new Map(),
  ])
  const sum = { ...NO_ORDERS }
  for (const link of orders.values()) for (const name of Object.keys(sum)) sum[name] += link[name]
  sum.sales = roundMoney(sum.sales, currency.decimalPlaces)
  return figures(clicks, sum, features)
}

// One row for every day of the period.
export async function linkSeries(linkId, { range, currency, features }) {
  const [clicks, orders] = await Promise.all([
    prisma.$queryRaw`
      SELECT "day", COUNT(*)::int AS "clicks", COUNT(DISTINCT "visitorId")::int AS "people"
      FROM "ShareLinkClick" WHERE "linkId" = ${linkId} AND "day" >= ${range.from} AND "day" < ${range.end}
      GROUP BY "day"`,
    features.orders
      ? prisma.order.findMany({
          where: attributed({ shareLinkId: linkId }, range),
          select: { createdAt: true, total: true, refunded: true, currencyCode: true },
        })
      : [],
  ])
  const clicksOn = new Map(clicks.map((row) => [row.day.toISOString().slice(0, 10), row]))
  return [...daySeries(range, orders, currency).values()].map(({ date, orders, sales }) => ({
    date,
    clicks: features.clicks ? clicksOn.get(date)?.clicks ?? 0 : null,
    people: features.clicks ? clicksOn.get(date)?.people ?? 0 : null,
    orders: features.orders ? orders : null,
    sales: features.sales ? sales : null,
  }))
}
