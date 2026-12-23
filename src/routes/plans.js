import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { asyncHandler } from '../lib/http.js'

const router = Router()

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json(await prisma.plan.findMany({ orderBy: { sortOrder: 'asc' } }))
  }),
)

export default router
