// Paying online. The orders are saved first and wait with the status AWAITING_PAYMENT, which holds
// their stock. A Payment is one try to pay them. Only the provider's own answer to this server makes
// it paid: what the browser brings back is a reason to ask, and nothing more. Asking twice, or at the
// same time, changes nothing.
//
// The money goes to one merchant account: the store's own if the purchase is from that one store,
// else the platform's. PaymentShare says which part is whose. The app moves no money to stores.
import { randomBytes, randomInt } from 'node:crypto'
import { ProviderError } from '../providers/http.js'
import { roundMoney } from './currency.js'
import { AppError } from './http.js'
import { cancelOrder } from './orders.js'
import { lookForOrders } from './order-stream.js'
import { prisma } from './prisma.js'
import { accountFor, sameAccount } from './provider-accounts.js'
import { byMethod, PROVIDERS } from './providers.js'
import { mailPurchase } from './purchase-mail.js'
import { purchaseFor, trackPath } from './purchases.js'
import { apiUrl, siteUrl } from './site-url.js'
import { smsNews } from './sms-news.js'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
export const PAY_MINUTES = 60
// Money can still arrive after that. The provider is asked for a day.
const WATCH_HOURS = 24
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
// Fonepay takes up to 25 characters, eSewa letters, digits and hyphens.
const newReference = () => `YW-${Array.from({ length: 18 }, () => LETTERS[randomInt(LETTERS.length)]).join('')}`
const log = (what, error) => console.error(`[Yetiwize payment] ${what}:`, error.message)

// Everybody who has to hear about new orders.
export function announcePurchase(purchase) {
  lookForOrders()
  mailPurchase(purchase)
  for (const { id } of purchase.orders) {
    smsNews('order_placed', id)
    smsNews('vendor_new_order', id)
  }
}

// ---- What the shopper can choose

function whyNot(provider, account, currencies, total) {
  if (!account) return `${provider.name} is not available for this cart`
  if (currencies.some((code) => code !== provider.currency)) return `${provider.name} only takes ${provider.currency}`
  if (total != null && total < (provider.min ?? 0)) return `${provider.name} takes payments from Rs. ${provider.min}`
  return null
}

export async function paymentMethods(storeIds) {
  const stores = await prisma.store.findMany({ where: { id: { in: storeIds } }, select: { id: true, currency: { select: { code: true } } } })
  const online = await Promise.all(PROVIDERS.filter(({ method }) => method).map(async (provider) => {
    const account = stores.length ? await accountFor(provider.key, stores.map(({ id }) => id)) : null
    return whyNot(provider, account, stores.map(({ currency }) => currency.code)) ? null : { method: provider.method, key: provider.key, name: provider.name, description: provider.description, sandbox: account.config.sandbox, min: provider.min ?? 0 }
  }))
  return [{ method: 'COD', key: 'cod', name: 'Cash on delivery', description: 'Pay when the order arrives.' }, ...online.filter(Boolean)]
}

// groups is what priceLines() gives. Inside the transaction of the order.
export async function assertCanPay(method, groups, tx) {
  const provider = byMethod(method)
  const total = groups.reduce((sum, { totalMinor, currency }) => sum + totalMinor / 10 ** currency.decimalPlaces, 0)
  const problem = whyNot(provider, await accountFor(provider.key, groups.map(({ storeId }) => storeId), tx), groups.map(({ currency }) => currency.code), total)
  if (problem) throw new AppError(409, `${problem}. Choose another way to pay.`, 'method_unavailable')
}

// ---- One try to pay

// Answers { method, action }: a form to send, an address to open, or the text of a QR code.
export async function startPayment(purchaseId, wanted) {
  const provider = byMethod(String(wanted ?? '').toUpperCase())
  if (!provider) throw new AppError(400, 'Choose how to pay')
  const purchase = await prisma.purchase.findUniqueOrThrow({ where: { id: purchaseId }, include: { orders: true } })
  const orders = purchase.orders.filter(({ status }) => status === 'AWAITING_PAYMENT')
  if (!orders.length) throw new AppError(409, 'There is nothing left to pay for this order')
  if (!(purchase.payBy > new Date())) throw new AppError(409, 'The time to pay is over. Place the order again.')
  const account = await accountFor(provider.key, orders.map(({ storeId }) => storeId))
  const amount = roundMoney(orders.reduce((sum, { total }) => sum + total, 0), 2)
  const problem = whyNot(provider, account, orders.map(({ currencyCode }) => currencyCode), amount)
  if (problem) throw new AppError(409, `${problem}. Choose another way to pay.`, 'method_unavailable')

  const payment = await prisma.payment.create({
    data: {
      token: randomBytes(24).toString('base64url'), reference: newReference(), purchaseId, method: provider.method, storeId: account.storeId,
      amount, currencyCode: provider.currency, sandbox: account.config.sandbox,
      shares: { create: orders.map(({ id: orderId, storeId, total }) => ({ orderId, storeId, amount: total, platformFee: roundMoney(total * account.feePercent / 100, 2) })) },
    },
  })
  try {
    const { action, providerId = null } = await provider.start({ config: account.config, payment, purchase, backUrl: apiUrl(`/api/payments/return/${payment.token}`), siteUrl: siteUrl('/') })
    await prisma.$transaction([
      prisma.payment.update({ where: { id: payment.id }, data: { providerId } }),
      prisma.order.updateMany({ where: { purchaseId, status: 'AWAITING_PAYMENT' }, data: { paymentMethod: provider.method } }),
    ])
    return { method: provider.method, action, sandbox: payment.sandbox }
  } catch (error) {
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'FAILED', providerStatus: 'not started' } })
    if (!(error instanceof ProviderError)) throw error
    log(`${provider.name} did not start one`, error)
    throw new AppError(503, `${provider.name} is not available right now. Try again, or choose another way to pay.`, 'payment_failed')
  }
}

