import { prisma } from './prisma.js'
import { AppError } from './http.js'
import { asCart } from './cart.js'
import { isInStock, isLiveStore, publicStoreSelect } from './catalog.js'
import { resolveCoupon } from './coupons.js'
import { currencySelect, currencySnapshot, fromMinor, serializeOrder, toMinor } from './currency.js'
import { loadLiveOffers, offerSnapshot, priceLines } from './pricing.js'

export const orderInclude = {
  orderItems: { include: { product: true } },
  address: true,
  store: { select: publicStoreSelect },
  user: { select: { id: true, name: true, email: true, image: true } },
}

const TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 }
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// The shopper agreed to these totals. expectedTotals is [{ storeId, total, currency }], one
// per store; expectedTotal is the sum, for a cart in one currency.
function assertExpected(priced, { expectedTotal, expectedTotals }) {
  const { groups } = priced
  let same = true
  if (expectedTotals != null) {
    same =
      Array.isArray(expectedTotals) &&
      expectedTotals.length === groups.length &&
      groups.every(({ storeId, currency, totalMinor }) => {
        const agreed = expectedTotals.find((entry) => entry?.storeId === storeId)
        return agreed?.currency === currency.code && toMinor(agreed.total, currency.decimalPlaces) === totalMinor
      })
  } else if (expectedTotal != null) {
    same = !priced.mixed && toMinor(expectedTotal, groups[0].currency.decimalPlaces) === priced.totalMinor
  }
  if (!same) throw new AppError(409, 'Prices in your cart have changed. Review the new total and try again.')
}

