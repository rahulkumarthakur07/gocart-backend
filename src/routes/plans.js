import { Router } from 'express'
import { asyncHandler } from '../lib/http.js'
import { listPlans } from '../lib/sites.js'

const router = Router()

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json(await listPlans())
  }),
)

export default router