// Asks the provider about a payment and books what it says. Returns its status.
export async function settlePayment(id) {
  const payment = await prisma.payment.findUnique({ where: { id } })
  if (payment.status !== 'PENDING') return payment.status
  const provider = byMethod(payment.method)
  const config = await sameAccount(provider.key, payment.storeId)
  // Test money never pays an order of a live account, and the other way round.
  if (!config || config.sandbox !== payment.sandbox) return payment.status
  const { state, status: providerStatus, transactionId } = await provider.lookup({ config, payment })
  if (state === 'PAID') return book(payment.id, transactionId, providerStatus)
  const status = state === 'FAILED' ? 'FAILED' : 'PENDING'
  await prisma.payment.updateMany({ where: { id, status: 'PENDING' }, data: { status, providerStatus, checkedAt: new Date() } })
  return status
}

async function book(id, transactionId, providerStatus) {
  if (!transactionId) throw new ProviderError('The provider sent no transaction number')
  const result = await prisma.$transaction(async (tx) => {
    // Whoever comes second waits here, and then finds it booked.
    await tx.$queryRaw`SELECT "id" FROM "Payment" WHERE "id" = ${id} FOR UPDATE`
    const payment = await tx.payment.findUnique({ where: { id }, include: { shares: true } })
    if (payment.status === 'PAID') return null
    const now = new Date()
    const orderIds = payment.shares.map(({ orderId }) => orderId)
    const open = await tx.order.findMany({ where: { id: { in: orderIds }, status: 'AWAITING_PAYMENT' }, select: { id: true } })
    // From now on it is an order like any other. Its day is the one it was paid on.
    const paid = []
    for (const order of open) {
      const { count } = await tx.order.updateMany({ where: { id: order.id, status: 'AWAITING_PAYMENT' }, data: { status: 'ORDER_PLACED', isPaid: true, paymentMethod: payment.method, createdAt: now } })
      if (!count) continue
      paid.push(order.id)
      await tx.orderEvent.create({ data: { orderId: order.id, status: 'ORDER_PLACED' } })
    }
    // Paid too late, or a second time. Orders that were cancelled one by one are found by their status.
    await tx.payment.update({ where: { id }, data: { status: 'PAID', transactionId, providerStatus, paidAt: now, checkedAt: now, needsRefund: !paid.length } })
    return { purchaseId: payment.purchaseId, paid }
  })
  if (!result) return 'PAID'
  if (result.paid.length) announcePurchase(await purchaseFor({ id: result.purchaseId }))
  else console.error(`[Yetiwize payment] ${id} was paid, but its orders are cancelled or paid already. It has to be refunded.`)
  return 'PAID'
}

// For the page of an order, which asks again and again while a QR code is on the screen. The
// provider is asked at most every few seconds, however many tabs there are.
const ASK_EVERY = 3000
export async function checkPayment(purchaseId) {
  const open = await prisma.payment.findMany({ where: { purchaseId, status: 'PENDING' }, orderBy: { createdAt: 'desc' }, take: 5 })
  await Promise.all(open.map((payment) => settleQuietly(payment.id, ASK_EVERY)))
}

async function settleQuietly(id, every) {
  const now = new Date()
  const { count } = await prisma.payment.updateMany({
    where: { id, status: 'PENDING', OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(now - every) } }] }, data: { checkedAt: now },
  })
  if (!count) return true
  try {
    await settlePayment(id)
    return true
  } catch (error) {
    log(`${id} could not be checked`, error)
    return false
  }
}

