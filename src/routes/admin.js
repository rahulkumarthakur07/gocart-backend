import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { requireAdmin } from '../middleware/auth.js'
import { encryptSecret } from '../lib/secret.js'
import { ACTIONS, logAdmin } from '../lib/admin-log.js'
import { mailOrder } from '../lib/order-mail.js'
import { cancelOrder, orderInclude } from '../lib/orders.js'
import { RETURN_STATUSES, serializeStoreReturn, storeReturnInclude } from '../lib/returns.js'
import { findCategory } from '../lib/categories.js'
import { currencySelect, getDefaultCurrency, orderCurrencySelect, roundMoney, serializeOrder } from '../lib/currency.js'
import { closedStoreWhere, isLiveStore, liveStoreWhere, serializeVendorProduct, trialWhere } from '../lib/catalog.js'
import { isOfferLive } from '../lib/pricing.js'
import { getSubscription, isLapsed, periodEndFrom, recordPeriod, withStoreLock } from '../lib/plans.js'
import { listCustomers } from '../lib/customers.js'
import { byOfferStatus, byOfferType, byPayment, byRating, byStatus, byStock, CANCELLABLE, has, oneOf, sendList, yesNo, NOT_SOLD, SOLD } from '../lib/lists.js'
import { compareSales, daySeries, during, netTotal, parsePeriod } from '../lib/analytics.js'
import { bool, date, money, text } from '../lib/validate.js'
import { getSmtpRecord, parseSmtpBody, publicSmtpSettings, sendMail } from '../lib/mail.js'
import { adminIntegrationBoard, reviewIntegrationRequest, saveIntegration } from '../lib/integrations.js'
import { getBannerRecord, parseBannerBody, publicBanner, BANNER_ID } from '../lib/banner.js'
import { saveContact } from '../lib/contact.js'
import { smsReady } from '../lib/sms.js'
import currenciesRouter from './admin-currencies.js'
import plansRouter from './admin-plans.js'
import templatesRouter from './admin-templates.js'
import storefrontsRouter from './admin-storefronts.js'
import mcpRouter from './admin-mcp.js'
import usersRouter from './admin-users.js'
import supportRouter from './admin-support.js'
import { addSettingsRoutes } from './admin-settings.js'
import { endImpersonation, startImpersonation } from '../lib/impersonation.js'
import { platformAnalytics } from '../lib/platform-analytics.js'

const SMTP_ID = 'default'

const router = Router()

router.use(...requireAdmin)
router.use('/currencies', currenciesRouter)
router.use('/templates', templatesRouter)
router.use('/storefronts', storefrontsRouter)
router.use('/plans', plansRouter)
router.use('/mcp', mcpRouter)
router.use('/users', usersRouter)
router.use('/support', supportRouter)
addSettingsRoutes(router)

const storeInclude = {
  user: { select: { id: true, name: true, email: true, image: true } },
  subscription: { include: { plan: true, requestedPlan: true } },
}

router.get(
  '/dashboard',
  asyncHandler(async (req, res) => {
    const range = parsePeriod(req.query, 'week')
    const currency = await getDefaultCurrency()
    const [products, stores, pendingStores, planRequests, orders, earning, counted, period, placed, smtp, sms] = await Promise.all([
      prisma.product.count(),
      prisma.store.count({ where: { status: 'approved' } }),
      prisma.store.count({ where: { status: 'pending' } }),
      prisma.subscription.count({ where: { requestedPlanId: { not: null } } }),
      // Cancelled orders stay in the order count but earn nothing. Revenue is in the default
      // currency: orders in others cannot be added to it, so they are only counted.
      prisma.order.count(),
      prisma.order.count({ where: { status: SOLD } }),
      prisma.order.aggregate({
        where: { status: SOLD, currencyCode: currency.code },
        _count: { _all: true },
        _sum: { total: true, refunded: true },
      }),
      compareSales({}, range, currency),
      prisma.order.findMany({
        where: { status: SOLD, createdAt: during(range) },
        select: { createdAt: true, total: true, refunded: true, status: true, currencyCode: true },
        orderBy: { createdAt: 'asc' },
      }),
      getSmtpRecord(),
      smsReady(),
    ])

    res.json({
      products,
      stores,
      pendingStores,
      planRequests,
      orders,
      // Without SMS nobody can confirm a phone number, and so nobody can order. Without email
      // nobody hears about an order, and nobody can make an account.
      smsReady: sms,
      emailReady: Boolean(smtp?.enabled),
      revenue: netTotal(counted._sum).toFixed(currency.decimalPlaces),
      otherCurrencyOrders: earning - counted._count._all,
      // The figures above are of all time. These follow the chosen dates.
      period,
      series: [...daySeries(range, placed, currency).values()].map(({ date, orders, sales }) => ({ date, orders, sales })),
      // For a storefront from before `series`.
      allOrders: placed,
    })
  }),
)

