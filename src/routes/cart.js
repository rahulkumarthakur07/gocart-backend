import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { integer } from '../lib/validate.js'
import { asCart, quoteCart } from '../lib/cart.js'
import { isInStock, isLiveStore } from '../lib/catalog.js'
import { cartKey, optionsInclude, resolveOption } from '../lib/variants.js'
import { optionalAuth, requireAuth } from '../middleware/auth.js'

const router = Router()

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await quoteCart(req.user.cart, { user: req.user }))
  }),
)

// Live prices, stock and coupon for any cart. Works for guests; saves nothing.
router.post(
  '/quote',
  optionalAuth,
  asyncHandler(async (req, res) => {
    res.json(
      await quoteCart(req.body.cart, { user: req.user, couponCode: req.body.couponCode }),
    )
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
    res.json(await quoteCart(cart, { user: req.user }))
  }),
)

router.post(
  '/items',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { productId, variantId } = req.body
    const quantity = integer(req.body.quantity ?? 1, 'Quantity', { min: 1, max: 999 })
    if (!productId || typeof productId !== 'string') throw new AppError(400, 'productId is required')

    const product = await prisma.product.findUnique({
      where: { id: productId },
      include: { ...optionsInclude, store: true },
    })
    if (!product || !isInStock(product) || !isLiveStore(product.store)) {
      throw new AppError(404, 'Product is not available')
    }

    const { available, problem } = resolveOption(product, variantId ? String(variantId) : null)
    if (problem === 'choose_options') throw new AppError(400, 'Choose a color or size first')
    if (problem) throw new AppError(404, 'That option is not available')

    const cart = asCart(req.user.cart)
    const key = cartKey(productId, variantId)
    cart[key] = (cart[key] || 0) + quantity
    if (cart[key] > available) {
      throw new AppError(409, `Only ${available} of ${product.name} left in stock`)
    }

    await prisma.user.update({
      where: { id: req.user.id },
      data: { cart },
    })
    res.json(await quoteCart(cart, { user: req.user }))
  }),
)

// :key is the key of the line in the cart.
router.delete(
  '/items/:key',
  requireAuth,
  asyncHandler(async (req, res) => {
    const cart = asCart(req.user.cart)
    delete cart[req.params.key]
    await prisma.user.update({
      where: { id: req.user.id },
      data: { cart },
    })
    res.json(await quoteCart(cart, { user: req.user }))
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
    res.json(await quoteCart({}, { user: req.user }))
  }),
)

export default router
