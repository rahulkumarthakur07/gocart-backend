// The master order: everything a shopper bought in one checkout, with one order per store in it.
// Stores work with their own Order and never see this. A shopper opens it without an account,
// with its number and its key.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { publicStoreSelect } from './catalog.js'
import { orderCurrencySelect } from './currency.js'
import { AppError } from './http.js'
import { prisma } from './prisma.js'
import { forShopper, returnsInclude } from './returns.js'
import { SUSPENDED } from './suspended.js'

export const purchaseInclude = {
  payments: { select: { id: true, method: true, status: true, sandbox: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
  orders: {
    orderBy: { id: 'asc' },
    include: {
      orderItems: { orderBy: { id: 'asc' }, include: { product: { select: { id: true, name: true, images: true } } } },
      store: { select: publicStoreSelect },
      returns: returnsInclude,
      events: { select: { status: true, createdAt: true }, orderBy: { id: 'asc' } },
    },
  },
}

// An account that was made with an SMS has not proven its email address. Until it does, it does not
// see what guests ordered with that address: they may be somebody else. As a filter for purchases,
// and for orders.
export const seenPurchases = (user) => ({ userId: user.id, ...(!user.emailVerified && { byGuest: false }) })
export const seenOrders = (user) => ({ userId: user.id, ...(!user.emailVerified && { OR: [{ purchaseId: null }, { purchase: { byGuest: false } }] }) })

export const purchaseFor = (where, client = prisma) => client.purchase.findUnique({ where, include: purchaseInclude })

// The key to a purchase: whoever has it may see that purchase, and nothing else. It follows from
// the server's secret, so it is stored nowhere and the link in an email can always be made again.
// The number alone opens nothing.
export const purchaseKey = ({ id }) => createHmac('sha256', process.env.JWT_SECRET).update(JSON.stringify(['purchase', id])).digest('base64url')

export function isKeyOf(purchase, key) {
  const [right, given] = [purchaseKey(purchase), String(key ?? '')].map((value) => Buffer.from(value))
  return right.length === given.length && timingSafeEqual(right, given)
}

// The key comes after the #, which browsers do not send to any server: it stays out of logs.
export const trackPath = (purchase) => `/orders/${purchase.number}#${purchaseKey(purchase)}`

// Everyone who orders is a User row, so the stores' customers, returns and reviews work the same
// for guests. A guest's row has no password and cannot sign in. The order goes to the account with
// this email address, which gets the mail about it anyway. Nothing else of that account may be used
// or changed: a guest has confirmed a phone number and no email address. Locked, so that a coupon
// for new customers counts their orders one by one.
export async function buyerFor(tx, signedIn, { name, email }) {
  if (!signedIn) {
    await tx.user.createMany({ data: [{ name, email, password: '', isGuest: true }], skipDuplicates: true })
  }
  const where = signedIn ? { id: signedIn.id } : { email }
  const found = await tx.user.findUniqueOrThrow({ where, select: { id: true } })
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${found.id} FOR UPDATE`
  const user = await tx.user.findUniqueOrThrow({ where: { id: found.id } })
  if (user.suspendedAt) throw new AppError(403, SUSPENDED)
  if (user.isGuest && user.name !== name) await tx.user.update({ where: { id: user.id }, data: { name } })
  return user
}

// The currency of all orders together, or null when they differ.
export function sharedCurrency(orders) {
  const [first] = orders
  if (!first || orders.some((order) => order.currencyCode !== first.currencyCode)) return null
  return Object.fromEntries(Object.keys(orderCurrencySelect).map((key) => [key, first[key]]))
}

// How the online payment stands, or null for cash. `due` says that the shopper still has to pay.
function paymentOf({ orders, payments: [last], payBy }) {
  const { paymentMethod } = orders[0]
  if (paymentMethod === 'COD') return null
  const due = orders.some((order) => order.status === 'AWAITING_PAYMENT')
  return { method: paymentMethod, due, payBy: due ? payBy : null, status: last?.status ?? 'PENDING', sandbox: Boolean(last?.sandbox) }
}

// What the shopper sees. Ids of the checkout and the account stay inside.
export async function serializePurchase(purchase) {
  const { number, createdAt, name, email, phone, street, city, state, zip, country, subtotal, discount, deliveryFee, total } = purchase
  const ratings = await prisma.rating.findMany({
    where: { userId: purchase.userId, orderId: { in: purchase.orders.map(({ id }) => id) } },
    select: { orderId: true, productId: true, rating: true },
  })
  const shared = sharedCurrency(purchase.orders)
  const orders = purchase.orders.map((row) => {
    const { userId, addressId, shareLinkId, contactEmail, store, ...order } = forShopper(row)
    return {
      ...order,
      store: { id: store.id, name: store.name, username: store.username, logo: store.logo, email: store.email, contact: store.contact },
      ratings: ratings.filter(({ orderId }) => orderId === order.id).map(({ productId, rating }) => ({ productId, rating })),
    }
  })
  return {
    number,
    createdAt,
    customer: { name, email, phone, address: { street, city, state, zip, country } },
    subtotal,
    discount,
    deliveryFee,
    total,
    currency: shared && orders[0].currency,
    storeCount: orders.length,
    payment: paymentOf(purchase),
    orders,
  }
}