// The home page of the admins. ?range=, ?from= and ?to= choose the dates, see lib/analytics.js.
router.get('/analytics', asyncHandler(async (req, res) => res.json(await platformAnalytics(req.query))))

const storeSearch = (q) => [
  ...['name', 'username', 'email'].map((column) => ({ [column]: has(q) })),
  { user: { name: has(q) } },
  { user: { email: has(q) } },
]
const byStore = {
  created: (dir) => ({ createdAt: dir }),
  name: (dir) => ({ name: dir }),
  owner: (dir) => ({ user: { name: dir } }),
  plan: (dir) => ({ subscription: { plan: { sortOrder: dir } } }),
}
const byPlan = (planId) => ({ subscription: { planId } })

router.get(
  '/stores',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'store',
      args: { include: storeInclude },
      where: { status: req.query.status ? String(req.query.status) : 'approved' },
      search: storeSearch,
      filters: { active: yesNo({ isActive: true }, { isActive: false }), plan: byPlan },
      sorts: byStore,
      sort: ['created', 'desc'],
      extra: async () => ({ plans: await prisma.plan.findMany({ select: { id: true, name: true }, orderBy: { sortOrder: 'asc' } }) }),
    })
  }),
)

router.get(
  '/stores/pending',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'store',
      args: { include: storeInclude },
      where: { status: 'pending' },
      search: storeSearch,
      filters: { trial: yesNo(trialWhere(true), trialWhere(false)) },
      dates: 'createdAt',
      sorts: { ...byStore, trial: (dir) => ({ trialEndsAt: { sort: dir, nulls: 'last' } }) },
      sort: ['created', 'desc'],
    })
  }),
)

router.patch(
  '/stores/:id/status',
  asyncHandler(async (req, res) => {
    const status = String(req.body.status || '').toLowerCase()
    if (!['approved', 'rejected', 'pending'].includes(status)) {
      throw new AppError(400, 'status must be approved, rejected, or pending')
    }

    const store = await prisma.store.update({
      where: { id: req.params.id },
      data: {
        status,
        isActive: status === 'approved',
        // A rejected store closes at once, and stays closed when they apply again.
        ...(status === 'rejected' && { trialEndsAt: null }),
      },
      include: storeInclude,
    })

    if (status === 'approved') {
      await prisma.user.updateMany({
        // An admin who opens a store stays an admin.
        where: { id: store.userId, role: { not: 'ADMIN' } },
        data: { role: 'VENDOR' },
      })
    }

    await logAdmin(req, 'store.status', store.name, status)
    res.json(store)
  }),
)

router.patch(
  '/stores/:id/active',
  asyncHandler(async (req, res) => {
    const store = await prisma.store.findUnique({ where: { id: req.params.id } })
    if (!store) throw new AppError(404, 'Store not found')
    if (store.status !== 'approved') {
      throw new AppError(400, 'Only approved stores can be activated')
    }

    const updated = await prisma.store.update({
      where: { id: store.id },
      data: {
        isActive:
          req.body.isActive == null ? !store.isActive : Boolean(req.body.isActive),
      },
      include: storeInclude,
    })
    await logAdmin(req, 'store.active', updated.name, updated.isActive ? 'On' : 'Off')
    res.json(updated)
  }),
)

