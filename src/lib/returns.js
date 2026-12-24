// Returns. The shopper asks, the store approves or declines, and once the items are back it
// records the refund. The money itself goes back outside the app: orders are paid in cash.
import { prisma } from './prisma.js'
import { AppError } from './http.js'
import { fromMinor, orderCurrencySelect, roundMoney, serializeOrder, toMinor } from './currency.js'
import { integer, moneyOrZero, optionalText, text } from './validate.js'
import { contactEmail } from './walkin.js'
import { restockItem } from './variants.js'

const DAY = 24 * 60 * 60 * 1000
const REASONS = ['DAMAGED', 'WRONG_ITEM', 'NOT_AS_DESCRIBED', 'DOES_NOT_FIT', 'CHANGED_MIND', 'OTHER']
export const RETURN_STATUSES = ['REQUESTED', 'APPROVED', 'DECLINED', 'REFUNDED', 'WITHDRAWN']
// These no longer hold on to their items, so the items can be asked for again.
const ENDED = ['DECLINED', 'WITHDRAWN']

export const returnsInclude = {
  select: {
    id: true, status: true, reason: true, note: true, reply: true, refundAmount: true, createdAt: true,
    items: { select: { orderItemId: true, quantity: true } },
  },
  orderBy: { createdAt: 'desc' },
}

const inTransaction = (fn) => prisma.$transaction(fn, { maxWait: 10_000, timeout: 20_000 })
const lockOrder = (tx, id) => tx.$queryRaw`SELECT "id" FROM "Order" WHERE "id" = ${id} FOR UPDATE`

// The last moment to ask for a return, or null when there is none.
export function returnUntil({ status, deliveredAt, returnDays }) {
  return status === 'DELIVERED' && deliveredAt && returnDays > 0 ? new Date(deliveredAt.getTime() + returnDays * DAY) : null
}

export const forShopper = (order) => ({ ...serializeOrder(order), returnUntil: returnUntil(order) })

export function requestReturn(userId, orderId, body) {
  const reason = String(body.reason || '')
  if (!REASONS.includes(reason)) throw new AppError(400, 'Choose a reason from the list')
  const note = optionalText(body.note, 'Details', 1000)
  if (!Array.isArray(body.items) || !body.items.length) throw new AppError(400, 'Choose what to send back')
  const wanted = new Map()
  for (const item of body.items) {
    if (wanted.has(item?.orderItemId)) throw new AppError(400, 'An item is listed twice')
    wanted.set(item?.orderItemId, integer(item?.quantity, 'Quantity', { min: 1 }))
  }

  return inTransaction(async (tx) => {
    // Locked, so two requests at once cannot ask for the same item.
    await lockOrder(tx, orderId)
    const order = await tx.order.findFirst({ where: { id: orderId, userId }, include: { orderItems: true, returns: returnsInclude } })
    if (!order) throw new AppError(404, 'Order not found')
    if (order.status !== 'DELIVERED') throw new AppError(409, 'Only a delivered order can be returned')
    if (!(returnUntil(order) > new Date())) throw new AppError(409, 'The time to return this order is over')
    for (const [id, quantity] of wanted) {
      const bought = order.orderItems.find((item) => item.id === id)
      if (!bought) throw new AppError(400, 'Choose items from this order')
      const asked = order.returns.filter(({ status }) => !ENDED.includes(status)).flatMap(({ items }) => items)
        .reduce((sum, item) => sum + (item.orderItemId === id ? item.quantity : 0), 0)
      if (asked + quantity > bought.quantity) throw new AppError(409, 'You already asked to return these items')
    }
    await tx.orderReturn.create({
      data: { orderId, reason, note, items: { create: [...wanted].map(([orderItemId, quantity]) => ({ orderItemId, quantity })) } },
    })
  })
}

