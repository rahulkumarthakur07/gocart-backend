import { Router } from 'express'
import { asyncHandler } from '../lib/http.js'
import { limitIp } from '../lib/limits.js'
import { prisma } from '../lib/prisma.js'
import { email } from '../lib/validate.js'

const router = Router()

// It never says whether an address was there already.
router.post(
  '/',
  limitIp('subscribe', 30, 60),
  asyncHandler(async (req, res) => {
    await prisma.newsletterSubscriber.createMany({ data: { email: email(req.body.email).toLowerCase() }, skipDuplicates: true })
    res.status(201).json({ ok: true })
  }),
)

export default router