// Opens the dashboard of the store for this admin. Answers like a sign-in, { token, user }, with
// { impersonation }. The record of it is at /impersonations.
router.post('/stores/:id/impersonate', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.status(201).json(await startImpersonation(req, req.params.id))
}))

router.post('/impersonations/:id/end', asyncHandler(async (req, res) => res.json(await endImpersonation(req, req.params.id))))

router.get(
  '/impersonations',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'impersonationSession',
      args: {
        select: {
          id: true, adminName: true, vendorName: true, storeName: true, startedAt: true, expiresAt: true, endedAt: true,
          _count: { select: { actions: true } },
          actions: { select: { id: true, method: true, path: true, status: true, createdAt: true }, orderBy: { id: 'desc' }, take: 50 },
        },
      },
      search: (q) => [{ adminName: has(q) }, { vendorName: has(q) }, { storeName: has(q) }],
      dates: 'startedAt',
      sorts: { started: (dir) => ({ startedAt: dir }), admin: (dir) => ({ adminName: dir }), store: (dir) => ({ storeName: dir }) },
      sort: ['started', 'desc'],
      // Nobody closed it, so it ended by itself.
      map: (rows) => rows.map(({ _count, ...row }) => ({ ...row, changes: _count.actions, endedAt: row.endedAt ?? (row.expiresAt <= new Date() ? row.expiresAt : null) })),
    })
  }),
)

// Shoppers, plus anyone else who has ordered. Cancelled orders are counted but add no spend.
// Spend only covers orders in the default currency.
router.get(
  '/customers',
  asyncHandler(async (req, res) => {
    res.json(await listCustomers(req.query, { currency: await getDefaultCurrency(), sort: ['name', 'asc'] }))
  }),
)

router.get(
  '/products',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'product',
      args: {
        include: {
          store: {
            select: { id: true, name: true, username: true, status: true, isActive: true, trialEndsAt: true, currency: { select: currencySelect } },
          },
        },
      },
      search: (q) => [...['name', 'category', 'sku'].map((column) => ({ [column]: has(q) })), { store: { name: has(q) } }],
      filters: {
        stock: byStock,
        category: (category) => ({ category }),
        status: (value) => ({
          live: { published: true, store: liveStoreWhere() },
          offline: { published: true, store: closedStoreWhere() },
          unpublished: { published: false },
        })[value],
      },
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        name: (dir) => ({ name: dir }),
        store: (dir) => ({ store: { name: dir } }),
        category: (dir) => ({ category: dir }),
        price: (dir) => ({ price: dir }),
        quantity: (dir) => ({ quantity: dir }),
      },
      sort: ['created', 'desc'],
      map: (products) => products.map((product) => ({
        ...serializeVendorProduct(product, product.store.currency),
        isLive: product.published && isLiveStore(product.store),
      })),
      extra: async () => ({
        categories: (await prisma.category.findMany({ where: { products: { some: {} } }, select: { name: true }, orderBy: { name: 'asc' } })).map((row) => row.name),
      }),
    })
  }),
)

// Admins can only take a product down, like an offer. The vendor sees it as unpublished.
router.post(
  '/products/:id/unpublish',
  asyncHandler(async (req, res) => {
    const { name, store } = await prisma.product.update({ where: { id: req.params.id }, data: { published: false }, select: { name: true, store: { select: { name: true } } } })
    await logAdmin(req, 'product.unpublished', name, store.name)
    res.json({ ok: true })
  }),
)

const categorySelect = { id: true, name: true, isShared: true, _count: { select: { products: true, stores: true } } }
const serializeCategory = ({ _count, ...category }) => ({ ...category, products: _count.products, stores: _count.stores })

router.get(
  '/categories',
  asyncHandler(async (_req, res) => {
    const categories = await prisma.category.findMany({ select: categorySelect, orderBy: { name: 'asc' } })
    res.json(categories.map(serializeCategory))
  }),
)

