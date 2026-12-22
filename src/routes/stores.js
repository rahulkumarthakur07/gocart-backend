import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { liveStoreWhere, productInclude } from '../lib/catalog.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

const storeUserSelect = {
  id: true,
  name: true,
  email: true,
  image: true,
}

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const stores = await prisma.store.findMany({
      where: liveStoreWhere,
      include: { user: { select: storeUserSelect } },
      orderBy: { createdAt: 'desc' },
    })
    res.json(stores)
  }),
)

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const store = await prisma.store.findUnique({
      where: { userId: req.user.id },
      include: { user: { select: storeUserSelect } },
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

    const existing = await prisma.store.findUnique({
      where: { userId: req.user.id },
    })
    if (existing) throw new AppError(409, 'You already submitted a store application')

    const username = String(req.body.username).trim().toLowerCase()
    if (!/^[a-z0-9-]+$/.test(username)) {
      throw new AppError(400, 'Username may only contain lowercase letters, numbers, and hyphens')
    }

    const store = await prisma.store.create({
      data: {
        userId: req.user.id,
        name: String(req.body.name).trim(),
        username,
        description: String(req.body.description).trim(),
        email: String(req.body.email).trim(),
        contact: String(req.body.contact).trim(),
        address: String(req.body.address).trim(),
        logo: req.body.logo || '',
        status: 'pending',
        isActive: false,
      },
      include: { user: { select: storeUserSelect } },
    })

    await prisma.user.update({
      where: { id: req.user.id },
      data: { role: req.user.role === 'ADMIN' ? 'ADMIN' : 'VENDOR' },
    })

    res.status(201).json(store)
  }),
)

router.get(
  '/:username',
  asyncHandler(async (req, res) => {
    const store = await prisma.store.findUnique({
      where: { username: req.params.username },
      include: {
        user: { select: storeUserSelect },
        Product: {
          where: { inStock: true },
          include: productInclude,
        },
      },
    })
    if (!store || store.status !== 'approved' || !store.isActive) {
      throw new AppError(404, 'Store not found')
    }
    res.json(store)
  }),
)

export default router
