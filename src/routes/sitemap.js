import { Router } from 'express'
import { liveStoreWhere } from '../lib/catalog.js'
import { asyncHandler } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'

const router = Router()

// A sitemap may hold 50,000 addresses.
const MAX = 20_000

// The stores and products that shoppers can open, for the storefront's sitemap.xml.
router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const store = liveStoreWhere()
    const newest = { orderBy: { updatedAt: 'desc' }, take: MAX }
    const [stores, products] = await Promise.all([
      prisma.store.findMany({ where: store, select: { username: true, updatedAt: true }, ...newest }),
      prisma.product.findMany({ where: { published: true, store }, select: { id: true, updatedAt: true }, ...newest }),
    ])
    res.json({ stores, products })
  }),
)

export default router