router.post(
  '/categories',
  asyncHandler(async (req, res) => {
    const name = text(req.body.name, 'Category name', 60)
    const found = await findCategory(name)
    if (found?.isShared) throw new AppError(409, 'That category already exists')
    // One that a store made is opened to all stores.
    const category = found
      ? await prisma.category.update({ where: { id: found.id }, data: { name, isShared: true }, select: categorySelect })
      : await prisma.category.create({ data: { name }, select: categorySelect })
    res.status(201).json(serializeCategory(category))
  }),
)

// The database passes the new name on to the products.
router.patch(
  '/categories/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params
    const name = text(req.body.name, 'Category name', 60)
    const found = await findCategory(name)
    if (found && found.id !== id) throw new AppError(409, 'That category already exists')
    res.json(serializeCategory(await prisma.category.update({ where: { id }, data: { name }, select: categorySelect })))
  }),
)

router.delete(
  '/categories/:id',
  asyncHandler(async (req, res) => {
    if (await prisma.storeCategory.count({ where: { category: { id: req.params.id } } })) {
      throw new AppError(409, 'A store still has this category, so it cannot be deleted')
    }
    try {
      await prisma.category.delete({ where: { id: req.params.id } })
    } catch (error) {
      if (error.code === 'P2003') throw new AppError(409, 'Products still use this category, so it cannot be deleted')
      throw error
    }
    res.json({ ok: true })
  }),
)

router.get(
  '/orders',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'order',
      args: {
        select: {
          id: true,
          number: true,
          total: true,
          refunded: true,
          status: true,
          paymentMethod: true,
          createdAt: true,
          ...orderCurrencySelect,
          user: { select: { id: true, name: true, email: true, image: true } },
          store: { select: { id: true, name: true } },
          orderItems: { select: { quantity: true } },
        },
      },
      search: (q) => [{ id: has(q) }, { number: has(q) }, { purchase: { number: has(q) } }, { user: { name: has(q) } }, { user: { email: has(q) } }, { contactEmail: has(q) }, { store: { name: has(q) } }],
      filters: { status: byStatus, payment: byPayment },
      dates: 'createdAt',
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        customer: (dir) => ({ user: { name: dir } }),
        store: (dir) => ({ store: { name: dir } }),
        total: (dir) => ({ total: dir }),
        payment: (dir) => ({ paymentMethod: dir }),
        status: (dir) => ({ status: dir }),
      },
      sort: ['created', 'desc'],
      map: (orders) => orders.map(({ orderItems, ...order }) => ({
        ...serializeOrder(order),
        units: orderItems.reduce((sum, item) => sum + item.quantity, 0),
      })),
    })
  }),
)

router.get(
  '/orders/:id',
  asyncHandler(async (req, res) => {
    const order = await prisma.order.findUnique({ where: { id: req.params.id }, include: { ...orderInclude, purchase: { select: { number: true } } } })
    if (!order) throw new AppError(404, 'Order not found')
    res.json(serializeOrder(order))
  }),
)

// Everything else about an order is up to its store.
router.post(
  '/orders/:id/cancel',
  asyncHandler(async (req, res) => {
    const order = await cancelOrder({ id: req.params.id }, CANCELLABLE)
    await logAdmin(req, 'order.cancelled', order.id, order.store.name)
    res.json(order)
    mailOrder('cancelledByStore', order.id)
  }),
)

// To follow up on. The store answers its returns itself.
router.get(
  '/returns',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'orderReturn',
      args: { include: { ...storeReturnInclude, order: { select: { ...storeReturnInclude.order.select, store: { select: { id: true, name: true } } } } } },
      search: (q) => [
        { orderId: has(q) },
        { order: { user: { OR: [{ name: has(q) }, { email: has(q) }] } } },
        { order: { store: { name: has(q) } } },
      ],
      filters: { status: oneOf(RETURN_STATUSES, (status) => ({ status })) },
      dates: 'createdAt',
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        status: (dir) => ({ status: dir }),
        customer: (dir) => ({ order: { user: { name: dir } } }),
        store: (dir) => ({ order: { store: { name: dir } } }),
        refund: (dir) => ({ refundAmount: { sort: dir, nulls: 'last' } }),
      },
      sort: ['created', 'desc'],
      map: (rows) => rows.map(serializeStoreReturn),
    })
  }),
)