// Until the store has answered.
export async function withdrawReturn(userId, orderId, id) {
  const { count } = await prisma.orderReturn.updateMany({
    where: { id, orderId, status: 'REQUESTED', order: { userId } },
    data: { status: 'WITHDRAWN' },
  })
  if (!count) throw new AppError(409, 'This return can no longer be withdrawn')
}

export const storeReturnInclude = {
  items: { include: { orderItem: { include: { product: { select: { id: true, name: true, images: true } } } } } },
  order: {
    select: {
      id: true, createdAt: true, deliveredAt: true, subtotal: true, offerDiscount: true, couponDiscount: true, deliveryFee: true, total: true, refunded: true, isPaid: true,
      ...orderCurrencySelect,
      user: { select: { name: true, email: true, image: true } },
      address: { select: { phone: true } },
    },
  },
}

// What the shopper paid for the items, with their share of the coupon taken off. Delivery is
// not in it; the store can add that by hand.
function suggestedRefund({ items, order }) {
  const places = order.currencyDecimalPlaces
  const value = items.reduce((sum, { quantity, orderItem }) => sum + toMinor(orderItem.price, places) * quantity, 0)
  const all = toMinor(order.subtotal, places) - toMinor(order.offerDiscount, places)
  const minor = all > 0 ? Math.round(value * (1 - toMinor(order.couponDiscount, places) / all)) : value
  return Math.min(fromMinor(minor, places), roundMoney(order.total - order.refunded, places))
}

export function serializeStoreReturn(row) {
  const { user, address, ...order } = row.order
  return {
    ...row,
    order: serializeOrder(order),
    customer: { ...user, email: contactEmail(user.email), phone: address.phone },
    items: row.items.map(({ quantity, orderItem: { price, color, size, image, product } }) => ({
      name: product.name, image: image || product.images[0] || null, color, size, price, quantity,
    })),
    suggestedRefund: suggestedRefund(row),
    maxRefund: roundMoney(order.total - order.refunded, order.currencyDecimalPlaces),
  }
}

// body: { status, reply } to approve or decline, { status: 'REFUNDED', refundAmount, restock,
// reply } when it is settled.
export function answerReturn(storeId, id, body) {
  const status = String(body.status || '')
  const from = { APPROVED: ['REQUESTED'], DECLINED: ['REQUESTED', 'APPROVED'], REFUNDED: ['REQUESTED', 'APPROVED'] }[status]
  if (!from) throw new AppError(400, 'Status must be APPROVED, DECLINED or REFUNDED')
  const reply = status === 'DECLINED' ? text(body.reply, 'A reason', 1000) : optionalText(body.reply, 'Message', 1000)

  return inTransaction(async (tx) => {
    const known = await tx.orderReturn.findFirst({ where: { id, order: { storeId } }, select: { orderId: true } })
    if (!known) throw new AppError(404, 'Return not found')
    await lockOrder(tx, known.orderId)
    const row = await tx.orderReturn.findUnique({ where: { id }, include: storeReturnInclude })
    if (!from.includes(row.status)) throw new AppError(409, 'This return was already answered')

    const data = { status, ...(reply && { reply }) }
    if (status === 'REFUNDED') {
      const places = row.order.currencyDecimalPlaces
      data.refundAmount = moneyOrZero(body.refundAmount, 'Refund', places)
      const left = roundMoney(row.order.total - row.order.refunded, places)
      if (data.refundAmount > left) throw new AppError(400, 'The refund is more than what is left of this order')
      data.restocked = body.restock === true
      await tx.order.update({ where: { id: row.orderId }, data: { refunded: roundMoney(row.order.refunded + data.refundAmount, places) } })
      if (data.restocked) {
        for (const { quantity, orderItem } of [...row.items].sort((a, b) => (a.orderItem.productId < b.orderItem.productId ? -1 : 1))) {
          await restockItem(tx, { ...orderItem, quantity }, 'RETURN_RESTOCK')
        }
      }
    }
    return serializeStoreReturn(await tx.orderReturn.update({ where: { id }, data, include: storeReturnInclude }))
  })
}