// The browser comes back from the provider. Returns the page of the order.
export async function returnFromProvider(token, query) {
  const payment = await prisma.payment.findUnique({ where: { token: String(token) }, include: { purchase: { select: { id: true, number: true } } } })
  if (!payment) throw new AppError(404, 'Payment not found')
  const provider = byMethod(payment.method)
  const config = await sameAccount(provider.key, payment.storeId)
  if (config && provider.isGenuine({ config, payment, query })) {
    await settlePayment(payment.id).catch((error) => log(`${payment.id} could not be checked`, error))
  } else console.error(`[Yetiwize payment] ${payment.id}: the answer in the browser was not signed by ${provider.name}`)
  return siteUrl(trackPath(payment.purchase))
}

// Every minute: payments nobody came back from, and orders nobody paid.
export async function sweepPayments() {
  const now = Date.now()
  const waiting = await prisma.payment.findMany({ where: { status: 'PENDING', checkedAt: { lt: new Date(now - 5 * MINUTE) } }, select: { id: true }, orderBy: { checkedAt: 'asc' }, take: 20 })
  const fresh = await prisma.payment.findMany({ where: { status: 'PENDING', checkedAt: null, createdAt: { lt: new Date(now - 2 * MINUTE) } }, select: { id: true }, take: 20 })
  for (const { id } of [...fresh, ...waiting]) await settleQuietly(id, 0)
  await prisma.payment.updateMany({ where: { status: 'PENDING', createdAt: { lt: new Date(now - WATCH_HOURS * HOUR) } }, data: { status: 'EXPIRED' } })

  const late = await prisma.purchase.findMany({
    where: { payBy: { lt: new Date() }, orders: { some: { status: 'AWAITING_PAYMENT' } } },
    include: { orders: { where: { status: 'AWAITING_PAYMENT' }, select: { id: true } }, payments: { where: { status: 'PENDING' }, select: { id: true } } }, take: 20,
  })
  for (const purchase of late) {
    const known = (await Promise.all(purchase.payments.map(({ id }) => settleQuietly(id, 0)))).every(Boolean)
    // The provider cannot be asked at the moment. The stock is held a while longer.
    if (!known && purchase.payBy > new Date(now - 6 * HOUR)) continue
    for (const { id } of purchase.orders) {
      await cancelOrder({ id }, ['AWAITING_PAYMENT']).catch((error) => error.status === 409 || log(`order ${id} was not released`, error))
    }
  }
}

// ---- Looking after the money. An admin sees all of it, a store the payments to its own account.

const paymentInclude = {
  purchase: { select: { number: true, name: true, email: true } },
  store: { select: { id: true, name: true } },
  shares: { include: { order: { select: { id: true, number: true, status: true, total: true, refunded: true } }, store: { select: { id: true, name: true } } }, orderBy: { id: 'asc' } },
  refunds: { orderBy: { createdAt: 'asc' } },
}

// What has to go back and has not: all of a payment nobody needed, else its cancelled orders.
function dueOf({ status, needsRefund, amount, shares, refunds }) {
  if (status !== 'PAID') return 0
  if (needsRefund) return Math.max(0, roundMoney(amount - refunds.reduce((sum, row) => sum + row.amount, 0), 2))
  return roundMoney(shares.reduce((sum, { order }) => sum + (order.status === 'CANCELLED' ? order.total - order.refunded : 0), 0), 2)
}

function showPayment(payment) {
  const { token, providerId, ...row } = payment
  const provider = byMethod(payment.method)
  const refundDue = dueOf(payment)
  return {
    ...row,
    methodName: provider.name,
    refundDue,
    refunded: roundMoney(payment.refunds.reduce((sum, { amount }) => sum + amount, 0), 2),
    // The provider can only send back all of it at once.
    canRefundByApi: provider.can.refund && refundDue > 0 && refundDue === payment.amount && !payment.refunds.length,
    shares: payment.shares.map(({ order, ...share }) => ({ ...share, order, storeAmount: Math.max(0, roundMoney(share.amount - order.refunded - share.platformFee, 2)) })),
  }
}

export const paymentList = (where = {}) => ({
  model: 'payment',
  args: { include: paymentInclude },
  where,
  search: (q) => ['reference', 'transactionId'].map((key) => ({ [key]: { contains: q, mode: 'insensitive' } })).concat([
    { purchase: { number: { contains: q, mode: 'insensitive' } } }, { purchase: { name: { contains: q, mode: 'insensitive' } } },
  ]),
  filters: {
    status: (value) => (['PENDING', 'PAID', 'FAILED', 'EXPIRED'].includes(value) ? { status: value } : value === 'REFUND' ? { status: 'PAID', OR: [{ needsRefund: true }, { shares: { some: { order: { status: 'CANCELLED' } } } }] } : undefined),
    method: (value) => (byMethod(value) ? { method: value } : undefined),
    settled: (value) => (value === 'no' ? { status: 'PAID', storeId: null, needsRefund: false, shares: { some: { settledAt: null } } } : undefined),
  },
  dates: 'createdAt',
  sorts: { created: (dir) => ({ createdAt: dir }), amount: (dir) => ({ amount: dir }) },
  sort: ['created', 'desc'],
  map: (rows) => rows.map(showPayment),
})

