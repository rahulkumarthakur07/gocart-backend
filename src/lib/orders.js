import { prisma } from './prisma.js'
import { AppError } from './http.js'
import { asCart, cartLines, cartProductIds } from './cart.js'
import { isInStock, isLiveStore, publicStoreSelect } from './catalog.js'
import { useVerification } from './checkout.js'
import { assertCanPay, PAY_MINUTES } from './payments.js'
import { resolveCoupon } from './coupons.js'
import { currencySelect, currencySnapshot, fromMinor, serializeOrder, toMinor } from './currency.js'
import { nepaliMobile, writtenPhone } from './phone.js'
import { loadLiveOffers, offerSnapshot, priceLines } from './pricing.js'
import { smsNews } from './sms-news.js'
import { returnsInclude } from './returns.js'
import { buyerFor, purchaseFor } from './purchases.js'
import { linksForOrders } from './share-links.js'
import { cartKey, lockProduct, optionLabel, optionsInclude, parseCartKey, resolveOption, restockItem } from './variants.js'

export const eventsInclude = { select: { status: true, createdAt: true }, orderBy: { id: 'asc' } }

export const orderInclude = {
  orderItems: { include: { product: true } },
  address: true,
  returns: returnsInclude,
  events: eventsInclude,
  store: { select: publicStoreSelect },
  user: { select: { id: true, name: true, email: true, image: true } },
}

const TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 }
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function lineName({ product, variant }) {
  const label = variant && optionLabel(variant.color, variant.size)
  return label ? `${product.name} (${label})` : product.name
}

// Why a line cannot be sold, for the shopper. Null when it can.
function shortage(line, { available, problem }) {
  if (problem === 'choose_options') return `Choose a color or size for ${line.product.name}`
  if (problem) return `An option of ${line.product.name} is no longer available. Review your cart.`
  if (available >= line.quantity) return null
  return available > 0 ? `Only ${available} of ${lineName(line)} left in stock` : `${lineName(line)} is out of stock`
}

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

