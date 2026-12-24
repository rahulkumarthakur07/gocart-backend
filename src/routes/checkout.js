import { Router } from 'express'
import { checkCode, sendCode } from '../lib/checkout.js'
import { asyncHandler } from '../lib/http.js'
import { limitIp } from '../lib/limits.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

// { email } sends a code. The answer names the checkout, never the code.
router.post(
  '/email',
  limitIp('checkout-send', 30, 60),
  requireAuth,
  asyncHandler(async (req, res) => {
    res.status(201).json(await sendCode(req.user, req.body.email))
  }),
)

// { verificationId, code }. After this POST /api/orders takes the verificationId, once.
router.post(
  '/email/verify',
  limitIp('checkout-guess', 60, 60),
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await checkCode(req.user, req.body.verificationId, req.body.code))
  }),
)

export default router
