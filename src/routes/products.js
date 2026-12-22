import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { isLiveStore, liveStoreWhere, productInclude } from '../lib/catalog.js'

const router = Router()

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { search, category, store } = req.query
    const products = await prisma.product.findMany({
      where: {
        inStock: true,
        store: liveStoreWhere,
        ...(category ? { category: String(category) } : {}),
        ...(store ? { store: { ...liveStoreWhere, username: String(store) } } : {}),
        ...(search
          ? { name: { contains: String(search), mode: 'insensitive' } }
          : {}),
      },
      include: productInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(products)
  }),
)

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const product = await prisma.product.findUnique({
      where: { id: req.params.id },
      include: productInclude,
    })
    if (!product || !isLiveStore(product.store)) {
      throw new AppError(404, 'Product not found')
    }
    res.json(product)
  }),
)

export default router
