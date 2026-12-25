import { Prisma } from '@prisma/client'
import { roundMoney } from './currency.js'
import { isPaged, onePage, readList, NOT_SOLD } from './lists.js'
import { contactEmail } from './walkin.js'
import { prisma } from './prisma.js'

const sorts = {
  name: Prisma.sql`LOWER(u."name")`,
  orders: Prisma.sql`COALESCE(t."orders", 0)`,
  spent: Prisma.sql`COALESCE(t."spent", 0)`,
  lastOrder: Prisma.sql`t."lastOrderAt"`,
}

const filters = {
  recent: Prisma.sql`t."lastOrderAt" >= (NOW() AT TIME ZONE 'UTC') - INTERVAL '30 days'`,
  repeat: Prisma.sql`t."orders" > 1`,
  high: Prisma.sql`t."spent" > (SELECT AVG("spent") FROM totals)`,
  ordered: Prisma.sql`t."userId" IS NOT NULL`,
  none: Prisma.sql`t."userId" IS NULL`,
}

// Customers with what they ordered, spent and when. With a store: everyone who ordered there,
// and those orders only. Without: every shopper, and all orders. Cancelled orders are counted
// but add no spend, and spend only covers orders in `currency`.
// With ?page= the answer is one page (see lists.js), else everyone.
export async function listCustomers(query, { storeId, currency, sort }) {
  const asked = readList(isPaged(query) ? query : {}, sorts, sort)
  const wanted = [storeId ? Prisma.sql`t."userId" IS NOT NULL` : Prisma.sql`(u."role" = 'CUSTOMER' OR t."userId" IS NOT NULL)`]
  if (asked.q) wanted.push(Prisma.sql`(POSITION(LOWER(${asked.q}) IN LOWER(u."name")) > 0 OR POSITION(LOWER(${asked.q}) IN LOWER(u."email")) > 0)`)
  if (isPaged(query)) {
    if (Object.hasOwn(filters, String(query.show))) wanted.push(filters[query.show])
    if (['yes', 'no'].includes(query.verified)) wanted.push(Prisma.sql`u."emailVerified" = ${query.verified === 'yes'}`)
  }

  const from = Prisma.sql`
    WITH totals AS (
      SELECT "userId",
             COUNT(*)::int AS "orders",
             MAX("createdAt") AS "lastOrderAt",
             COALESCE(SUM("total" - "refunded") FILTER (WHERE "status" NOT IN ${NOT_SOLD} AND "currencyCode" = ${currency.code}), 0) AS "spent",
             (COUNT(*) FILTER (WHERE "status" NOT IN ${NOT_SOLD} AND "currencyCode" <> ${currency.code}))::int AS "otherCurrencyOrders"
      FROM "Order"
      ${storeId ? Prisma.sql`WHERE "storeId" = ${storeId}` : Prisma.empty}
      GROUP BY "userId"
    )`
  const where = Prisma.sql`FROM "User" u LEFT JOIN totals t ON t."userId" = u."id" WHERE ${Prisma.join(wanted, ' AND ')}`
  const order = Prisma.sql`ORDER BY ${sorts[asked.sort]} ${asked.dir === 'desc' ? Prisma.sql`DESC NULLS LAST` : Prisma.sql`ASC NULLS FIRST`}, u."id"`
  const read = (limit) => prisma.$queryRaw`
    ${from}
    SELECT u."id", u."name", u."email", u."image", u."role"::text AS "role", u."emailVerified",
           COALESCE(t."orders", 0) AS "orders", t."lastOrderAt",
           COALESCE(t."spent", 0) AS "spent", COALESCE(t."otherCurrencyOrders", 0) AS "otherCurrencyOrders"
    ${where} ${order} ${limit}`

  const serialize = ({ role, emailVerified, ...row }) => ({
    ...row,
    email: contactEmail(row.email),
    spent: roundMoney(row.spent, currency.decimalPlaces),
    ...(storeId ? { currency } : { role, emailVerified }),
  })

  if (!isPaged(query)) return (await read(Prisma.empty)).map(serialize)
  const { rows, ...paging } = await onePage(asked, async ({ skip, take }) => {
    const [rows, [{ total }]] = await Promise.all([
      read(Prisma.sql`LIMIT ${take} OFFSET ${skip}`),
      prisma.$queryRaw`${from} SELECT COUNT(*)::int AS "total" ${where}`,
    ])
    return { rows, total }
  })
  return { items: rows.map(serialize), ...paging }
}
