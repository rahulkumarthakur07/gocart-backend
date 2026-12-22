import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { productInclude } from '../lib/catalog.js'
import { requireVendorStore } from '../middleware/auth.js'

const router = Router()

router.use(...requireVendorStore)

const orderInclude = {
  orderItems: { include: { product: true } },
  address: true,
  user: { select: { id: true, name: true, email: true, image: true } },
}

router.get(
  '/dashboard',
  asyncHandler(async (req, res) => {
    const storeId = req.store.id
    const [totalProducts, orders, ratings] = await Promise.all([
      prisma.product.count({ where: { storeId } }),
      prisma.order.findMany({
        where: { storeId },
        select: { total: true },
      }),
      prisma.rating.findMany({
        where: { product: { storeId } },
        include: {
          user: { select: { id: true, name: true, email: true, image: true } },
          product: { select: { id: true, name: true, category: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ])

    res.json({
      totalProducts,
      totalOrders: orders.length,
      totalEarnings: orders.reduce((sum, order) => sum + order.total, 0),
      ratings,
    })
  }),
)

router.get(
  '/products',
  asyncHandler(async (req, res) => {
    const products = await prisma.product.findMany({
      where: { storeId: req.store.id },
      include: productInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(products)
  }),
)

router.post(
  '/products',
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['name', 'description', 'mrp', 'price', 'category'])
    const images = Array.isArray(req.body.images) ? req.body.images : []

    const product = await prisma.product.create({
      data: {
        name: String(req.body.name).trim(),
        description: String(req.body.description).trim(),
        mrp: Number(req.body.mrp),
        price: Number(req.body.price),
        images,
        category: String(req.body.category),
        storeId: req.store.id,
        inStock: req.body.inStock !== false,
      },
      include: productInclude,
    })
    res.status(201).json(product)
  }),
)

router.patch(
  '/products/:id',
  asyncHandler(async (req, res) => {
    const product = await prisma.product.findFirst({
      where: { id: req.params.id, storeId: req.store.id },
    })
    if (!product) throw new AppError(404, 'Product not found')

    const data = {}
    for (const field of ['name', 'description', 'category']) {
      if (req.body[field] != null) data[field] = req.body[field]
    }
    if (req.body.mrp != null) data.mrp = Number(req.body.mrp)
    if (req.body.price != null) data.price = Number(req.body.price)
    if (Array.isArray(req.body.images)) data.images = req.body.images
    if (req.body.inStock != null) data.inStock = Boolean(req.body.inStock)

    const updated = await prisma.product.update({
      where: { id: product.id },
      data,
      include: productInclude,
    })
    res.json(updated)
  }),
)

router.patch(
  '/products/:id/stock',
  asyncHandler(async (req, res) => {
    const product = await prisma.product.findFirst({
      where: { id: req.params.id, storeId: req.store.id },
    })
    if (!product) throw new AppError(404, 'Product not found')

    const updated = await prisma.product.update({
      where: { id: product.id },
      data: {
        inStock:
          req.body.inStock == null ? !product.inStock : Boolean(req.body.inStock),
      },
    })
    res.json(updated)
  }),
)

router.delete(
  '/products/:id',
  asyncHandler(async (req, res) => {
    const product = await prisma.product.findFirst({
      where: { id: req.params.id, storeId: req.store.id },
    })
    if (!product) throw new AppError(404, 'Product not found')
    await prisma.product.delete({ where: { id: product.id } })
    res.json({ ok: true })
  }),
)

router.get(
  '/orders',
  asyncHandler(async (req, res) => {
    const orders = await prisma.order.findMany({
      where: { storeId: req.store.id },
      include: orderInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(orders)
  }),
)

router.patch(
  '/orders/:id/status',
  asyncHandler(async (req, res) => {
    const status = String(req.body.status || '').toUpperCase()
    if (!['ORDER_PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED'].includes(status)) {
      throw new AppError(400, 'Invalid order status')
    }

    const order = await prisma.order.findFirst({
      where: { id: req.params.id, storeId: req.store.id },
    })
    if (!order) throw new AppError(404, 'Order not found')

    const updated = await prisma.order.update({
      where: { id: order.id },
      data: { status },
      include: orderInclude,
    })
    res.json(updated)
  }),
)

export default router
