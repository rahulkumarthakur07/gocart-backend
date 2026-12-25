// What a store sold in a period. Needs the plan's sales reports; the best sellers need its
// advanced reports. See products.js for ctx.
import { daySeries, during, netTotal, parsePeriod } from '../analytics.js'
import { roundMoney } from '../currency.js'
import { assertFeature } from '../plans.js'
import { prisma } from '../prisma.js'
import { SOLD } from '../lists.js'

export async function salesReport({ store }, query) {
  const plan = await assertFeature(store.id, 'salesReports', 'Sales reports')
  const { currency } = store
  const range = parsePeriod(query, '30d')
  const placed = await prisma.order.findMany({
    where: { storeId: store.id, status: SOLD, createdAt: during(range) },
    select: {
      createdAt: true,
      total: true,
      refunded: true,
      offerDiscount: true,
      couponDiscount: true,
      currencyCode: true,
      ...(plan.advancedReports
        ? { orderItems: { include: { product: { select: { name: true } } } } }
        : {}),
    },
    orderBy: { createdAt: 'asc' },
  })
  const orders = placed.filter((order) => order.currencyCode === currency.code)
  const places = store.currency.decimalPlaces
  const sum = (key) => roundMoney(orders.reduce((n, order) => n + order[key], 0), places)

  let topProducts = null
  if (plan.advancedReports) {
    const totals = new Map()
    for (const item of orders.flatMap((order) => order.orderItems)) {
      const row = totals.get(item.productId) || { id: item.productId, name: item.product.name, units: 0, sales: 0 }
      row.units += item.quantity
      row.sales = roundMoney(row.sales + item.price * item.quantity, places)
      totals.set(item.productId, row)
    }
    topProducts = [...totals.values()].sort((a, b) => b.sales - a.sales).slice(0, 5)
  }

  return {
    ...range.label,
    days: range.days,
    currency,
    otherCurrencyOrders: placed.length - orders.length,
    revenue: roundMoney(orders.reduce((n, order) => n + netTotal(order), 0), places),
    offerDiscount: sum('offerDiscount'),
    couponDiscount: sum('couponDiscount'),
    series: [...daySeries(range, placed, currency).values()].map(({ date, orders, sales }) => ({ date, orders, sales })),
    // For a storefront from before `series`.
    orders: orders.map(({ createdAt, total }) => ({ createdAt, total })),
    topProducts,
  }
}
