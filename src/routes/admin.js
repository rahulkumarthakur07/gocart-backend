import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { requireAdmin } from '../middleware/auth.js'
import { encryptSecret } from '../lib/secret.js'
import { currencySelect, getDefaultCurrency, orderCurrencySelect, roundMoney, serializeOrder } from '../lib/currency.js'
import { isLiveStore, serializeVendorProduct } from '../lib/catalog.js'
import { isOfferLive } from '../lib/pricing.js'
import { getSubscription, isLapsed, periodEndFrom, withStoreLock } from '../lib/plans.js'
import { date, money, text } from '../lib/validate.js'
import { getSmtpRecord, parseSmtpBody, publicSmtpSettings, sendMail } from '../lib/mail.js'
import { adminIntegrationBoard, reviewIntegrationRequest } from '../lib/integrations.js'
import { getBannerRecord, parseBannerBody, publicBanner, BANNER_ID } from '../lib/banner.js'
import currenciesRouter from './admin-currencies.js'

const SMTP_ID = 'default'

const router = Router()

router.use(...requireAdmin)
router.use('/currencies', currenciesRouter)

const storeInclude = {
  user: { select: { id: true, name: true, email: true, image: true } },
  subscription: { include: { plan: true, requestedPlan: true } },
}

router.get(
  '/dashboard',
  asyncHandler(async (_req, res) => {
    const [products, stores, pendingStores, planRequests, orders, currency] = await Promise.all([
      prisma.product.count(),
      prisma.store.count({ where: { status: 'approved' } }),
      prisma.store.count({ where: { status: 'pending' } }),
      prisma.subscription.count({ where: { requestedPlanId: { not: null } } }),
      prisma.order.findMany({
        select: { createdAt: true, total: true, status: true, currencyCode: true },
        orderBy: { createdAt: 'asc' },
      }),
      getDefaultCurrency(),
    ])

    // Cancelled orders stay in the order count but earn nothing. Revenue is in the default
    // currency: orders in others cannot be added to it, so they are only counted.
    const earning = orders.filter((order) => order.status !== 'CANCELLED')
    const counted = earning.filter((order) => order.currencyCode === currency.code)
    const revenue = counted.reduce((sum, order) => sum + order.total, 0)

    res.json({
      products,
      stores,
      pendingStores,
      planRequests,
      orders: orders.length,
      revenue: revenue.toFixed(currency.decimalPlaces),
      otherCurrencyOrders: earning.length - counted.length,
      allOrders: orders,
    })
  }),
)

router.get(
  '/stores',
  asyncHandler(async (req, res) => {
    const status = req.query.status ? String(req.query.status) : undefined
    const stores = await prisma.store.findMany({
      where: status ? { status } : { status: 'approved' },
      include: storeInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(stores)
  }),
)

router.get(
  '/stores/pending',
  asyncHandler(async (_req, res) => {
    const stores = await prisma.store.findMany({
      where: { status: 'pending' },
      include: storeInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(stores)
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
      },
      include: storeInclude,
    })

    if (status === 'approved') {
      await prisma.user.update({
        where: { id: store.userId },
        data: { role: 'VENDOR' },
      })
    }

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
    res.json(updated)
  }),
)

// Shoppers, plus anyone else who has ordered. Cancelled orders are counted but add no spend.
// Spend only covers orders in the default currency.
router.get(
  '/customers',
  asyncHandler(async (_req, res) => {
    const currency = await getDefaultCurrency()
    const earning = { status: { not: 'CANCELLED' } }
    const [users, orders, spend, others] = await Promise.all([
      prisma.user.findMany({
        where: { OR: [{ role: 'CUSTOMER' }, { buyerOrders: { some: {} } }] },
        select: { id: true, name: true, email: true, image: true, role: true, emailVerified: true },
        orderBy: { name: 'asc' },
      }),
      prisma.order.groupBy({ by: ['userId'], _count: true, _max: { createdAt: true } }),
      prisma.order.groupBy({
        by: ['userId'],
        where: { ...earning, currencyCode: currency.code },
        _sum: { total: true },
      }),
      prisma.order.groupBy({
        by: ['userId'],
        where: { ...earning, currencyCode: { not: currency.code } },
        _count: true,
      }),
    ])
    const ordersOf = new Map(orders.map((row) => [row.userId, row]))
    const spentBy = new Map(spend.map((row) => [row.userId, row._sum.total]))
    const othersBy = new Map(others.map((row) => [row.userId, row._count]))

    res.json(
      users.map((user) => ({
        ...user,
        orders: ordersOf.get(user.id)?._count || 0,
        lastOrderAt: ordersOf.get(user.id)?._max.createdAt || null,
        spent: roundMoney(spentBy.get(user.id), currency.decimalPlaces),
        otherCurrencyOrders: othersBy.get(user.id) || 0,
      })),
    )
  }),
)

router.get(
  '/products',
  asyncHandler(async (_req, res) => {
    const products = await prisma.product.findMany({
      include: {
        store: {
          select: { id: true, name: true, username: true, status: true, isActive: true, currency: { select: currencySelect } },
        },
      },
      orderBy: { createdAt: 'desc' },
    })
    res.json(
      products.map((product) => ({
        ...serializeVendorProduct(product, product.store.currency),
        isLive: product.published && isLiveStore(product.store),
      })),
    )
  }),
)

const categorySelect = { id: true, name: true, _count: { select: { products: true } } }
const serializeCategory = ({ _count, ...category }) => ({ ...category, products: _count.products })

// The database only stops exact duplicates, so "books" next to "Books" is caught here.
async function parseCategoryName(body, id) {
  const name = text(body.name, 'Category name', 60)
  const categories = await prisma.category.findMany()
  if (categories.some((other) => other.id !== id && other.name.toLowerCase() === name.toLowerCase())) {
    throw new AppError(409, 'That category already exists')
  }
  return name
}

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
    const name = await parseCategoryName(req.body)
    res.status(201).json(serializeCategory(await prisma.category.create({ data: { name }, select: categorySelect })))
  }),
)

