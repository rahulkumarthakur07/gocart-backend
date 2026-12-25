import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { realEmail } from '../lib/emails.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

router.get(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    const addresses = await prisma.address.findMany({
      where: { userId: req.user.id, saved: true },
      orderBy: { createdAt: 'desc' },
    })
    // The one of the profile comes first.
    const main = await prisma.user.findUnique({ where: { id: req.user.id }, select: { addressId: true } })
    res.json(addresses.sort((a, b) => Number(b.id === main.addressId) - Number(a.id === main.addressId)))
  }),
)

router.post(
  '/',
  requireAuth,
  asyncHandler(async (req, res) => {
    requireFields(req.body, [
      'name',
      'email',
      'street',
      'city',
      'state',
      'country',
      'phone',
    ])

    const address = await prisma.address.create({
      data: {
        userId: req.user.id,
        name: req.body.name,
        email: realEmail(req.body.email),
        street: req.body.street,
        city: req.body.city,
        state: req.body.state,
        zip: String(req.body.zip ?? ''),
        country: req.body.country,
        phone: req.body.phone,
      },
    })
    res.status(201).json(address)
  }),
)

router.delete(
  '/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const address = await prisma.address.findFirst({
      where: { id: req.params.id, userId: req.user.id },
    })
    if (!address) {
      return res.status(404).json({ error: 'Address not found' })
    }
    try {
      await prisma.address.delete({ where: { id: address.id } })
    } catch (error) {
      // Orders point at their address, so one that was used has to stay.
      if (error.code !== 'P2003') throw error
      throw new AppError(409, 'This address is used by an order, so it cannot be deleted')
    }
    res.json({ ok: true })
  }),
)

export default router