router.get(
  '/reviews',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'rating',
      args: {
        select: {
          id: true,
          rating: true,
          review: true,
          createdAt: true,
          user: { select: { id: true, name: true, email: true, image: true } },
          product: { select: { id: true, name: true, images: true, store: { select: { id: true, name: true } } } },
        },
      },
      search: (q) => [
        { review: has(q) },
        { user: { name: has(q) } },
        { user: { email: has(q) } },
        { product: { name: has(q) } },
        { product: { store: { name: has(q) } } },
      ],
      filters: { rating: byRating },
      dates: 'createdAt',
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        rating: (dir) => ({ rating: dir }),
        product: (dir) => ({ product: { name: dir } }),
        customer: (dir) => ({ user: { name: dir } }),
      },
      sort: ['created', 'desc'],
    })
  }),
)

router.delete(
  '/reviews/:id',
  asyncHandler(async (req, res) => {
    const { product, user } = await prisma.rating.delete({ where: { id: req.params.id }, select: { product: { select: { name: true } }, user: { select: { name: true } } } })
    await logAdmin(req, 'review.deleted', product.name, `Written by ${user.name}`)
    res.json({ ok: true })
  }),
)

router.get(
  '/coupons',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'coupon',
      id: 'code',
      search: (q) => [{ code: has(q) }, { description: has(q) }],
      filters: {
        status: (value) => ({ active: { expiresAt: { gt: new Date() } }, expired: { expiresAt: { lte: new Date() } } })[value],
        audience: (value) => ({ new: { forNewUser: true }, member: { forMember: true }, all: { forNewUser: false, forMember: false } })[value],
      },
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        code: () => [],
        discount: (dir) => ({ discount: dir }),
        expires: (dir) => ({ expiresAt: dir }),
      },
      sort: ['created', 'desc'],
    })
  }),
)

const percent = (value) => {
  const discount = money(value, 'Discount')
  if (discount > 100) throw new AppError(400, 'Discount must be between 1 and 100 percent')
  return discount
}

router.post(
  '/coupons',
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['code', 'description', 'discount', 'expiresAt'])
    const coupon = await prisma.coupon.create({
      data: {
        code: text(req.body.code, 'Code', 40).toUpperCase(),
        description: text(req.body.description, 'Description'),
        discount: percent(req.body.discount),
        forNewUser: Boolean(req.body.forNewUser),
        forMember: Boolean(req.body.forMember),
        isPublic: req.body.isPublic == null ? true : Boolean(req.body.isPublic),
        expiresAt: date(req.body.expiresAt, 'Expiry date'),
      },
    })
    await logAdmin(req, 'coupon.created', coupon.code, `${coupon.discount}%`)
    res.status(201).json(coupon)
  }),
)

// Everything but the code, which shoppers may have already. Orders keep the discount they got.
router.patch(
  '/coupons/:code',
  asyncHandler(async (req, res) => {
    const { body } = req
    const data = {}
    if (body.description !== undefined) data.description = text(body.description, 'Description')
    if (body.discount !== undefined) data.discount = percent(body.discount)
    if (body.expiresAt !== undefined) data.expiresAt = date(body.expiresAt, 'Expiry date')
    for (const [key, label] of [['forNewUser', 'For new users'], ['forMember', 'For members'], ['isPublic', 'Public']]) {
      if (body[key] !== undefined) data[key] = bool(body[key], label)
    }
    const code = req.params.code.toUpperCase()
    const before = await prisma.coupon.findUnique({ where: { code } })
    if (!before) throw new AppError(404, 'Coupon not found')
    const coupon = await prisma.coupon.update({ where: { code }, data })
    const names = { description: 'description', discount: `discount ${before.discount}% to ${coupon.discount}%`, expiresAt: 'expiry date', forNewUser: 'new users', forMember: 'members', isPublic: 'public' }
    const changed = Object.keys(data).filter((key) => String(before[key]) !== String(coupon[key]))
    if (changed.length) await logAdmin(req, 'coupon.changed', code, changed.map((key) => names[key]).join(', '))
    res.json(coupon)
  }),
)

