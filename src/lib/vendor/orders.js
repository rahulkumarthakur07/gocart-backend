// What a store does with its orders. See products.js for ctx.
import { serializeOrder } from '../currency.js'
import { AppError } from '../http.js'
import { byPayment, byStatus, has } from '../lists.js'
import { mailOrder } from '../order-mail.js'
import { cancelOrder } from '../orders.js'
import { prisma } from '../prisma.js'
import { returnsInclude } from '../returns.js'
import { contactEmail } from '../walkin.js'
import { allows } from '../staff.js'
import { optionalLink, optionalText } from '../validate.js'

export const orderInclude = {
  orderItems: { include: { product: true } },
  address: true,
  returns: returnsInclude,
  user: { select: { id: true, name: true, email: true, image: true } },
}

const ORDER_FLOW = ['ORDER_PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED']
const CANCELLABLE = ['ORDER_PLACED', 'PROCESSING']

// Staff who only ship see what goes where, not prices or the shopper's account.
const shownOrder = (order) => {
  const shown = serializeOrder(order)
  if (shown.user) shown.user = { ...shown.user, email: contactEmail(shown.user.email) }
  if (shown.address) shown.address = { ...shown.address, email: contactEmail(shown.address.email) }
  return shown
}

export function orderFor(ctx, order) {
  if (allows(ctx, 'orders.read')) return shownOrder(order)
  const { id, status, createdAt, address, orderItems, courier, trackingNumber, trackingUrl } = order
  return {
    id,
    status,
    createdAt,
    address,
    courier,
    trackingNumber,
    trackingUrl,
    orderItems: orderItems.map(({ id, productId, quantity, color, size, product }) => ({ id, productId, quantity, color, size, product: { name: product.name } })),
  }
}

export function orderList(ctx) {
  const where = { storeId: ctx.store.id }
  const seesOrders = allows(ctx, 'orders.read')
  const inAddress = (q) => ['name', 'street', 'city', 'state', 'zip', 'country', 'phone'].map((column) => ({ address: { [column]: has(q) } }))
  return {
    model: 'order',
    args: { include: orderInclude },
    where,
    // Shipping staff cannot search or sort by what orderFor() leaves out.
    search: (q) => [
      { id: has(q) },
      ...inAddress(q),
      { orderItems: { some: { product: { name: has(q) } } } },
      ...(seesOrders ? [{ user: { name: has(q) } }, { user: { email: has(q) } }, { contactEmail: has(q) }, { coupon: { path: ['code'], string_contains: q.toUpperCase() } }] : []),
    ],
    filters: { status: byStatus, ...(seesOrders && { payment: byPayment }) },
    dates: 'createdAt',
    sorts: {
      created: (dir) => ({ createdAt: dir }),
      status: (dir) => ({ status: dir }),
      name: (dir) => ({ address: { name: dir } }),
      ...(seesOrders && { total: (dir) => ({ total: dir }), customer: (dir) => ({ user: { name: dir } }), payment: (dir) => ({ paymentMethod: dir }) }),
    },
    sort: ['created', 'desc'],
    map: (orders) => orders.map((order) => orderFor(ctx, order)),
    // How many orders have each status, whatever the filters.
    extra: async () => ({
      counts: Object.fromEntries((await prisma.order.groupBy({ by: ['status'], where, _count: true })).map((row) => [row.status, row._count])),
      ...(seesOrders && { newReturns: await prisma.orderReturn.count({ where: { status: 'REQUESTED', order: where } }) }),
    }),
  }
}

export async function getOrder(ctx, id) {
  const order = await prisma.order.findFirst({ where: { id: String(id), storeId: ctx.store.id }, include: orderInclude })
  if (!order) throw new AppError(404, 'Order not found')
  return orderFor(ctx, order)
}

// What the body leaves out stays as it is; an empty value removes it.
export const parseTracking = (body) => ({
  ...(body.courier !== undefined && { courier: optionalText(body.courier, 'Courier', 80) }),
  ...(body.trackingNumber !== undefined && { trackingNumber: optionalText(body.trackingNumber, 'Tracking number', 80) }),
  ...(body.trackingUrl !== undefined && { trackingUrl: optionalLink(body.trackingUrl, 'Tracking link') }),
})

export async function moveOrder(ctx, id, body) {
  const status = String(body.status || '').toUpperCase()
  const scope = { id: String(id), storeId: ctx.store.id }
  if (status === 'CANCELLED' && !allows(ctx, 'orders.write')) {
    throw new AppError(403, 'You do not have permission to cancel orders')
  }
  if (status === 'CANCELLED') {
    const cancelled = await cancelOrder(scope, CANCELLABLE)
    mailOrder('cancelledByStore', scope.id)
    return cancelled
  }
  if (!ORDER_FLOW.includes(status)) throw new AppError(400, 'Invalid order status')

  const order = await prisma.order.findFirst({ where: scope })
  if (!order) throw new AppError(404, 'Order not found')

  // Orders only move forward. Otherwise a shipped order could be moved back and cancelled.
  const earlier = ORDER_FLOW.slice(0, ORDER_FLOW.indexOf(status))
  const { count } = await prisma.order.updateMany({
    where: { ...scope, status: { in: earlier } },
    data: { status, ...(status === 'DELIVERED' && { deliveredAt: new Date() }), ...(['SHIPPED', 'DELIVERED'].includes(status) && parseTracking(body)) },
  })
  if (!count) throw new AppError(409, `This order cannot be moved to ${status.replace('_', ' ').toLowerCase()}`)
  const moved = orderFor(ctx, await prisma.order.findUnique({ where: { id: order.id }, include: orderInclude }))
  if (status === 'SHIPPED' || status === 'DELIVERED') mailOrder(status.toLowerCase(), order.id)
  return moved
}
