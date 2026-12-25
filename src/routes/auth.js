import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import {
  comparePassword,
  hashPassword,
  signResetToken,
  signToken,
  verifyToken,
} from '../lib/auth.js'
import { clientIp, countTry, forgetTries, limitIp } from '../lib/limits.js'
import { startRegistration } from '../lib/accounts.js'
import { consumeOtp, issueOtp } from '../lib/otp.js'
import { registrationMethod } from '../lib/verification.js'
import { publicUserSelect, serializeUser } from '../lib/serialize.js'
import { staffInclude } from '../lib/staff.js'
import { removeUnused } from '../lib/images.js'
import { image, text } from '../lib/validate.js'
import { requireAuth, SUSPENDED } from '../middleware/auth.js'

const router = Router()

function normalizeEmail(email) {
  return String(email).toLowerCase().trim()
}

function authPayload(user) {
  return {
    token: signToken(user),
    user: serializeUser(user),
  }
}

router.post(
  '/register',
  limitIp('register', 20, 60),
  asyncHandler(async (req, res) => {
    // With SMS nothing is made before the code. The rest is as in routes/account.js.
    if ((await registrationMethod()) === 'SMS') return res.status(201).json(await startRegistration(req.body, { needsAddress: false }))

    const { name, email, password, image } = req.body
    requireFields(req.body, ['name', 'email', 'password'])

    if (String(password).length < 8) {
      throw new AppError(400, 'Password must be at least 8 characters')
    }

    const normalized = normalizeEmail(email)
    const existing = await prisma.user.findUnique({ where: { email: normalized } })
    if (existing && !existing.isGuest) throw new AppError(409, 'An account with that email already exists')

    const data = {
      name: String(name).trim(),
      password: await hashPassword(password),
      image: image || '',
      role: 'CUSTOMER',
      emailVerified: false,
      isGuest: false,
    }
    // Somebody who ordered without an account keeps those orders. They see them once the code
    // proves that the address is theirs.
    if (existing) {
      const { count } = await prisma.user.updateMany({ where: { id: existing.id, isGuest: true }, data })
      if (!count) throw new AppError(409, 'An account with that email already exists')
    } else await prisma.user.create({ data: { ...data, email: normalized } })

    const otp = await issueOtp(normalized, 'VERIFY_EMAIL')
    res.status(201).json({
      message: 'Account created. Enter the OTP sent to your email.',
      email: normalized,
      purpose: 'VERIFY_EMAIL',
      ...otp,
    })
  }),
)

router.post(
  '/login',
  limitIp('login', 100, 15),
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['email', 'password'])
    const email = normalizeEmail(req.body.email)

    // Ten tries from one place, so that a stranger's guesses do not lock out the owner, and a
    // hundred from everywhere together.
    const tries = [['login', email, clientIp(req)], ['login', email]]
    await countTry(tries[0], 10, 15)
    await countTry(tries[1], 100, 15)

    const user = await prisma.user.findUnique({
      where: { email },
      include: { store: true, staff: staffInclude },
    })
    if (!user || !(await comparePassword(req.body.password, user.password))) {
      throw new AppError(401, 'Invalid email or password')
    }
    await forgetTries(...tries)
    if (user.suspendedAt) throw new AppError(403, SUSPENDED)

    // One of the two is proven, whichever was asked for when the account was made.
    if (!user.emailVerified && !user.phoneVerifiedAt) {
      let otp = {}
      try {
        otp = await issueOtp(email, 'VERIFY_EMAIL')
      } catch (error) {
        if (error.status !== 429) throw error
      }
      return res.status(403).json({
        error: 'Verify your email to continue',
        needsVerification: true,
        email,
        purpose: 'VERIFY_EMAIL',
        ...otp,
      })
    }

    res.json(authPayload(serializeUser(user)))
  }),
)

router.post(
  '/forgot-password',
  limitIp('otp', 30, 60),
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['email'])
    const email = normalizeEmail(req.body.email)
    const user = await prisma.user.findUnique({ where: { email } })

    let otp = {}
    // A new password would turn a guest into an account without the SMS.
    if (user && !(user.isGuest && (await registrationMethod()) === 'SMS')) {
      otp = await issueOtp(email, 'RESET_PASSWORD')
    }

    res.json({
      message: 'If that email exists, an OTP has been sent.',
      email,
      purpose: 'RESET_PASSWORD',
      ...otp,
    })
  }),
)

