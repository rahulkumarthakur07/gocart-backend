import { Router } from 'express'
import { asyncHandler } from '../lib/http.js'
import { limitIp } from '../lib/limits.js'
import { paymentMethods, returnFromProvider } from '../lib/payments.js'

const router = Router()

// ?stores=id,id: how a cart with products from these stores can be paid.
router.get('/methods', asyncHandler(async (req, res) => {
  res.json({ methods: await paymentMethods(String(req.query.stores ?? '').split(',').filter(Boolean).slice(0, 50)) })
}))

// Where eSewa and Khalti send the browser, paid or not. The token in the address is what opens it.
router.get('/return/:token', limitIp('payment-return', 60, 60), asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.redirect(303, await returnFromProvider(req.params.token, req.query))
}))

export default router