router.delete(
  '/coupons/:code',
  asyncHandler(async (req, res) => {
    await prisma.coupon.delete({
      where: { code: req.params.code.toUpperCase() },
    })
    await logAdmin(req, 'coupon.deleted', req.params.code.toUpperCase())
    res.json({ ok: true })
  }),
)

router.get(
  '/subscriptions',
  asyncHandler(async (req, res) => {
    const plans = await prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } })
    await sendList(req, res, {
      model: 'store',
      args: { include: { ...storeInclude, _count: { select: { Product: true } } } },
      search: storeSearch,
      filters: {
        plan: byPlan,
        status: (value) => {
          const now = new Date()
          if (value === 'expired') return { subscription: { currentPeriodEnd: { lte: now } } }
          // A free plan has no end.
          const running = { OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }] }
          return ['trialing', 'active', 'past_due', 'canceled'].includes(value) ? { subscription: { status: value, ...running } } : undefined
        },
        request: yesNo({ subscription: { requestedPlanId: { not: null } } }, { NOT: { subscription: { requestedPlanId: { not: null } } } }),
      },
      sorts: {
        ...byStore,
        products: (dir) => ({ Product: { _count: dir } }),
        ends: (dir) => ({ subscription: { currentPeriodEnd: { sort: dir, nulls: 'last' } } }),
        // Open plan requests first, the newest on top.
        request: (dir) => [{ subscription: { requestedAt: { sort: dir, nulls: 'last' } } }, { createdAt: 'desc' }],
      },
      sort: req.query.page === undefined ? ['created', 'desc'] : ['request', 'desc'],
      map: (stores) => stores.map(({ _count, ...store }) => ({
        ...store,
        productCount: _count.Product,
        lapsed: store.subscription ? isLapsed(store.subscription) : false,
      })),
      extra: async () => {
        const used = await prisma.subscription.groupBy({ by: ['planId'], _count: true })
        return { plans: plans.map((plan) => ({ ...plan, stores: used.find((row) => row.planId === plan.id)?._count ?? 0 })) }
      },
      all: (stores) => ({ plans, stores }),
    })
  }),
)