router.post(
  '/resend-otp',
  limitIp('otp', 30, 60),
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['email', 'purpose'])
    const email = normalizeEmail(req.body.email)
    const purpose = String(req.body.purpose)
    if (!['VERIFY_EMAIL', 'RESET_PASSWORD'].includes(purpose)) {
      throw new AppError(400, 'Invalid OTP purpose')
    }

    const user = await prisma.user.findUnique({ where: { email } })
    if (!user) {
      return res.json({ message: 'If that email exists, an OTP has been sent.' })
    }

    const otp = await issueOtp(email, purpose)
    res.json({
      message: 'A new OTP has been sent.',
      email,
      purpose,
      ...otp,
    })
  }),
)

router.post(
  '/verify-otp',
  limitIp('guess', 60, 60),
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['email', 'otp', 'purpose'])
    const email = normalizeEmail(req.body.email)
    const purpose = String(req.body.purpose)
    if (!['VERIFY_EMAIL', 'RESET_PASSWORD'].includes(purpose)) {
      throw new AppError(400, 'Invalid OTP purpose')
    }

    await consumeOtp(email, purpose, req.body.otp)

    if (purpose === 'RESET_PASSWORD') {
      return res.json({
        message: 'OTP verified. Set a new password.',
        resetToken: signResetToken(email),
      })
    }

    // The row of somebody who ordered as a guest is no account to sign in to.
    if (!(await prisma.user.count({ where: { email, isGuest: false } }))) throw new AppError(400, 'OTP is invalid or has expired')
    const user = await prisma.user.update({
      where: { email },
      data: { emailVerified: true },
      include: { store: true, staff: staffInclude },
    })

    res.json({
      message: 'Email verified.',
      ...authPayload(serializeUser(user)),
    })
  }),
)

router.post(
  '/reset-password',
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['resetToken', 'password'])
    if (String(req.body.password).length < 8) {
      throw new AppError(400, 'Password must be at least 8 characters')
    }

    let payload
    try {
      payload = verifyToken(req.body.resetToken)
    } catch {
      throw new AppError(400, 'Reset session is invalid or has expired')
    }
    if (payload.purpose !== 'RESET_PASSWORD' || !payload.email) {
      throw new AppError(400, 'Reset session is invalid or has expired')
    }

    const before = await prisma.user.findUnique({ where: { email: payload.email }, select: { isGuest: true, emailVerified: true } })
    if (!before) throw new AppError(400, 'Reset session is invalid or has expired')
    if (before.isGuest && (await registrationMethod()) === 'SMS') throw new AppError(403, 'There is no account with this email address yet. Create one first.')

    const user = await prisma.user.update({
      where: { email: payload.email },
      data: {
        // Whoever used the account before the address was proven is out, with their number.
        ...(!before.emailVerified && { sessionsFrom: new Date(), phoneVerifiedAt: null }),
        password: await hashPassword(req.body.password),
        emailVerified: true,
        isGuest: false,
      },
      include: { store: true, staff: staffInclude },
    })

    await forgetTries(['login', payload.email, clientIp(req)], ['login', payload.email])

    res.json({
      message: 'Password updated.',
      ...authPayload(serializeUser(user)),
    })
  }),
)

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const { adminId, ...impersonation } = req.impersonation ?? {}
    res.json({ user: req.user, ...(adminId && { impersonation }) })
  }),
)

router.patch(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    const data = {}
    if (req.body.name !== undefined) data.name = text(req.body.name, 'Name', 80)
    if (req.body.image != null) data.image = req.body.image ? image(req.body.image) : ''

    const user = await prisma.user.update({
      where: { id: req.user.id },
      data,
      select: { ...publicUserSelect, store: true, staff: staffInclude },
    })
    await removeUnused([req.user.image], [user.image])
    res.json({ user })
  }),
)

router.post('/logout', (_req, res) => {
  res.json({ ok: true })
})

export default router
