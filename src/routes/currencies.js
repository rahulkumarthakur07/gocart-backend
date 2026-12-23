import { Router } from 'express'
import { currencySelect } from '../lib/currency.js'
import { prisma } from '../lib/prisma.js'
import { asyncHandler } from '../lib/http.js'

const router = Router()

// The currencies a store can use, and the platform default for plan prices and totals.
router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const currencies = await prisma.currency.findMany({
      where: { isActive: true },
      select: { ...currencySelect, name: true, isDefault: true },
      orderBy: { code: 'asc' },
    })
    res.json({ currencies, default: currencies.find((currency) => currency.isDefault) })
  }),
)

export default router