// Creates one purchase with one order per store. Stock is taken while the product row is locked
// and offer uses with conditional updates, so two shoppers can never both get the last unit. visitorId and
// shareLinkIds say which tracked links the shopper came from, and are ignored if they are wrong.
// verificationId is the checkout whose phone number was confirmed. It is used up by the order,
// and stays good if the order fails. phone is the number on the shopper's screen: it has to be
// that one.
//
// signedIn is the account, or null for a guest. email is where the news goes. Nobody has proven
// that it is theirs, so a guest who types the address of an account gets nothing of it. place is
// where the order goes: { name, street, city, state, zip, country }, with the id and the phone of a
// saved address if it is one. wantedCart is the cart
// of the browser; without it the one saved on the account counts. Nothing in it is trusted but
// the ids and the quantities.
//
// Returns { purchase, placed }. placed is false when this checkout had its order already.
export function placeOrders({ signedIn, verificationId, email: contactEmail, phone: shownPhone, place: { id: savedId, phone: savedPhone, ...where }, cart: wantedCart, paymentMethod, couponCode, expectedTotal, expectedTotals, visitorId, shareLinkIds }) {
  return prisma.$transaction(async (tx) => {
    // The checkout is locked first, so a double click waits here and then gets the same order.
    const { phone: digits, purchase: earlier } = await useVerification(tx, { userId: signedIn?.id ?? null, id: verificationId, phone: shownPhone })
    if (earlier) return { purchase: earlier, placed: false }
    const user = await buyerFor(tx, signedIn, { name: where.name, email: contactEmail })
    const phone = writtenPhone(digits)
    const cart = asCart(wantedCart ?? user.cart)
    const ids = cartProductIds(cart)
    if (!ids.length) throw new AppError(400, 'Cart is empty')

    // A store cannot switch currency between reading its prices and saving the order.
    await tx.$queryRaw`
      SELECT "id" FROM "Store"
      WHERE "id" IN (SELECT "storeId" FROM "Product" WHERE "id" = ANY(${ids}))
      ORDER BY "id" FOR SHARE`
    const products = await tx.product.findMany({
      where: { id: { in: ids } },
      include: { ...optionsInclude, store: { include: { currency: { select: currencySelect } } } },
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
    const lines = cartLines(cart, products)
    for (const line of lines) {
      const problem = shortage(line, line)
      if (problem) throw new AppError(409, problem)
    }

    const coupon = await resolveCoupon(couponCode, signedIn ? user : { id: user.id, phone }, tx)
    const offers = await loadLiveOffers([...new Set(products.map((p) => p.storeId))], tx)
    const priced = priceLines(lines, offers, coupon)
    assertExpected(priced, { expectedTotal, expectedTotals })

    // Paid online, the orders wait for the money: they hold the stock, and the stores do not see them.
    const online = paymentMethod !== 'COD'
    if (online) await assertCanPay(paymentMethod, priced.groups, tx)
    const status = online ? 'AWAITING_PAYMENT' : 'ORDER_PLACED'

    const stockAfter = new Map()
    // Always lock products, then offers, each in id order, to avoid deadlocks.
    // The options are read again under the lock: the vendor may have just changed them.
    for (const { id } of [...products].sort((a, b) => byId(a.id, b.id))) {
      const now = await lockProduct(tx, id)
      if (!now.published) throw new AppError(409, `${now.name} is no longer available`)
      let left = now.quantity
      for (const line of lines.filter(({ product }) => product.id === id)) {
        const option = resolveOption(now, parseCartKey(line.key).variantId)
        const problem = shortage(line, option)
        if (problem) throw new AppError(409, problem)
        if (option.variant) {
          await tx.productVariant.update({ where: { id: option.variant.id }, data: { quantity: { decrement: line.quantity } } })
        }
        left -= line.quantity
        stockAfter.set(line.key, left)
      }
      await tx.product.update({ where: { id }, data: { quantity: left } })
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

    const linkOf = await linksForOrders(tx, { user: signedIn, visitorId, shareLinkIds })
    // A saved address stays as it is. With another number the order gets a copy.
    const typed = { ...where, phone, email: contactEmail, userId: user.id, saved: Boolean(signedIn && !savedId) }
    const addressId = savedId && nepaliMobile(savedPhone) === digits ? savedId : (await tx.address.findFirst({ where: typed }) ?? await tx.address.create({ data: typed })).id
    const all = (minor) => (priced.mixed ? null : fromMinor(minor, priced.groups[0].currency.decimalPlaces))
    const { id: purchaseId } = await tx.purchase.create({
      data: {
        ...where,
        phone,
        email: contactEmail,
        checkoutId: String(verificationId),
        userId: user.id,
        byGuest: !signedIn,
        payBy: online ? new Date(Date.now() + PAY_MINUTES * 60 * 1000) : null,
        subtotal: all(priced.subtotalMinor),
        discount: all(priced.offerDiscountMinor + priced.couponDiscountMinor),
        deliveryFee: all(priced.deliveryFeeMinor),
        total: all(priced.totalMinor),
      },
    })
    const orders = []
    for (const group of priced.groups) {
      const units = (minor) => fromMinor(minor, group.currency.decimalPlaces)
      const groupOffers = new Map(
        group.items.filter((i) => i.offer).map((i) => [i.offer.id, offerSnapshot(i.offer)]),
      )
      orders.push(
        await tx.order.create({
          data: {
            purchaseId,
            userId: user.id,
            storeId: group.storeId,
            addressId,
            contactEmail,
            shareLinkId: linkOf.get(group.storeId) ?? null,
            paymentMethod,
            status,
            ...currencySnapshot(group.currency),
            subtotal: units(group.subtotalMinor),
            offerDiscount: units(group.offerDiscountMinor),
            couponDiscount: units(group.couponDiscountMinor),
            returnDays: group.store.returnDays,
            deliveryFee: units(group.deliveryFeeMinor),
            deliveryEstimate: group.store.deliveryEstimate,
            events: { create: { status } },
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
                ...(item.variant
                  ? { variantId: item.variant.id, color: item.variant.color, size: item.variant.size, image: item.variant.image }
                  : {}),
              })),
            },
          },
          include: { orderItems: true },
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
          quantityAfter: stockAfter.get(cartKey(item.productId, item.variantId)),
          variant: optionLabel(item.color, item.size),
        })),
      ),
    })

    if (signedIn) await tx.user.update({ where: { id: user.id }, data: { cart: {} } })
    return { purchase: await purchaseFor({ id: purchaseId }, tx), placed: true }
  }, TX_OPTIONS)
}

// Whether anybody but the shopper has heard of this order: one that is cancelled before it was paid
// needs no mail. With the events of the order.
export const wasPlaced = ({ events }) => events[0]?.status !== 'AWAITING_PAYMENT' || events.some(({ status }) => status === 'ORDER_PLACED')

// `where` scopes the order to its shopper or store. The status change is conditional,
// so repeated or parallel cancels put the stock back only once.
export async function cancelOrder(where, allowedStatuses) {
  const cancelled = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findFirst({ where, include: { orderItems: true } })
    if (!order) throw new AppError(404, 'Order not found')

    const { count } = await tx.order.updateMany({
      where: { id: order.id, status: { in: allowedStatuses } },
      data: { status: 'CANCELLED' },
    })
    if (!count) throw new AppError(409, 'This order can no longer be cancelled')
    await tx.orderEvent.create({ data: { orderId: order.id, status: 'CANCELLED' } })
    await tx.shipment.updateMany({ where: { orderId: order.id }, data: { status: 'CANCELLED' } })

    for (const item of [...order.orderItems].sort((a, b) => byId(a.productId, b.productId))) {
      await restockItem(tx, item)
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
  if (wasPlaced(cancelled)) smsNews('order_cancelled', cancelled.id)
  return cancelled
}
