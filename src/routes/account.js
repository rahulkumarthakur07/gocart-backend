import { Router } from 'express'
import { finishRegistration, profileOf, resendCode, startRegistration, updateProfile } from '../lib/accounts.js'
import { asyncHandler } from '../lib/http.js'
import { registrationMethod } from '../lib/verification.js'
import { limitIp } from '../lib/limits.js'
import { requireAuth } from '../middleware/auth.js'

// The account of a shopper, one for all stores.
const router = Router()

// Where a new customer gets the code: { method: 'EMAIL' } or 'SMS'. For the form.
router.get('/registration', asyncHandler(async (_req, res) => {
  res.json({ method: await registrationMethod() })
}))

// { name, email, phone, whatsapp, address, password }. Sends a code by email or SMS, see `channel`
// in the answer. There is no account yet.
router.post('/register', limitIp('register', 20, 60), asyncHandler(async (req, res) => {
  res.status(201).json(await startRegistration(req.body))
}))

// { registrationId }
router.post('/register/resend', limitIp('otp', 30, 60), asyncHandler(async (req, res) => {
  res.json(await resendCode(req.body.registrationId))
}))

// { registrationId, code }. Makes the account and answers like a sign-in: { token, user }. Without a
// token there is a second code to enter, sent to `channel`.
router.post('/register/verify', limitIp('guess', 60, 60), asyncHandler(async (req, res) => {
  const result = await finishRegistration(req.body.registrationId, req.body.code)
  res.status(result.token ? 201 : 200).json(result)
}))

router.get('/', requireAuth, asyncHandler(async (req, res) => {
  res.json(await profileOf(req.user.id))
}))

router.patch('/', requireAuth, asyncHandler(async (req, res) => {
  res.json(await updateProfile(req.user.id, req.body))
}))

export default router