const findPayment = async (where) => {
  const payment = await prisma.payment.findFirst({ where, include: paymentInclude })
  if (!payment) throw new AppError(404, 'Payment not found')
  return payment
}

export async function recheckPayment(where) {
  const { id } = await findPayment(where)
  // One that was given up can still have been paid.
  await prisma.payment.updateMany({ where: { id, status: { in: ['EXPIRED', 'FAILED'] }, NOT: { providerStatus: 'not started' } }, data: { status: 'PENDING' } })
  try {
    await settlePayment(id)
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
    throw new AppError(503, error.message)
  }
  return showPayment(await findPayment(where))
}

// body: { byApi: true } to let the provider send all of it back, or { note } to write down that
// somebody has done it at the provider. Always what is due, so nothing is refunded by mistake.
export async function refundPayment(where, body, actor) {
  const { id } = await findPayment(where)
  return prisma.$transaction(async (tx) => {
    // Held until the provider has answered: two clicks send the money back once.
    await tx.$queryRaw`SELECT "id" FROM "Payment" WHERE "id" = ${id} FOR UPDATE`
    const payment = await tx.payment.findUnique({ where: { id }, include: paymentInclude })
    const { refundDue, canRefundByApi } = showPayment(payment)
    if (!(refundDue > 0)) throw new AppError(409, 'Nothing has to be refunded')
    const provider = byMethod(payment.method)
    const byApi = body.byApi === true
    const note = String(body.note ?? '').trim().slice(0, 200)
    if (byApi) {
      if (!canRefundByApi) throw new AppError(409, `${provider.name} cannot do this from here. Refund it in the dashboard of ${provider.name}, then write it down here.`)
      const config = await sameAccount(provider.key, payment.storeId)
      if (!config) throw new AppError(409, `The account with ${provider.name} is not connected any more`)
      try {
        await provider.refund({ config, payment })
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error
        throw new AppError(502, `${error.message}. ${error.unreachable ? `Look in the dashboard of ${provider.name} before you try again: it may have gone through.` : 'Nothing was refunded.'}`)
      }
    } else if (!note) throw new AppError(400, 'Enter the number or date of the refund')

    await tx.paymentRefund.create({ data: { paymentId: id, amount: refundDue, byApi, note, actor } })
    if (!payment.needsRefund) {
      for (const { order } of payment.shares) if (order.status === 'CANCELLED') await tx.order.update({ where: { id: order.id }, data: { refunded: order.total } })
    }
    return showPayment(await tx.payment.findUnique({ where: { id }, include: paymentInclude }))
  }, { maxWait: 10_000, timeout: 25_000 })
}

// An admin has paid a store its part outside the app, and writes it down. note is empty to undo it.
export async function settleShare(id, body) {
  const note = String(body.note ?? '').trim().slice(0, 200)
  const share = await prisma.paymentShare.findFirst({ where: { id: String(id), payment: { status: 'PAID', storeId: null } } })
  if (!share) throw new AppError(404, 'Nothing to settle here')
  await prisma.paymentShare.update({ where: { id: share.id }, data: { settledAt: note ? new Date() : null, settledNote: note } })
  return showPayment(await findPayment({ id: share.paymentId }))
}

// What a store sees: its own part of every payment. Nothing of the other stores.
export const shareList = (storeId) => ({
  model: 'paymentShare',
  args: { include: { payment: { select: { id: true, method: true, status: true, storeId: true, transactionId: true, sandbox: true, paidAt: true, createdAt: true, needsRefund: true } }, order: { select: { id: true, number: true, status: true, refunded: true, total: true } } } },
  where: { storeId, payment: { status: 'PAID' }, order: { status: { not: 'AWAITING_PAYMENT' } } },
  search: (q) => [{ order: { number: { contains: q, mode: 'insensitive' } } }, { payment: { transactionId: { contains: q, mode: 'insensitive' } } }],
  filters: { method: (value) => (byMethod(value) ? { payment: { method: value, status: 'PAID' } } : undefined) },
  sorts: { created: (dir) => ({ payment: { createdAt: dir } }), amount: (dir) => ({ amount: dir }) },
  sort: ['created', 'desc'],
  map: (rows) => rows.map(({ payment: { storeId: own, ...payment }, order, ...share }) => ({
    ...share, order, payment: { ...payment, methodName: byMethod(payment.method).name },
    // Paid to the store's own account, there is nothing to settle.
    direct: Boolean(own),
    storeAmount: Math.max(0, roundMoney(share.amount - order.refunded - share.platformFee, 2)),
    refundDue: order.status === 'CANCELLED' && order.refunded < order.total,
  })),
})
