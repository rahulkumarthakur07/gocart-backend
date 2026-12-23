import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import {
  liveStoreWhere,
  productInclude,
  publicStoreSelect,
  serializeProduct,
  serializeStore,
} from '../lib/catalog.js'
import { currencySelect, getDefaultCurrency, lockActiveCurrency } from '../lib/currency.js'
import { STARTER_PLAN_ID } from '../lib/plan-catalog.js'
import { loadLiveOffers, offerSnapshot } from '../lib/pricing.js'
import { email, image, text } from '../lib/validate.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

const storeInclude = {
  user: { select: { id: true, name: true, email: true, image: true } },
  currency: { select: currencySelect },
}

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const stores = await prisma.store.findMany({
      where: liveStoreWhere,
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
    res.json(store)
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

    const username = text(req.body.username, 'Username', 40).toLowerCase()
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(username)) {
      throw new AppError(400, 'Username may only contain lowercase letters, numbers, and single hyphens')
    }
    if (username === 'me') throw new AppError(400, 'That username is reserved')

    const data = {
      username,
      name: text(req.body.name, 'Name', 80),
      description: text(req.body.description, 'Description', 2000),
      email: email(req.body.email),
      contact: text(req.body.contact, 'Contact', 40),
      address: text(req.body.address, 'Address', 300),
      logo: req.body.logo ? image(req.body.logo, 'Logo') : existing?.logo || '',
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
          currencyId: await lockActiveCurrency(tx, code),
          subscription: { create: { planId: STARTER_PLAN_ID } },
        },
        update: data,
        include: storeInclude,
      })
    })

    await prisma.user.update({
      where: { id: req.user.id },
      data: { role: req.user.role === 'ADMIN' ? 'ADMIN' : 'VENDOR' },
    })

    res.status(201).json(store)
  }),
)

router.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const store = await prisma.store.findFirst({
      where: { username: req.params.slug.toLowerCase(), ...liveStoreWhere },
      select: {
        ...publicStoreSelect,
        Product: {
          where: { published: true },
          include: productInclude,
          orderBy: { createdAt: 'desc' },
        },
      },
    })
    if (!store) throw new AppError(404, 'Store not found')

    const { Product: rows, ...info } = store
    const offers = await loadLiveOffers([store.id])
    const products = rows.map((product) => serializeProduct(product, offers))
    const ratings = products.flatMap((product) => product.rating)
    const published = new Set(products.map((product) => product.id))

    res.json({
      ...serializeStore(info),
      products,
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
