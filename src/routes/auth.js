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
import { consumeOtp, issueOtp } from '../lib/otp.js'
import { publicUserSelect, serializeUser } from '../lib/serialize.js'
import { staffInclude } from '../lib/staff.js'
import { image, text } from '../lib/validate.js'
import { requireAuth } from '../middleware/auth.js'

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
  asyncHandler(async (req, res) => {
    const { name, email, password, image } = req.body
    requireFields(req.body, ['name', 'email', 'password'])

    if (String(password).length < 6) {
      throw new AppError(400, 'Password must be at least 6 characters')
    }

    const normalized = normalizeEmail(email)
    const existing = await prisma.user.findUnique({ where: { email: normalized } })
    if (existing) throw new AppError(409, 'An account with that email already exists')

    await prisma.user.create({
      data: {
        name: String(name).trim(),
        email: normalized,
        password: await hashPassword(password),
        image: image || '',
        role: 'CUSTOMER',
        emailVerified: false,
      },
    })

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
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['email', 'password'])
    const email = normalizeEmail(req.body.email)

    const user = await prisma.user.findUnique({
      where: { email },
      include: { store: true, staff: staffInclude },
    })
    if (!user || !(await comparePassword(req.body.password, user.password))) {
      throw new AppError(401, 'Invalid email or password')
    }

    if (!user.emailVerified) {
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
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['email'])
    const email = normalizeEmail(req.body.email)
    const user = await prisma.user.findUnique({ where: { email } })

    let otp = {}
    if (user) {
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
    if (String(req.body.password).length < 6) {
      throw new AppError(400, 'Password must be at least 6 characters')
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

    const user = await prisma.user.update({
      where: { email: payload.email },
      data: {
        password: await hashPassword(req.body.password),
        emailVerified: true,
      },
      include: { store: true, staff: staffInclude },
    })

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
    res.json({ user: req.user })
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
    res.json({ user })
  }),
)

router.post('/logout', (_req, res) => {
  res.json({ ok: true })
})

export default router
