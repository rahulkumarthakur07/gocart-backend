import { Router } from 'express'
import { AppError, asyncHandler } from '../lib/http.js'
import { limitIp } from '../lib/limits.js'
import { openLink } from '../lib/share-links.js'
import { readVisitorId } from '../lib/visitors.js'
import { optionalAuth } from '../middleware/auth.js'

const router = Router()

// The storefront's /l/{code} asks this where to go, which also counts the click. The limit is
// high because a mobile network can put many shoppers behind one address.
router.post(
  '/:code/click',
  limitIp('share-link', 300, 5),
  optionalAuth,
  asyncHandler(async (req, res) => {
    const visitorId = readVisitorId(req.body.visitorId)
    if (!visitorId) throw new AppError(400, 'visitorId must be a UUID')
    const code = req.params.code.toLowerCase()
    const opened = /^[a-z0-9]{8,12}$/.test(code) && (await openLink(req, code, visitorId))
    if (!opened) throw new AppError(404, 'This link is no longer available')
    res.json(opened)
  }),
)

export default router
