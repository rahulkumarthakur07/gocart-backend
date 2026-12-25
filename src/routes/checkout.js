import { Router } from 'express'
import { checkCode, sendCode } from '../lib/checkout.js'
import { asyncHandler } from '../lib/http.js'
import { limitIp } from '../lib/limits.js'
import { optionalAuth } from '../middleware/auth.js'

const router = Router()

// Nobody has to sign in here. { email, cart, previousId? } sends a code. The answer names the
// checkout, never the code.
router.post(
  '/email',
  limitIp('checkout-send', 30, 60),
  optionalAuth,
  asyncHandler(async (req, res) => {
    res.status(201).json(await sendCode(req.user ?? null, req.body))
  }),
)

// { verificationId, code }. After this POST /api/orders takes the verificationId, once.
router.post(
  '/email/verify',
  limitIp('checkout-guess', 60, 60),
  optionalAuth,
  asyncHandler(async (req, res) => {
    res.json(await checkCode(req.user ?? null, req.body.verificationId, req.body.code))
  }),
)

export default router