// Creates one order per store. Stock and offer uses are taken with conditional
// updates, so two shoppers can never both get the last unit.
export function placeOrders({ user, addressId, paymentMethod, couponCode, expectedTotal, expectedTotals }) {
  return prisma.$transaction(async (tx) => {
    // Lock the shopper first: a double click then finds an already emptied cart.
    const [locked] = await tx.$queryRaw`SELECT "cart" FROM "User" WHERE "id" = ${user.id} FOR UPDATE`
    const cart = asCart(locked?.cart)
    const ids = Object.keys(cart)
    if (!ids.length) throw new AppError(400, 'Cart is empty')

    // A store cannot switch currency between reading its prices and saving the order.
    await tx.$queryRaw`
      SELECT "id" FROM "Store"
      WHERE "id" IN (SELECT "storeId" FROM "Product" WHERE "id" = ANY(${ids}))
      ORDER BY "id" FOR SHARE`
    const products = await tx.product.findMany({
      where: { id: { in: ids } },
      include: { store: { include: { currency: { select: currencySelect } } } },
    })
    if (products.length !== ids.length) {
      throw new AppError(409, 'A product in your cart is no longer available. Review your cart.')
    }
    for (const product of products) {
      if (!product.published || !isLiveStore(product.store)) {
        throw new AppError(409, `${product.name} is no longer available`)
      }
      if (!isInStock(product)) throw new AppError(409, `${product.name} is out of stock`)
    }

    const coupon = await resolveCoupon(couponCode, user, tx)
    const offers = await loadLiveOffers([...new Set(products.map((p) => p.storeId))], tx)
    const priced = priceLines(
      products.map((product) => ({ product, quantity: cart[product.id] })),
      offers,
      coupon,
    )
    assertExpected(priced, { expectedTotal, expectedTotals })

    const stockAfter = new Map()
    // Always lock products, then offers, each in id order, to avoid deadlocks.
    for (const product of [...products].sort((a, b) => byId(a.id, b.id))) {
      const [taken] = await tx.product.updateManyAndReturn({
        where: { id: product.id, published: true, quantity: { gte: cart[product.id] } },
        data: { quantity: { decrement: cart[product.id] } },
        select: { quantity: true },
      })
      if (!taken) {
        const now = await tx.product.findUnique({ where: { id: product.id } })
        throw new AppError(
          409,
          now?.quantity ? `Only ${now.quantity} of ${product.name} left in stock` : `${product.name} is out of stock`,
        )
      }
      stockAfter.set(product.id, taken.quantity)
    }

    // An offer counts as used once per order, however many items it covered.
    const used = new Map()
    for (const group of priced.groups) {
      for (const item of group.items) if (item.offer) used.set(item.offer.id, item.offer)
    }
    for (const offer of [...used.values()].sort((a, b) => byId(a.id, b.id))) {
      const { count } = await tx.offer.updateMany({
        where: {
          id: offer.id,
          isActive: true,
          ...(offer.maxUses == null ? {} : { usedCount: { lt: offer.maxUses } }),
        },
        data: { usedCount: { increment: 1 } },
      })
      if (!count) {
        throw new AppError(409, `The offer "${offer.name}" has just ended. Review your cart.`)
      }
    }

    const orders = []
    for (const group of priced.groups) {
      const units = (minor) => fromMinor(minor, group.currency.decimalPlaces)
      const groupOffers = new Map(
        group.items.filter((i) => i.offer).map((i) => [i.offer.id, offerSnapshot(i.offer)]),
      )
      orders.push(
        await tx.order.create({
          data: {
            userId: user.id,
            storeId: group.storeId,
            addressId,
            paymentMethod,
            ...currencySnapshot(group.currency),
            subtotal: units(group.subtotalMinor),
            offerDiscount: units(group.offerDiscountMinor),
            couponDiscount: units(group.couponDiscountMinor),
            total: units(group.totalMinor),
            offers: [...groupOffers.values()],
            isCouponUsed: Boolean(coupon),
            coupon: coupon
              ? { code: coupon.code, description: coupon.description, discount: coupon.discount }
              : {},
            orderItems: {
              create: group.items.map((item) => ({
                productId: item.product.id,
                quantity: item.quantity,
                price: units(item.saleMinor),
                originalPrice: units(item.baseMinor),
                ...(item.offer ? { offer: offerSnapshot(item.offer) } : {}),
              })),
            },
          },
          include: orderInclude,
        }),
      )
    }

    await tx.stockMovement.createMany({
      data: orders.flatMap((order) =>
        order.orderItems.map((item) => ({
          productId: item.productId,
          orderId: order.id,
          type: 'SALE',
          change: -item.quantity,
          quantityAfter: stockAfter.get(item.productId),
        })),
      ),
    })

    await tx.user.update({ where: { id: user.id }, data: { cart: {} } })
    return orders.map(serializeOrder)
  }, TX_OPTIONS)
}

// `where` scopes the order to its shopper or store. The status change is conditional,
// so repeated or parallel cancels put the stock back only once.
export function cancelOrder(where, allowedStatuses) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where, include: { orderItems: true } })
    if (!order) throw new AppError(404, 'Order not found')

    const { count } = await tx.order.updateMany({
      where: { id: order.id, status: { in: allowedStatuses } },
      data: { status: 'CANCELLED' },
    })
    if (!count) throw new AppError(409, 'This order can no longer be cancelled')

    for (const item of [...order.orderItems].sort((a, b) => byId(a.productId, b.productId))) {
      const { quantity } = await tx.product.update({
        where: { id: item.productId },
        data: { quantity: { increment: item.quantity } },
      })
      await tx.stockMovement.create({
        data: {
          productId: item.productId,
          orderId: order.id,
          type: 'CANCEL_RESTOCK',
          change: item.quantity,
          quantityAfter: quantity,
        },
      })
    }
    const offerIds = order.offers.map((offer) => offer.id).sort(byId)
    for (const id of offerIds) {
      await tx.offer.updateMany({
        where: { id, usedCount: { gt: 0 } },
        data: { usedCount: { decrement: 1 } },
      })
    }
    return serializeOrder(await tx.order.findUnique({ where: { id: order.id }, include: orderInclude }))
  }, TX_OPTIONS)
}
