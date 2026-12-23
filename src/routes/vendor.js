import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { serializeVendorProduct } from '../lib/catalog.js'
import { currencySelect, lockActiveCurrency, orderCurrencySelect, roundMoney, serializeOrder } from '../lib/currency.js'
import { cancelOrder } from '../lib/orders.js'
import { isOfferLive } from '../lib/pricing.js'
import {
  assertCanActivateOffer,
  assertCanAddProduct,
  assertCanAddStaff,
  assertFeature,
  getEffectivePlan,
  getSubscription,
  getUsage,
  isLapsed,
  periodEndFrom,
  withStoreLock,
} from '../lib/plans.js'
import { sendStaffInvite, getStoreSmtpRecord, parseSmtpBody, publicSmtpSettings, sendMail } from '../lib/mail.js'
import { encryptSecret } from '../lib/secret.js'
import {
  assertIntegrationAllowed,
  catalogForStore,
  requestIntegration,
} from '../lib/integrations.js'
import { allows, can, ownerOnly, parseStaffAccess, PERMISSIONS, ROLE_PERMISSIONS } from '../lib/staff.js'
import { bool, date, email, image, integer, money, text } from '../lib/validate.js'
import { requireVendorStore } from '../middleware/auth.js'

const router = Router()

// Every query below is scoped by req.store.id. A storeId sent by the client is never read.
// Every route also says who may use it: can(...) for staff with a permission, or ownerOnly.
router.use(...requireVendorStore)

const orderInclude = {
  orderItems: { include: { product: true } },
  address: true,
  user: { select: { id: true, name: true, email: true, image: true } },
}

const ORDER_FLOW = ['ORDER_PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED']
const CANCELLABLE = ['ORDER_PLACED', 'PROCESSING']

// Totals only count orders in the currency the store uses now. The others, from before a
// switch, are reported as otherCurrencyOrders.
const inCurrency = (req) => ({ storeId: req.store.id, status: { not: 'CANCELLED' }, currencyCode: req.store.currency.code })
const inOtherCurrency = (req) => ({ ...inCurrency(req), currencyCode: { not: req.store.currency.code } })

function parseProduct({ body, store }, existing) {
  const places = store.currency.decimalPlaces
  const data = {}
  const has = (field) => !existing || body[field] !== undefined
  if (has('name')) data.name = text(body.name, 'Name', 150)
  if (has('description')) data.description = text(body.description, 'Description', 5000)
  if (has('category')) data.category = text(body.category, 'Category', 60)
  if (has('mrp')) data.mrp = money(body.mrp, 'Actual price', places)
  if (has('price')) data.price = money(body.price, 'Offer price', places)
  if (has('quantity')) data.quantity = integer(body.quantity ?? 0, 'Quantity')
  if (body.lowStockThreshold !== undefined) {
    data.lowStockThreshold = integer(body.lowStockThreshold, 'Low stock level')
  }
  if (body.sku !== undefined) data.sku = String(body.sku ?? '').trim().slice(0, 60) || null
  if (body.published !== undefined) data.published = bool(body.published, 'published')
  if (body.images !== undefined) {
    if (!Array.isArray(body.images) || body.images.length > 4) {
      throw new AppError(400, 'A product can have up to 4 images')
    }
    data.images = body.images.map((value) => image(value))
  }
  if ((data.price ?? existing?.price) > (data.mrp ?? existing?.mrp)) {
    throw new AppError(400, 'Offer price cannot be higher than the actual price')
  }
  return data
}

async function assertCategory(name) {
  if (name !== undefined && !(await prisma.category.findUnique({ where: { name } }))) {
    throw new AppError(400, 'Choose a category from the list')
  }
}

async function findOwned(model, req, label) {
  const record = await prisma[model].findFirst({
    where: { id: req.params.id, storeId: req.store.id },
  })
  if (!record) throw new AppError(404, `${label} not found`)
  return record
}