// { action: 'approve' | 'decline' | 'renew' }, or { planId } and/or { status, currentPeriodEnd }.
router.patch(
  '/subscriptions/:storeId',
  asyncHandler(async (req, res) => {
    const { storeId } = req.params
    const store = await prisma.store.findUnique({ where: { id: storeId } })
    if (!store) throw new AppError(404, 'Store not found')
    const { action, planId, status, currentPeriodEnd } = req.body
    const clearRequest = { requestedPlanId: null, requestedAt: null }

    await withStoreLock(storeId, async (tx) => {
      const subscription = await getSubscription(storeId, tx)
      const data = {}

      const switchTo = async (id) => {
        const plan = await tx.plan.findUnique({ where: { id: String(id) } })
        if (!plan) throw new AppError(404, 'Plan not found')
        Object.assign(data, clearRequest, {
          planId: plan.id,
          status: 'active',
          currentPeriodEnd: plan.price === 0 ? null : periodEndFrom(),
        })
      }

      if (action === 'approve') {
        // expectedPlanId guards against approving a request the vendor has since changed.
        if (!subscription.requestedPlanId) throw new AppError(409, 'There is no plan request to approve')
        if (req.body.expectedPlanId && req.body.expectedPlanId !== subscription.requestedPlanId) {
          throw new AppError(409, 'The vendor changed this request. Reload and check it again.')
        }
        await switchTo(subscription.requestedPlanId)
      } else if (action === 'decline') {
        Object.assign(data, clearRequest)
      } else if (action === 'renew') {
        if (subscription.plan.price === 0) throw new AppError(400, 'The free plan does not need renewing')
        const from = isLapsed(subscription) ? new Date() : subscription.currentPeriodEnd ?? new Date()
        Object.assign(data, { status: 'active', currentPeriodEnd: periodEndFrom(from) })
      } else if (action !== undefined) {
        throw new AppError(400, 'action must be approve, decline, or renew')
      } else {
        if (planId !== undefined) await switchTo(planId)
        if (status !== undefined) {
          if (!['trialing', 'active', 'past_due', 'canceled'].includes(status)) {
            throw new AppError(400, 'Invalid subscription status')
          }
          data.status = status
        }
        if (currentPeriodEnd !== undefined) {
          data.currentPeriodEnd = date(currentPeriodEnd, 'Period end')
        }
      }

      const saved = await tx.subscription.update({ where: { storeId }, data, include: { plan: true } })
      // Another plan or more time. A new status or date alone is a correction.
      if (data.planId || action === 'renew') await recordPeriod(tx, saved, { isRenewal: action === 'renew', startsAt: action === 'renew' && !isLapsed(subscription) ? subscription.currentPeriodEnd ?? undefined : undefined })
    })

    const subscription = await getSubscription(storeId)
    await logAdmin(req, 'subscription.changed', store.name, `${subscription.plan.name}, ${subscription.status}`)
    res.json({ ...subscription, lapsed: isLapsed(subscription) })
  }),
)

const DEEP_DISCOUNT = 50

router.get(
  '/offers',
  asyncHandler(async (req, res) => {
    // The database cannot compare an offer with its product's price in a filter.
    const deep = req.query.review && (await prisma.$queryRaw`
      SELECT o."id" FROM "Offer" o LEFT JOIN "Product" p ON p."id" = o."productId"
      WHERE (o."type" = 'PERCENT' AND o."value" >= ${DEEP_DISCOUNT})
         OR (o."type" = 'FIXED' AND o."value" / NULLIF(p."price", 0) * 100 >= ${DEEP_DISCOUNT - 0.5})`)
    await sendList(req, res, {
      model: 'offer',
      args: {
        include: {
          store: { select: { id: true, name: true, username: true, currency: { select: currencySelect } } },
          product: { select: { id: true, name: true, price: true } },
        },
      },
      search: (q) => [{ name: has(q) }, { store: { name: has(q) } }, { product: { name: has(q) } }],
      filters: { status: byOfferStatus, type: byOfferType, review: oneOf(['yes'], () => ({ id: { in: deep.map((row) => row.id) } })) },
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        name: (dir) => ({ name: dir }),
        store: (dir) => ({ store: { name: dir } }),
        used: (dir) => ({ usedCount: dir }),
      },
      sort: ['created', 'desc'],
      map: async (offers) => {
        const totals = await prisma.$queryRaw`
          SELECT i."offer"->>'id' AS "offerId",
                 o."currencyCode" AS "code",
                 SUM((i."originalPrice" - i."price") * i."quantity") AS "discount"
          FROM "OrderItem" i
          JOIN "Order" o ON o."id" = i."orderId"
          WHERE i."offer"->>'id' = ANY(${offers.map((offer) => offer.id)}) AND o."status" NOT IN ${NOT_SOLD}
          GROUP BY 1, 2`
        // Only orders in the currency the store uses now: others cannot be added to them.
        const given = new Map(totals.map((row) => [`${row.offerId} ${row.code}`, Number(row.discount)]))
        return offers.map((offer) => {
          const percent =
            offer.type === 'PERCENT'
              ? offer.value
              : offer.product
                ? Math.round((offer.value / offer.product.price) * 100)
                : null
          return {
            ...offer,
            currency: offer.store.currency,
            isLive: isOfferLive(offer),
            discountGiven: roundMoney(given.get(`${offer.id} ${offer.store.currency.code}`), offer.store.currency.decimalPlaces),
            percent,
            needsReview: percent != null && percent >= DEEP_DISCOUNT,
          }
        })
      },
    })
  }),
)

