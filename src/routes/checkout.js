import { Router } from 'express'
import { checkCode, sendCode } from '../lib/checkout.js'
import { asyncHandler } from '../lib/http.js'
import { limitIp } from '../lib/limits.js'
import { optionalAuth } from '../middleware/auth.js'

const router = Router()

// Nobody has to sign in here. { phone, email, cart, address or addressId, previousId? } sends a
// code by SMS. The answer names the checkout, never the code.
router.post(
  '/phone',
  limitIp('checkout-send', 30, 60),
  optionalAuth,
  asyncHandler(async (req, res) => {
    res.status(201).json(await sendCode(req.user ?? null, req.body))
  }),
)

// { verificationId, code }. After this POST /api/orders takes the verificationId, once.
router.post(
  '/phone/verify',
  limitIp('checkout-guess', 60, 60),
  optionalAuth,
  asyncHandler(async (req, res) => {
    res.json(await checkCode(req.user ?? null, req.body.verificationId, req.body.code))
  }),
)

export default router