// The database passes the new name on to the products.
router.patch(
  '/categories/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params
    const name = await parseCategoryName(req.body, id)
    res.json(serializeCategory(await prisma.category.update({ where: { id }, data: { name }, select: categorySelect })))
  }),
)

router.delete(
  '/categories/:id',
  asyncHandler(async (req, res) => {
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
  asyncHandler(async (_req, res) => {
    const orders = await prisma.order.findMany({
      select: {
        id: true,
        total: true,
        status: true,
        paymentMethod: true,
        createdAt: true,
        ...orderCurrencySelect,
        user: { select: { id: true, name: true, email: true, image: true } },
        store: { select: { id: true, name: true } },
        orderItems: { select: { quantity: true } },
      },
      orderBy: { createdAt: 'desc' },
    })
    res.json(
      orders.map(({ orderItems, ...order }) => ({
        ...serializeOrder(order),
        units: orderItems.reduce((sum, item) => sum + item.quantity, 0),
      })),
    )
  }),
)

router.get(
  '/reviews',
  asyncHandler(async (_req, res) => {
    const reviews = await prisma.rating.findMany({
      select: {
        id: true,
        rating: true,
        review: true,
        createdAt: true,
        user: { select: { id: true, name: true, email: true, image: true } },
        product: { select: { id: true, name: true, images: true, store: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    })
    res.json(reviews)
  }),
)

router.get(
  '/coupons',
  asyncHandler(async (_req, res) => {
    const coupons = await prisma.coupon.findMany({
      orderBy: { createdAt: 'desc' },
    })
    res.json(coupons)
  }),
)

router.post(
  '/coupons',
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['code', 'description', 'discount', 'expiresAt'])
    const discount = money(req.body.discount, 'Discount')
    if (discount > 100) throw new AppError(400, 'Discount must be between 1 and 100 percent')
    const coupon = await prisma.coupon.create({
      data: {
        code: text(req.body.code, 'Code', 40).toUpperCase(),
        description: text(req.body.description, 'Description'),
        discount,
        forNewUser: Boolean(req.body.forNewUser),
        forMember: Boolean(req.body.forMember),
        isPublic: req.body.isPublic == null ? true : Boolean(req.body.isPublic),
        expiresAt: date(req.body.expiresAt, 'Expiry date'),
      },
    })
    res.status(201).json(coupon)
  }),
)

router.delete(
  '/coupons/:code',
  asyncHandler(async (req, res) => {
    await prisma.coupon.delete({
      where: { code: req.params.code.toUpperCase() },
    })
    res.json({ ok: true })
  }),
)

router.get(
  '/subscriptions',
  asyncHandler(async (_req, res) => {
    const [stores, plans] = await Promise.all([
      prisma.store.findMany({
        include: { ...storeInclude, _count: { select: { Product: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } }),
    ])
    res.json({
      plans,
      stores: stores.map(({ _count, ...store }) => ({
        ...store,
        productCount: _count.Product,
        lapsed: store.subscription ? isLapsed(store.subscription) : false,
      })),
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

      await tx.subscription.update({ where: { storeId }, data })
    })

    const subscription = await getSubscription(storeId)
    res.json({ ...subscription, lapsed: isLapsed(subscription) })
  }),
)

const DEEP_DISCOUNT = 50

router.get(
  '/offers',
  asyncHandler(async (_req, res) => {
    const [offers, totals] = await Promise.all([
      prisma.offer.findMany({
        include: {
          store: { select: { id: true, name: true, username: true, currency: { select: currencySelect } } },
          product: { select: { id: true, name: true, price: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.$queryRaw`
        SELECT i."offer"->>'id' AS "offerId",
               o."currencyCode" AS "code",
               SUM((i."originalPrice" - i."price") * i."quantity") AS "discount"
        FROM "OrderItem" i
        JOIN "Order" o ON o."id" = i."orderId"
        WHERE i."offer" IS NOT NULL AND o."status" <> 'CANCELLED'
        GROUP BY 1, 2`,
    ])
    // Only orders in the currency the store uses now: others cannot be added to them.
    const given = new Map(totals.map((row) => [`${row.offerId} ${row.code}`, Number(row.discount)]))

    res.json(
      offers.map((offer) => {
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
      }),
    )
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

router.patch(
  '/integrations/:id',
  asyncHandler(async (req, res) => {
    res.json(await reviewIntegrationRequest(req.params.id, String(req.body.action || '')))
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

export default router