// Saves a product and records the stock change, if any. The row stays locked in between,
// so a sale at the same moment cannot make the recorded change wrong.
function saveProduct(id, data, adjust = 0) {
  return prisma.$transaction(async (tx) => {
    const [current] = await tx.$queryRaw`SELECT "quantity" FROM "Product" WHERE "id" = ${id} FOR UPDATE`
    if (!current) throw new AppError(404, 'Product not found')
    const quantity = (data.quantity ?? current.quantity) + adjust
    if (quantity < 0) throw new AppError(409, 'Stock cannot go below 0')

    const product = await tx.product.update({ where: { id }, data: { ...data, quantity } })
    if (quantity !== current.quantity) {
      await tx.stockMovement.create({
        data: { productId: id, type: 'ADJUSTMENT', change: quantity - current.quantity, quantityAfter: quantity },
      })
    }
    return product
  })
}

// Open to all staff, but a part they have no permission for is null.
router.get(
  '/dashboard',
  can(...PERMISSIONS),
  asyncHandler(async (req, res) => {
    const storeId = req.store.id
    const owner = !req.staff
    const seesProducts = allows(req, 'products.read', 'inventory.read')
    const [products, totalOrders, revenue, otherCurrencyOrders, ratings, plan] = await Promise.all([
      prisma.product.findMany({
        where: { storeId },
        select: { id: true, name: true, quantity: true, lowStockThreshold: true, published: true },
        orderBy: { quantity: 'asc' },
      }),
      prisma.order.count({ where: { storeId } }),
      prisma.order.aggregate({ where: inCurrency(req), _sum: { total: true } }),
      prisma.order.count({ where: inOtherCurrency(req) }),
      prisma.rating.findMany({
        where: { product: { storeId } },
        include: {
          user: { select: { name: true, image: true } },
          product: { select: { id: true, name: true, category: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      getEffectivePlan(storeId),
    ])
    const low = products.filter((p) => p.quantity <= p.lowStockThreshold)

    res.json({
      totalProducts: seesProducts ? products.length : null,
      totalOrders: allows(req, 'orders.read') ? totalOrders : null,
      totalEarnings: owner ? roundMoney(revenue._sum.total, req.store.currency.decimalPlaces) : null,
      otherCurrencyOrders: owner ? otherCurrencyOrders : null,
      currency: req.store.currency,
      lowStock: seesProducts ? low.length : null,
      // Naming the products is the plan's inventory alert; the count is for everyone.
      lowStockProducts: plan.inventoryAlerts && seesProducts ? low : [],
      features: {
        inventoryAlerts: plan.inventoryAlerts,
        salesReports: owner && plan.salesReports,
        advancedReports: owner && plan.advancedReports,
      },
      ratings: allows(req, 'reviews.read') ? ratings : null,
    })
  }),
)

router.get(
  '/reports',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const plan = await assertFeature(req.store.id, 'salesReports', 'Sales reports')
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    const otherCurrencyOrders = await prisma.order.count({ where: { ...inOtherCurrency(req), createdAt: { gte: since } } })
    const orders = await prisma.order.findMany({
      where: { ...inCurrency(req), createdAt: { gte: since } },
      select: {
        createdAt: true,
        total: true,
        offerDiscount: true,
        couponDiscount: true,
        ...(plan.advancedReports
          ? { orderItems: { include: { product: { select: { name: true } } } } }
          : {}),
      },
      orderBy: { createdAt: 'asc' },
    })
    const places = req.store.currency.decimalPlaces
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

    res.json({
      days: 30,
      currency: req.store.currency,
      otherCurrencyOrders,
      revenue: sum('total'),
      offerDiscount: sum('offerDiscount'),
      couponDiscount: sum('couponDiscount'),
      orders: orders.map(({ createdAt, total }) => ({ createdAt, total })),
      topProducts,
    })
  }),
)

const listProducts = asyncHandler(async (req, res) => {
  const products = await prisma.product.findMany({
    where: { storeId: req.store.id },
    orderBy: { createdAt: 'desc' },
  })
  res.json(products.map((product) => serializeVendorProduct(product, req.store.currency)))
})
router.get('/products', can('products.read'), listProducts)
router.get('/inventory', can('inventory.read'), listProducts)

router.post(
  '/products',
  can('products.write'),
  asyncHandler(async (req, res) => {
    const data = parseProduct(req)
    await assertCategory(data.category)
    const product = await withStoreLock(req.store.id, async (tx) => {
      await assertCanAddProduct(req.store.id, tx)
      return tx.product.create({
        data: {
          images: [],
          ...data,
          storeId: req.store.id,
          ...(data.quantity
            ? { movements: { create: { type: 'ADJUSTMENT', change: data.quantity, quantityAfter: data.quantity } } }
            : {}),
        },
      })
    })
    res.status(201).json(serializeVendorProduct(product, req.store.currency))
  }),
)

router.patch(
  '/products/:id',
  can('products.write'),
  asyncHandler(async (req, res) => {
    const product = await findOwned('product', req, 'Product')
    const data = parseProduct(req, product)
    const movesStock = ['quantity', 'lowStockThreshold'].some((key) => data[key] !== undefined && data[key] !== product[key])
    if (movesStock && !allows(req, 'inventory.write')) {
      throw new AppError(403, 'You do not have permission to change stock')
    }
    await assertCategory(data.category)
    const updated = await saveProduct(product.id, data)
    res.json(serializeVendorProduct(updated, req.store.currency))
  }),
)

// One product with its sales and stock history. Low stock is on the product for every
// plan; lowStockAlert is the plan's inventory alert. Sales name customers, so they need
// orders.read and are null without it.
router.get(
  '/inventory/:id',
  can('inventory.read'),
  asyncHandler(async (req, res) => {
    const product = await findOwned('product', req, 'Product')
    const storeId = req.store.id
    const [items, movements, plan] = await Promise.all([
      prisma.orderItem.findMany({
        where: { productId: product.id, order: { storeId } },
        select: {
          quantity: true,
          price: true,
          order: { select: { id: true, createdAt: true, status: true, user: { select: { name: true } }, ...orderCurrencySelect } },
        },
        orderBy: { order: { createdAt: 'desc' } },
      }),
      prisma.stockMovement.findMany({
        where: { productId: product.id, product: { storeId } },
        select: { id: true, type: true, change: true, quantityAfter: true, orderId: true, createdAt: true },
        orderBy: { id: 'desc' },
      }),
      getEffectivePlan(storeId),
    ])
    const serialized = serializeVendorProduct(product, req.store.currency)
    res.json({
      product: serialized,
      lowStockAlert: plan.inventoryAlerts && serialized.lowStock,
      sales: !allows(req, 'orders.read') ? null : items.map(({ quantity, price, order }) => ({
        orderId: order.id,
        createdAt: order.createdAt,
        customer: order.user.name,
        quantity,
        price,
        currency: serializeOrder(order).currency,
        status: order.status,
      })),
      movements,
    })
  }),
)

// Sets an exact count ({ quantity }) or moves it ({ adjust }). Prefer adjust when
// orders may be arriving at the same time.
router.patch(
  '/inventory/:id',
  can('inventory.write'),
  asyncHandler(async (req, res) => {
    const product = await findOwned('product', req, 'Product')
    const data = {}
    if (req.body.lowStockThreshold !== undefined) {
      data.lowStockThreshold = integer(req.body.lowStockThreshold, 'Low stock level')
    }
    let adjust = 0
    if (req.body.adjust !== undefined) {
      adjust = integer(req.body.adjust, 'Adjustment', { min: -1_000_000 })
    } else if (req.body.quantity !== undefined) {
      data.quantity = integer(req.body.quantity, 'Quantity')
    }
    res.json(serializeVendorProduct(await saveProduct(product.id, data, adjust), req.store.currency))
  }),
)

router.delete(
  '/products/:id',
  can('products.write'),
  asyncHandler(async (req, res) => {
    const product = await findOwned('product', req, 'Product')
    const orders = await prisma.orderItem.count({ where: { productId: product.id } })
    if (orders) {
      throw new AppError(409, 'This product has orders, so it cannot be deleted. Unpublish it instead.')
    }
    await prisma.product.delete({ where: { id: product.id } })
    res.json({ ok: true })
  }),
)

// Staff who only ship see what goes where, not prices or the shopper's account.
function orderFor(req, order) {
  if (allows(req, 'orders.read')) return serializeOrder(order)
  const { id, status, createdAt, address, orderItems } = order
  return {
    id,
    status,
    createdAt,
    address,
    orderItems: orderItems.map(({ productId, quantity, product }) => ({ productId, quantity, product: { name: product.name } })),
  }
}

router.get(
  '/orders',
  can('orders.read', 'shipping.write'),
  asyncHandler(async (req, res) => {
    const orders = await prisma.order.findMany({
      where: { storeId: req.store.id },
      include: orderInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(orders.map((order) => orderFor(req, order)))
  }),
)

// Shipping staff can move an order forward. Cancelling needs orders.write.
router.patch(
  '/orders/:id/status',
  can('orders.write', 'shipping.write'),
  asyncHandler(async (req, res) => {
    const status = String(req.body.status || '').toUpperCase()
    const scope = { id: req.params.id, storeId: req.store.id }
    if (status === 'CANCELLED' && !allows(req, 'orders.write')) {
      throw new AppError(403, 'You do not have permission to cancel orders')
    }
    if (status === 'CANCELLED') return res.json(await cancelOrder(scope, CANCELLABLE))
    if (!ORDER_FLOW.includes(status)) throw new AppError(400, 'Invalid order status')

    const order = await prisma.order.findFirst({ where: scope })
    if (!order) throw new AppError(404, 'Order not found')

    // Orders only move forward. Otherwise a shipped order could be moved back and cancelled.
    const earlier = ORDER_FLOW.slice(0, ORDER_FLOW.indexOf(status))
    const { count } = await prisma.order.updateMany({
      where: { ...scope, status: { in: earlier } },
      data: { status },
    })
    if (!count) throw new AppError(409, `This order cannot be moved to ${status.replace('_', ' ').toLowerCase()}`)
    res.json(orderFor(req, await prisma.order.findUnique({ where: { id: order.id }, include: orderInclude })))
  }),
)

// Everyone who has ordered from this store. The counts cover this store's orders only;
// cancelled orders are counted but add no spend.
router.get(
  '/customers',
  can('customers.read'),
  asyncHandler(async (req, res) => {
    const storeId = req.store.id
    const [users, orders, spend, others] = await Promise.all([
      prisma.user.findMany({
        where: { buyerOrders: { some: { storeId } } },
        select: { id: true, name: true, email: true, image: true },
      }),
      prisma.order.groupBy({ by: ['userId'], where: { storeId }, _count: true, _max: { createdAt: true } }),
      prisma.order.groupBy({ by: ['userId'], where: inCurrency(req), _sum: { total: true } }),
      prisma.order.groupBy({ by: ['userId'], where: inOtherCurrency(req), _count: true }),
    ])
    const ordersOf = new Map(orders.map((row) => [row.userId, row]))
    const spentBy = new Map(spend.map((row) => [row.userId, row._sum.total]))
    const othersBy = new Map(others.map((row) => [row.userId, row._count]))

    res.json(
      users
        .map((user) => ({
          ...user,
          orders: ordersOf.get(user.id)?._count || 0,
          lastOrderAt: ordersOf.get(user.id)?._max.createdAt || null,
          spent: roundMoney(spentBy.get(user.id), req.store.currency.decimalPlaces),
          currency: req.store.currency,
          otherCurrencyOrders: othersBy.get(user.id) || 0,
        }))
        .sort((a, b) => b.lastOrderAt - a.lastOrderAt),
    )
  }),
)

const reviewSelect = {
  id: true,
  rating: true,
  review: true,
  createdAt: true,
  reply: true,
  repliedAt: true,
  user: { select: { name: true, image: true } },
  product: { select: { id: true, name: true, images: true } },
}

router.get(
  '/reviews',
  can('reviews.read'),
  asyncHandler(async (req, res) => {
    const reviews = await prisma.rating.findMany({
      where: { product: { storeId: req.store.id } },
      select: reviewSelect,
      orderBy: { createdAt: 'desc' },
    })
    res.json(reviews)
  }),
)

// The reply is public. An empty one removes it.
router.patch(
  '/reviews/:id',
  can('reviews.reply'),
  asyncHandler(async (req, res) => {
    const review = await prisma.rating.findFirst({
      where: { id: req.params.id, product: { storeId: req.store.id } },
    })
    if (!review) throw new AppError(404, 'Review not found')
    const reply = req.body.reply ? text(req.body.reply, 'Reply', 1000) : null
    res.json(
      await prisma.rating.update({
        where: { id: review.id },
        data: { reply, repliedAt: reply && new Date() },
        select: reviewSelect,
      }),
    )
  }),
)

// What the store's orders are worth. It says nothing about money received: there are no
// payouts yet, and nothing marks a cash order as paid.
router.get(
  '/earnings',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const rows = await prisma.order.findMany({
      where: { storeId: req.store.id, status: { not: 'CANCELLED' } },
      select: {
        id: true,
        createdAt: true,
        status: true,
        paymentMethod: true,
        subtotal: true,
        offerDiscount: true,
        couponDiscount: true,
        total: true,
        ...orderCurrencySelect,
      },
      orderBy: { createdAt: 'desc' },
    })
    const { currency } = req.store
    const orders = rows.map(serializeOrder)
    const counted = orders.filter((order) => order.currency.code === currency.code)
    const sum = (list) => roundMoney(list.reduce((n, order) => n + order.total, 0), currency.decimalPlaces)
    const delivered = counted.filter((order) => order.status === 'DELIVERED')
    res.json({
      currency,
      otherCurrencyOrders: orders.length - counted.length,
      total: sum(counted),
      delivered: sum(delivered),
      inProgress: sum(counted.filter((order) => order.status !== 'DELIVERED')),
      deliveredOrders: delivered.length,
      orders,
    })
  }),
)

const offerInclude = { product: { select: { id: true, name: true, price: true } } }
const serializeOffer = (offer, currency) => ({ ...offer, currency, isLive: isOfferLive(offer) })

async function parseOffer(req, existing) {
  const { body } = req
  const data = {}
  const has = (field) => !existing || body[field] !== undefined
  if (has('name')) data.name = text(body.name, 'Name', 80)
  if (has('type')) {
    data.type = String(body.type || '').toUpperCase()
    if (!['PERCENT', 'FIXED'].includes(data.type)) {
      throw new AppError(400, 'Offer type must be PERCENT or FIXED')
    }
  }
  if (has('value')) {
    const fixed = (data.type ?? existing?.type) === 'FIXED'
    data.value = money(body.value, 'Discount', fixed ? req.store.currency.decimalPlaces : 2)
  }
  if (body.startsAt !== undefined) data.startsAt = date(body.startsAt, 'Start date')
  if (has('endsAt')) data.endsAt = date(body.endsAt, 'End date')
  if (body.isActive !== undefined) data.isActive = bool(body.isActive, 'isActive')
  if (body.maxUses !== undefined) {
    data.maxUses = body.maxUses === null || body.maxUses === '' ? null : integer(body.maxUses, 'Max uses', { min: 1 })
  }
  if (body.productId !== undefined) {
    data.productId = body.productId ? String(body.productId) : null
  }

  const merged = { startsAt: new Date(), productId: null, ...existing, ...data }
  if (merged.type === 'PERCENT' && merged.value >= 100) {
    throw new AppError(400, 'A percent offer must be below 100')
  }
  if (merged.endsAt <= merged.startsAt) throw new AppError(400, 'End date must be after the start date')
  if (merged.productId) {
    const product = await prisma.product.findFirst({
      where: { id: merged.productId, storeId: req.store.id },
    })
    if (!product) throw new AppError(404, 'Product not found')
    if (merged.type === 'FIXED' && merged.value >= product.price) {
      throw new AppError(400, 'The discount must be less than the product price')
    }
  }
  return { data, merged }
}

router.get(
  '/offers',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const offers = await prisma.offer.findMany({
      where: { storeId: req.store.id },
      include: offerInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(offers.map((offer) => serializeOffer(offer, req.store.currency)))
  }),
)

router.post(
  '/offers',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const { data } = await parseOffer(req)
    if (data.endsAt <= new Date()) throw new AppError(400, 'End date must be in the future')
    const offer = await withStoreLock(req.store.id, async (tx) => {
      if (data.isActive !== false) await assertCanActivateOffer(req.store.id, tx)
      return tx.offer.create({
        data: { ...data, storeId: req.store.id },
        include: offerInclude,
      })
    })
    res.status(201).json(serializeOffer(offer, req.store.currency))
  }),
)

router.patch(
  '/offers/:id',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await findOwned('offer', req, 'Offer')
    const updated = await withStoreLock(req.store.id, async (tx) => {
      const existing = await tx.offer.findUniqueOrThrow({ where: { id: req.params.id } })
      const { data, merged } = await parseOffer(req, existing)
      // Turning an offer on, or extending one that ended, takes a slot. Editing one that
      // already holds a slot does not.
      const now = new Date()
      const heldSlot = existing.isActive && existing.endsAt > now
      if (!heldSlot && merged.isActive && merged.endsAt > now) {
        await assertCanActivateOffer(req.store.id, tx, existing.id)
      }
      return tx.offer.update({ where: { id: existing.id }, data, include: offerInclude })
    })
    res.json(serializeOffer(updated, req.store.currency))
  }),
)

