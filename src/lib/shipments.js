// Parcels. Every order of a store is a parcel of its own. A courier with an API books and follows it;
// with any other the store types in what the courier gave it. The order's own status is what
// shoppers see, and a parcel moves it forward.
import { ProviderError } from '../providers/http.js'
import { AppError } from './http.js'
import { CANCELLABLE, ON_THE_WAY, ORDER_FLOW } from './lists.js'
import { mailOrder } from './order-mail.js'
import { nepaliMobile } from './phone.js'
import { prisma } from './prisma.js'
import { accountFor, sameAccount } from './provider-accounts.js'
import { getProvider, PROVIDERS } from './providers.js'
import { smsNews } from './sms-news.js'
import { optionalText, text } from './validate.js'

const ORDER_STATUS = { PICKED_UP: 'SHIPPED', IN_TRANSIT: 'SHIPPED', OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY', DELIVERED: 'DELIVERED' }
const PARCEL_STATUS = { SHIPPED: 'IN_TRANSIT', OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY', DELIVERED: 'DELIVERED' }
const active = { status: { not: 'CANCELLED' } }

// Moves an order forward, and tells the shopper. Orders only move forward: otherwise a shipped one
// could be moved back and cancelled. False when it is already there or further.
export async function advanceOrder(scope, status, tracking = {}) {
  const earlier = ORDER_FLOW.slice(0, ORDER_FLOW.indexOf(status))
  const id = await prisma.$transaction(async (tx) => {
    const { count } = await tx.order.updateMany({ where: { ...scope, status: { in: earlier } }, data: { status, ...(status === 'DELIVERED' && { deliveredAt: new Date() }), ...tracking } })
    if (!count) return null
    const order = await tx.order.findFirst({ where: scope })
    await tx.orderEvent.create({ data: { orderId: order.id, status } })
    if (ON_THE_WAY.includes(status)) await followByHand(tx, order, PARCEL_STATUS[status])
    return order.id
  })
  if (id && ON_THE_WAY.includes(status)) {
    mailOrder(status, id)
    smsNews({ SHIPPED: 'order_shipped', OUT_FOR_DELIVERY: 'order_out', DELIVERED: 'order_delivered' }[status], id)
  }
  return Boolean(id)
}

// The parcel of an order that the store sends without an API.
async function followByHand(tx, order, status) {
  const parcel = await tx.shipment.findFirst({ where: { orderId: order.id, ...active } })
  // One that was booked by API has its own news, but the store may be faster.
  if (parcel) {
    if (parcel.status === status) return
    await tx.shipment.update({ where: { id: parcel.id }, data: { status, events: { create: { status } } } })
    return
  }
  await tx.shipment.create({
    data: { orderId: order.id, storeId: order.storeId, provider: 'manual', courier: order.courier ?? '', trackingNumber: order.trackingNumber, trackingUrl: order.trackingUrl, status, events: { create: { status } } },
  })
}

// The store corrected the tracking of an order.
export const copyTracking = (orderId, { courier, ...tracking }) =>
  prisma.shipment.updateMany({ where: { orderId, provider: 'manual', ...active }, data: { ...tracking, ...(courier !== undefined && { courier: courier ?? '' }) } })

async function courierOf(key, storeId) {
  const provider = getProvider(key, 'shipping')
  if (!provider.can.create) throw new AppError(409, `Parcels cannot be booked with ${provider.name} from here. Book it with them and enter the tracking number.`)
  const account = await accountFor(key, [storeId])
  if (!account) throw new AppError(409, `Connect ${provider.name} under Shipping & Delivery first`)
  return { provider, ...account }
}

// The couriers this store can book with, or has chosen to use by hand.
export async function storeCouriers(storeId) {
  const rows = await prisma.storeIntegration.findMany({ where: { storeId, enabled: true } })
  const list = await Promise.all(PROVIDERS.filter(({ category }) => category === 'shipping').map(async ({ key, name, can, types, byHand }) => {
    if (byHand) return rows.some((row) => row.key === key) ? { key, name, books: false } : null
    const account = await accountFor(key, [storeId])
    return account && { key, name, books: can.create, types, byPlatform: !account.storeId, sandbox: account.config.sandbox }
  }))
  return list.filter(Boolean)
}

const lists = new Map()
// Where the courier delivers to. It rarely changes, so it is kept for an hour.
export async function courierPlaces(key, storeId) {
  const { provider, config } = await courierOf(key, storeId)
  const name = `${key} ${config.sandbox}`
  const known = lists.get(name)
  if (known?.until > Date.now()) return known.places
  const places = await fromCourier(() => provider.places(config))
  lists.set(name, { places, until: Date.now() + 60 * 60 * 1000 })
  return places
}

async function fromCourier(ask) {
  try {
    return await ask()
  } catch (error) {
    if (error instanceof ProviderError) throw Object.assign(new AppError(error.unreachable ? 503 : 400, error.message), { unreachable: error.unreachable })
    throw error
  }
}

// { provider, branch, type?, weight?, note? }
export async function bookShipment(store, orderId, body) {
  const { provider, config, storeId } = await courierOf(String(body.provider), store.id)
  const order = await prisma.order.findFirst({ where: { id: String(orderId), storeId: store.id }, include: { address: true, orderItems: { include: { product: { select: { name: true } } } } } })
  if (!order) throw new AppError(404, 'Order not found')
  if (!CANCELLABLE.includes(order.status)) throw new AppError(409, 'Only an order that has not been shipped can be booked')
  if (order.currencyCode !== 'NPR') throw new AppError(409, `${provider.name} only takes orders in NPR`)
  const phone = nepaliMobile(order.address.phone)
  if (!phone) throw new AppError(409, 'The phone number of this order is not a Nepali mobile number')
  const weight = body.weight === undefined || body.weight === '' ? 1 : Number(body.weight)
  if (!(weight > 0 && weight <= 100)) throw new AppError(400, 'The weight must be between 0 and 100 kg')
  const cod = order.paymentMethod === 'COD' && !order.isPaid ? order.total : 0
  const parcel = {
    name: order.address.name, phone, address: [order.address.street, order.address.city, order.address.state].filter(Boolean).join(', '),
    branch: text(body.branch, 'Branch', 80), type: body.type, weight, cod, reference: order.number, note: optionalText(body.note, 'Note', 200) ?? '',
    contents: order.orderItems.map((item) => `${item.quantity} x ${item.product.name}`).join(', ').slice(0, 200),
  }

  // The row is there first, so two clicks book one parcel.
  let shipment
  try {
    shipment = await prisma.shipment.create({ data: { orderId: order.id, storeId: store.id, provider: provider.key, byPlatform: !storeId, courier: provider.name, codAmount: cod } })
  } catch (error) {
    if (error.code === 'P2002') throw new AppError(409, 'This order has a parcel already')
    throw error
  }
  let booked
  try {
    booked = await fromCourier(() => provider.create({ config, parcel }))
  } catch (error) {
    await prisma.shipment.delete({ where: { id: shipment.id } })
    if (error.unreachable) error.message += '. Look in the portal of the courier before you try again: the parcel may be booked.'
    throw error
  }
  await prisma.$transaction([
    prisma.shipment.update({ where: { id: shipment.id }, data: { ...booked, events: { create: { status: 'BOOKED', note: `Booked with ${provider.name}` } } } }),
    prisma.order.update({ where: { id: order.id }, data: { courier: provider.name, trackingNumber: booked.trackingNumber } }),
  ])
  await advanceOrder({ id: order.id, storeId: store.id }, 'READY_FOR_DISPATCH')
}

async function follow(shipment, { status, note }) {
  const changed = status !== shipment.status
  await prisma.shipment.update({ where: { id: shipment.id }, data: { lastSyncedAt: new Date(), ...(changed && { status, events: { create: { status, note } } }) } })
  if (changed && ORDER_STATUS[status]) await advanceOrder({ id: shipment.orderId }, ORDER_STATUS[status])
}

async function sync(shipments) {
  const [{ provider: key, storeId, byPlatform }] = shipments
  const config = await sameAccount(key, byPlatform ? null : storeId)
  if (!config) return
  const news = await getProvider(key).track(config, shipments.map(({ externalId }) => externalId))
  for (const shipment of shipments) {
    const last = news.find(({ externalId }) => externalId === shipment.externalId)
    if (last) await follow(shipment, last)
  }
}

export async function refreshShipment(storeId, orderId) {
  const shipment = await prisma.shipment.findFirst({ where: { orderId: String(orderId), storeId, externalId: { not: null }, ...active } })
  if (!shipment) throw new AppError(404, 'This order has no parcel to follow')
  await fromCourier(() => sync([shipment]))
}

// Forgets the booking, so that the order can be sent in another way. No courier here has a
// documented call to cancel, so the store does that in the portal of the courier.
export async function cancelShipment(storeId, orderId) {
  const order = await prisma.order.findFirst({ where: { id: String(orderId), storeId, status: { in: CANCELLABLE } } })
  if (!order) throw new AppError(409, 'The parcel of this order is already on its way')
  const { count } = await prisma.shipment.updateMany({ where: { orderId: order.id, ...active }, data: { status: 'CANCELLED' } })
  if (!count) throw new AppError(404, 'This order has no parcel')
  await prisma.order.update({ where: { id: order.id }, data: { courier: null, trackingNumber: null, trackingUrl: null } })
}

// Every parcel on its way is looked up twice an hour. The couriers do not sign their webhooks, so
// asking them is what can be trusted.
export async function sweepShipments() {
  const due = { externalId: { not: null }, status: { notIn: ['DELIVERED', 'CANCELLED'] }, OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: new Date(Date.now() - 30 * 60 * 1000) } }], createdAt: { gt: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000) } }
  const rows = await prisma.shipment.findMany({ where: due, orderBy: { lastSyncedAt: { sort: 'asc', nulls: 'first' } }, take: 100 })
  // Marked first: another process of this API then leaves them alone.
  await prisma.shipment.updateMany({ where: { id: { in: rows.map(({ id }) => id) } }, data: { lastSyncedAt: new Date() } })
  const accounts = Map.groupBy(rows, ({ provider, byPlatform, storeId }) => `${provider} ${byPlatform ? '' : storeId}`)
  for (const shipments of accounts.values()) await sync(shipments).catch((error) => console.error('[Yetiwize parcels]', error.message))
}
