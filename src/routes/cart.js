import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { isLiveStore, productInclude } from '../lib/catalog.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

function asCart(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {}
}

async function cartWithProducts(cart) {
  const ids = Object.keys(cart)
  if (!ids.length) return { cart, items: [], total: 0 }

  const products = await prisma.product.findMany({
    where: { id: { in: ids } },
    include: productInclude,
  })

  const items = []
  let total = 0
  for (const product of products) {
    const quantity = Number(cart[product.id] || 0)
    if (!quantity || !product.inStock || !isLiveStore(product.store)) continue
    items.push({ ...product, quantity })
    total += product.price * quantity
  }

  return { cart, items, total }
}

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await cartWithProducts(asCart(req.user.cart)))
  }),
)

router.put(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const cart = asCart(req.body.cart ?? req.body)
    await prisma.user.update({
      where: { id: req.user.id },
      data: { cart },
    })
    res.json(await cartWithProducts(cart))
  }),
)

router.post(
  '/items',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { productId, quantity = 1 } = req.body
    if (!productId) throw new AppError(400, 'productId is required')

    const product = await prisma.product.findUnique({
      where: { id: productId },
      include: { store: true },
    })
    if (!product || !product.inStock || !isLiveStore(product.store)) {
      throw new AppError(404, 'Product is not available')
    }

    const cart = asCart(req.user.cart)
    cart[productId] = Number(cart[productId] || 0) + Number(quantity)
    if (cart[productId] <= 0) delete cart[productId]

    await prisma.user.update({
      where: { id: req.user.id },
      data: { cart },
    })
    res.json(await cartWithProducts(cart))
  }),
)

router.delete(
  '/items/:productId',
  requireAuth,
  asyncHandler(async (req, res) => {
    const cart = asCart(req.user.cart)
    delete cart[req.params.productId]
    await prisma.user.update({
      where: { id: req.user.id },
      data: { cart },
    })
    res.json(await cartWithProducts(cart))
  }),
)

router.delete(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    await prisma.user.update({
      where: { id: req.user.id },
      data: { cart: {} },
    })
    res.json({ cart: {}, items: [], total: 0 })
  }),
)

export default router