router.delete(
  '/offers/:id',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const offer = await findOwned('offer', req, 'Offer')
    await prisma.offer.delete({ where: { id: offer.id } })
    res.json({ ok: true })
  }),
)

async function billing(storeId) {
  const [subscription, effectivePlan, usage, plans] = await Promise.all([
    getSubscription(storeId),
    getEffectivePlan(storeId),
    getUsage(storeId),
    prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } }),
  ])
  return {
    plan: subscription.plan,
    effectivePlan,
    status: subscription.status,
    lapsed: isLapsed(subscription),
    currentPeriodEnd: subscription.currentPeriodEnd,
    requestedPlan: subscription.requestedPlan,
    requestedAt: subscription.requestedAt,
    usage,
    plans,
  }
}

router.get(
  '/billing',
  ownerOnly,
  asyncHandler(async (req, res) => {
    res.json(await billing(req.store.id))
  }),
)

// A more expensive plan is only requested: an admin applies it once payment is settled.
// A cheaper plan applies at once. Stripe Checkout would replace the request step.
router.post(
  '/billing/plan',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const storeId = req.store.id
    const plan = await prisma.plan.findUnique({ where: { id: String(req.body.planId || '') } })
    if (!plan) throw new AppError(404, 'Plan not found')

    await withStoreLock(storeId, async (tx) => {
      const subscription = await getSubscription(storeId, tx)
      const lapsed = isLapsed(subscription)
      if (subscription.planId === plan.id && !lapsed) {
        throw new AppError(400, `You are already on the ${plan.name} plan`)
      }
      const free = plan.price === 0
      const cheaper = plan.price < subscription.plan.price && !lapsed
      await tx.subscription.update({
        where: { storeId },
        data:
          free || cheaper
            ? {
                planId: plan.id,
                status: free ? 'active' : subscription.status,
                currentPeriodEnd: free ? null : subscription.currentPeriodEnd ?? periodEndFrom(),
                requestedPlanId: null,
                requestedAt: null,
              }
            : { requestedPlanId: plan.id, requestedAt: new Date() },
      })
    })
    res.json(await billing(storeId))
  }),
)

