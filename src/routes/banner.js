import { Router } from 'express'
import { asyncHandler } from '../lib/http.js'
import { getBannerRecord, publicBanner } from '../lib/banner.js'

const router = Router()

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json(publicBanner(await getBannerRecord()))
  }),
)

export default router
