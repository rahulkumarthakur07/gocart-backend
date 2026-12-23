import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { isLiveStore, liveStoreWhere, productInclude, publicStoreSelect, serializeProduct } from '../lib/catalog.js'
import { isLapsed } from '../lib/plans.js'
import { loadLiveOffers } from '../lib/pricing.js'

const router = Router()

const listInclude = {
  ...productInclude,
  store: {
    select: {
      ...publicStoreSelect,
      subscription: { select: { currentPeriodEnd: true, plan: { select: { priorityListing: true } } } },
    },
  },
}

// What a product card shows: no texts, options, or reviews, only the stars.
const { store: listStore } = listInclude
const cardQuery = { omit: { description: true, details: true, sizes: true }, include: { store: listStore, rating: { select: { rating: true } } } }

// ?brief=1 leaves out what only the product page needs.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { search, category, store } = req.query
    const products = await prisma.product.findMany({
      where: {
        published: true,
        store: {
          ...liveStoreWhere(),
          ...(store ? { username: String(store).toLowerCase() } : {}),
        },
        ...(category ? { category: String(category) } : {}),
        ...(search
          ? { name: { contains: String(search), mode: 'insensitive' } }
          : {}),
      },
      ...(req.query.brief ? cardQuery : { include: listInclude }),
      orderBy: { createdAt: 'desc' },
    })
    const offers = await loadLiveOffers([...new Set(products.map((p) => p.storeId))])

    // Stores whose plan includes priority listing come first; newest first within each group.
    const ranked = products.map((product) => {
      const { subscription, ...storeData } = product.store
      const priority = Boolean(
        subscription && !isLapsed(subscription) && subscription.plan.priorityListing,
      )
      return { priority, product: serializeProduct({ ...product, store: storeData }, offers) }
    })
    ranked.sort((a, b) => Number(b.priority) - Number(a.priority))
    res.json(ranked.map((entry) => entry.product))
  }),
)

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const product = await prisma.product.findUnique({
      where: { id: req.params.id },
      include: productInclude,
    })
    if (!product || !product.published || !isLiveStore(product.store)) {
      throw new AppError(404, 'Product not found')
    }
    res.json(serializeProduct(product, await loadLiveOffers([product.storeId])))
  }),
)

export default router