router.delete(
  '/billing/request',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await prisma.subscription.updateMany({
      where: { storeId: req.store.id },
      data: { requestedPlanId: null, requestedAt: null },
    })
    res.json(await billing(req.store.id))
  }),
)

// For the price labels on forms. Everyone who works in the store may read it.
router.get('/currency', can(...PERMISSIONS), (req, res) => {
  res.json(req.store.currency)
})

router.get('/store', ownerOnly, (req, res) => {
  res.json({ ...req.store, slug: req.store.username })
})

// The username is the public URL, so it cannot be changed here. A new currency changes no
// price: 29 stays 29.
router.patch(
  '/store',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const { body } = req
    const data = {}
    if (body.name !== undefined) data.name = text(body.name, 'Name', 80)
    if (body.description !== undefined) data.description = text(body.description, 'Description', 2000)
    if (body.email !== undefined) data.email = email(body.email)
    if (body.contact !== undefined) data.contact = text(body.contact, 'Contact', 40)
    if (body.address !== undefined) data.address = text(body.address, 'Address', 300)
    if (body.logo !== undefined) data.logo = body.logo ? image(body.logo, 'Logo') : ''
    const store = await prisma.$transaction(async (tx) => {
      if (body.currency !== undefined) data.currencyId = await lockActiveCurrency(tx, String(body.currency))
      return tx.store.update({
        where: { id: req.store.id },
        data,
        include: { currency: { select: currencySelect } },
      })
    })
    res.json({ ...store, slug: store.username })
  }),
)