// Admins can only pause: turning an offer on is the vendor's choice and counts against their plan.
router.post(
  '/offers/:id/pause',
  asyncHandler(async (req, res) => {
    const offer = await prisma.offer.update({
      where: { id: req.params.id },
      data: { isActive: false },
    })
    await logAdmin(req, 'offer.paused', offer.name)
    res.json({ ...offer, isLive: false })
  }),
)

router.get(
  '/smtp',
  asyncHandler(async (_req, res) => {
    const record = await getSmtpRecord()
    res.json(publicSmtpSettings(record))
  }),
)

router.put(
  '/smtp',
  asyncHandler(async (req, res) => {
    const existing = await getSmtpRecord()
    const data = parseSmtpBody(req.body, existing)
    const passwordEnc = data.password
      ? encryptSecret(data.password)
      : existing?.passwordEnc || ''

    const record = await prisma.smtpSettings.upsert({
      where: { id: SMTP_ID },
      create: {
        id: SMTP_ID,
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
  '/smtp/test',
  asyncHandler(async (req, res) => {
    const record = await getSmtpRecord()
    const to = String(req.body.to || req.user.email || '').trim().toLowerCase()
    if (!to || !to.includes('@')) {
      throw new AppError(400, 'Enter a valid test email address')
    }

    await sendMail({
      to,
      subject: 'Yetiwize SMTP test',
      text: 'This is a test email from Yetiwize. SMTP is working.',
      html: '<p>This is a test email from Yetiwize. SMTP is working.</p>',
      settings: record,
    })

    res.json({ ok: true, to })
  }),
)

router.get(
  '/integrations',
  asyncHandler(async (_req, res) => {
    res.json(await adminIntegrationBoard())
  }),
)

router.put(
  '/integrations/:key',
  asyncHandler(async (req, res) => {
    res.json(await saveIntegration(req.params.key, req.body))
  }),
)

// A request of a store, or the access it was given.
router.patch(
  '/integrations/:id',
  asyncHandler(async (req, res) => {
    res.json(await reviewIntegrationRequest(req.params.id, String(req.body.action || ''), req.body))
  }),
)

router.get(
  '/banner',
  asyncHandler(async (_req, res) => {
    res.json(publicBanner(await getBannerRecord()))
  }),
)

router.put(
  '/banner',
  asyncHandler(async (req, res) => {
    const data = parseBannerBody(req.body)
    const record = await prisma.siteBanner.upsert({
      where: { id: BANNER_ID },
      create: { id: BANNER_ID, ...data },
      update: data,
    })
    res.json(publicBanner(record))
  }),
)

router.put('/contact', asyncHandler(async (req, res) => res.json(await saveContact(req.body))))

router.get(
  '/newsletter',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'newsletterSubscriber',
      id: 'email',
      search: (q) => [{ email: has(q) }],
      dates: 'createdAt',
      sorts: { created: (dir) => ({ createdAt: dir }), email: () => [] },
      sort: ['created', 'desc'],
    })
  }),
)

router.delete(
  '/newsletter/:email',
  asyncHandler(async (req, res) => {
    const { email } = await prisma.newsletterSubscriber.delete({ where: { email: req.params.email } })
    await logAdmin(req, 'newsletter.removed', email)
    res.json({ ok: true })
  }),
)

router.get(
  '/activity',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'adminEvent',
      args: { select: { id: true, actor: true, action: true, target: true, detail: true, createdAt: true } },
      search: (q) => [{ actor: has(q) }, { target: has(q) }, { detail: has(q) }],
      filters: { action: oneOf(Object.keys(ACTIONS), (action) => ({ action })) },
      dates: 'createdAt',
      sorts: { created: (dir) => ({ createdAt: dir }), actor: (dir) => ({ actor: dir }) },
      sort: ['created', 'desc'],
      extra: () => ({ actions: ACTIONS }),
    })
  }),
)

export default router
