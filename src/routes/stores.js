import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { publicAnalytics, publicChat } from '../lib/chat.js'
import { smsAdmin } from '../lib/sms-news.js'
import { limitIp } from '../lib/limits.js'
import {
  liveStoreWhere,
  locationOf,
  productInclude,
  publicStoreSelect,
  serializeProduct,
  serializeStore,
  trialEnd,
} from '../lib/catalog.js'
import { currencySelect, getDefaultCurrency, lockActiveCurrency } from '../lib/currency.js'
import { STARTER_PLAN_ID } from '../lib/plan-catalog.js'
import { loadLiveOffers, offerSnapshot } from '../lib/pricing.js'
import { removeUnused } from '../lib/images.js'
import { publicSite } from '../lib/sites.js'
import { email, image, location, text } from '../lib/validate.js'
import { requireAuth } from '../middleware/auth.js'
import { SOLD } from '../lib/lists.js'

const router = Router()

const storeInclude = {
  user: { select: { id: true, name: true, email: true, image: true } },
  currency: { select: currencySelect },
}

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const stores = await prisma.store.findMany({
      where: liveStoreWhere(),
      select: publicStoreSelect,
      orderBy: { createdAt: 'desc' },
    })
    res.json(stores.map(serializeStore))
  }),
)

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const store = await prisma.store.findUnique({
      where: { userId: req.user.id },
      include: storeInclude,
    })
    if (!store) throw new AppError(404, 'No store application found')
    res.json({ ...store, location: locationOf(store) })
  }),
)

// The address of the store page: /b/<username>.
function storeUsername(value) {
  const username = text(value, 'Store link', 40).toLowerCase()
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(username)) {
    throw new AppError(400, 'The store link may only contain lowercase letters, numbers, and single hyphens')
  }
  if (username === 'me') throw new AppError(400, 'That store link is reserved')
  return username
}

// Someone who applies again may keep their own.
const isTaken = async (username, userId) =>
  (await prisma.store.count({ where: { username, userId: { not: userId } } })) > 0

// So the form can say it before everything else is filled in.
router.get(
  '/username/:username',
  requireAuth,
  asyncHandler(async (req, res) => {
    const username = storeUsername(req.params.username)
    res.json({ username, available: !(await isTaken(username, req.user.id)) })
  }),
)

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    requireFields(req.body, [
      'name',
      'username',
      'description',
      'email',
      'contact',
      'address',
    ])

    if (req.user.staff) {
      throw new AppError(409, `This account works for ${req.user.staff.store.name}. Use another account to open your own store.`)
    }
    const existing = await prisma.store.findUnique({
      where: { userId: req.user.id },
    })
    // A rejected applicant may correct the details and apply again.
    if (existing && existing.status !== 'rejected') {
      throw new AppError(409, 'You already submitted a store application')
    }

    const username = storeUsername(req.body.username)
    if (await isTaken(username, req.user.id)) throw new AppError(409, 'That store link is taken. Choose another one.')

    const data = {
      username,
      name: text(req.body.name, 'Name', 80),
      description: text(req.body.description, 'Description', 2000),
      email: email(req.body.email),
      contact: text(req.body.contact, 'Contact', 40),
      address: text(req.body.address, 'Address', 300),
      // '' removes the logo of an earlier application.
      logo: req.body.logo ? image(req.body.logo, 'Logo') : req.body.logo === '' ? '' : existing?.logo || '',
      ...(req.body.location === undefined ? {} : location(req.body.location)),
      status: 'pending',
      isActive: false,
    }
    const store = await prisma.$transaction(async (tx) => {
      const { code } = await getDefaultCurrency(tx)
      return tx.store.upsert({
        where: { userId: req.user.id },
        create: {
          ...data,
          userId: req.user.id,
          // Not renewed by applying again.
          trialEndsAt: trialEnd(),
          currencyId: await lockActiveCurrency(tx, code),
          subscription: { create: { planId: STARTER_PLAN_ID } },
        },
        update: data,
        include: storeInclude,
      })
    })

    smsAdmin('admin_new_store', store.id, `${store.name} has applied for a store.`)
    await prisma.user.update({
      where: { id: req.user.id },
      data: { role: req.user.role === 'ADMIN' ? 'ADMIN' : 'VENDOR' },
    })

    if (existing) await removeUnused([existing.logo], [store.logo])
    res.status(201).json(store)
  }),
)

// The newsletter form of a store page. It never says whether an address was there already.
// ?stores=id,id: the Google Analytics of the stores in a cart, as { storeId: measurementId }.
router.get(
  '/analytics/ids',
  asyncHandler(async (req, res) => res.json(await publicAnalytics(String(req.query.stores ?? '').split(',').filter(Boolean).slice(0, 50)))),
)

router.post(
  '/:slug/subscribe',
  limitIp('subscribe', 30, 60),
  asyncHandler(async (req, res) => {
    const address = email(req.body.email).toLowerCase()
    const store = await prisma.store.findFirst({ where: { username: req.params.slug.toLowerCase(), ...liveStoreWhere() }, select: { id: true } })
    if (!store) throw new AppError(404, 'Store not found')
    await prisma.storeSubscriber.createMany({ data: { storeId: store.id, email: address }, skipDuplicates: true })
    res.status(201).json({ ok: true })
  }),
)

router.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const store = await prisma.store.findFirst({
      where: { username: req.params.slug.toLowerCase(), ...liveStoreWhere() },
      select: {
        ...publicStoreSelect,
        latitude: true,
        longitude: true,
        categories: { where: { image: { not: '' } }, select: { name: true, image: true } },
        Product: {
          where: { published: true },
          include: productInclude,
          orderBy: { createdAt: 'desc' },
        },
      },
    })
    if (!store) throw new AppError(404, 'Store not found')

    const { Product: rows, categories, latitude, longitude, ...info } = store
    const [offers, site, chat, analytics, sold] = await Promise.all([
      loadLiveOffers([store.id]),
      publicSite(store.id),
      publicChat(store.id),
      publicAnalytics([store.id]),
      prisma.orderItem.groupBy({
        by: ['productId'],
        where: { order: { storeId: store.id, status: SOLD }, product: { published: true } },
        _sum: { quantity: true },
        orderBy: [{ _sum: { quantity: 'desc' } }, { productId: 'asc' }],
        take: 12,
      }),
    ])
    const products = rows.map((product) => serializeProduct(product, offers))
    const ratings = products.flatMap((product) => product.rating)
    const published = new Set(products.map((product) => product.id))

    res.json({
      ...serializeStore(info),
      location: locationOf(store),
      // The published page, or null for the standard one.
      site,
      chat,
      // The Measurement ID of the store's own Google Analytics, or null.
      analytics: analytics[store.id] ?? null,
      products,
      // What sold most, first. Only the order of it: how many were sold is the store's own business.
      bestSellers: sold.map(({ productId }) => productId),
      // The images the store chose, for categories with something to show.
      categories: categories.filter(({ name }) => products.some((product) => product.category === name)),
      rating: {
        count: ratings.length,
        average: ratings.length
          ? Math.round((ratings.reduce((sum, r) => sum + r.rating, 0) / ratings.length) * 10) / 10
          : 0,
      },
      offers: offers
        .filter((offer) => !offer.productId || published.has(offer.productId))
        .map((offer) => ({
          ...offerSnapshot(offer),
          productId: offer.productId,
          productName: products.find((p) => p.id === offer.productId)?.name ?? null,
          endsAt: offer.endsAt,
        })),
    })
  }),
)

export default router