const staffSelect = {
  id: true,
  email: true,
  role: true,
  permissions: true,
  createdAt: true,
  joinedAt: true,
  user: { select: { name: true, image: true } },
}

// Where invited people go. CORS_ORIGIN already names the storefront.
function inviteLink() {
  const site = process.env.FRONTEND_URL || String(process.env.CORS_ORIGIN || '').split(',')[0].trim()
  return `${(/^https?:/.test(site) ? site : 'http://localhost:3000').replace(/\/$/, '')}/staff-invite`
}

router.get(
  '/staff',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const [members, plan] = await Promise.all([
      prisma.staffMember.findMany({
        where: { storeId: req.store.id },
        select: staffSelect,
        orderBy: { createdAt: 'asc' },
      }),
      getEffectivePlan(req.store.id),
    ])
    res.json({ members, maxStaff: plan.maxStaff, permissions: PERMISSIONS, roles: ROLE_PERMISSIONS })
  }),
)

router.post(
  '/staff',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const address = email(req.body.email).toLowerCase()
    const access = parseStaffAccess(req.body)
    if (address === req.user.email) throw new AppError(400, 'You already own this store')
    const member = await withStoreLock(req.store.id, async (tx) => {
      const where = { storeId_email: { storeId: req.store.id, email: address } }
      if (await tx.staffMember.findUnique({ where })) throw new AppError(409, 'You already invited this email address')
      await assertCanAddStaff(req.store.id, tx)
      return tx.staffMember.create({ data: { ...access, email: address, storeId: req.store.id }, select: staffSelect })
    })
    const { sent } = await sendStaffInvite(address, req.store.name, inviteLink(), req.store.id)
    res.status(201).json({ ...member, emailSent: sent })
  }),
)

router.patch(
  '/staff/:id',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const member = await findOwned('staffMember', req, 'Staff member')
    const data = parseStaffAccess(req.body, member)
    res.json(await prisma.staffMember.update({ where: { id: member.id }, data, select: staffSelect }))
  }),
)

// Permissions are read on every request, so access ends at once.
router.delete(
  '/staff/:id',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const member = await findOwned('staffMember', req, 'Staff member')
    await prisma.staffMember.delete({ where: { id: member.id } })
    res.json({ ok: true })
  }),
)

router.get(
  '/integrations',
  ownerOnly,
  asyncHandler(async (req, res) => {
    res.json(await catalogForStore(req.store.id))
  }),
)

router.get(
  '/integrations/smtp',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await assertIntegrationAllowed(req.store.id, 'smtp')
    const record = await getStoreSmtpRecord(req.store.id)
    res.json({
      ...publicSmtpSettings(record),
      fromName: record?.fromName || req.store.name,
    })
  }),
)

router.put(
  '/integrations/smtp',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await assertIntegrationAllowed(req.store.id, 'smtp')
    const existing = await getStoreSmtpRecord(req.store.id)
    const data = parseSmtpBody(req.body, existing, req.store.name)
    const passwordEnc = data.password ? encryptSecret(data.password) : existing?.passwordEnc || ''
    const record = await prisma.storeSmtp.upsert({
      where: { storeId: req.store.id },
      create: {
        storeId: req.store.id,
        enabled: data.enabled,
        host: data.host,
        port: data.port,
        secure: data.secure,
        username: data.username,
        passwordEnc,
        fromEmail: data.fromEmail,
        fromName: data.fromName,
      },
      update: {
        enabled: data.enabled,
        host: data.host,
        port: data.port,
        secure: data.secure,
        username: data.username,
        passwordEnc,
        fromEmail: data.fromEmail,
        fromName: data.fromName,
      },
    })
    res.json(publicSmtpSettings(record))
  }),
)

router.post(
  '/integrations/smtp/test',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await assertIntegrationAllowed(req.store.id, 'smtp')
    const record = await getStoreSmtpRecord(req.store.id)
    const to = String(req.body.to || req.user.email || '').trim().toLowerCase()
    if (!to || !to.includes('@')) {
      throw new AppError(400, 'Enter a valid test email address')
    }
    await sendMail({
      to,
      subject: `${req.store.name} SMTP test`,
      text: `This is a test email from ${req.store.name}. SMTP is working.`,
      html: `<p>This is a test email from ${req.store.name}. SMTP is working.</p>`,
      settings: record,
    })
    res.json({ ok: true, to })
  }),
)

router.post(
  '/integrations/:key/request',
  ownerOnly,
  asyncHandler(async (req, res) => {
    res.status(201).json(await requestIntegration(req.store.id, req.params.key))
  }),
)

export default router
