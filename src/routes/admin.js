import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler, requireFields } from '../lib/http.js'
import { requireAdmin } from '../middleware/auth.js'
import { encryptSecret } from '../lib/secret.js'
import { getSmtpRecord, publicSmtpSettings, sendMail } from '../lib/mail.js'

const SMTP_ID = 'default'

function parseSmtpBody(body, existing) {
  const port = Number(body.port ?? existing?.port ?? 587)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AppError(400, 'SMTP port must be between 1 and 65535')
  }

  const enabled = Boolean(body.enabled)
  const host = String(body.host ?? '').trim()
  const fromEmail = String(body.fromEmail ?? '').trim().toLowerCase()
  const username = String(body.username ?? '').trim()
  const fromName = String(body.fromName ?? 'GoCart').trim() || 'GoCart'
  const password = body.password == null ? '' : String(body.password)

  if (enabled && (!host || !fromEmail)) {
    throw new AppError(400, 'Host and from email are required to enable SMTP')
  }
  if (fromEmail && !fromEmail.includes('@')) {
    throw new AppError(400, 'From email is invalid')
  }
  if (enabled && username && !password && !existing?.passwordEnc) {
    throw new AppError(400, 'SMTP password is required')
  }

  return {
    enabled,
    host,
    port,
    secure: Boolean(body.secure),
    username,
    fromEmail,
    fromName,
    password,
  }
}

const router = Router()

router.use(...requireAdmin)

const storeInclude = {
  user: { select: { id: true, name: true, email: true, image: true } },
}

router.get(
  '/dashboard',
  asyncHandler(async (_req, res) => {
    const [products, stores, orders] = await Promise.all([
      prisma.product.count(),
      prisma.store.count({ where: { status: 'approved' } }),
      prisma.order.findMany({
        select: { createdAt: true, total: true },
        orderBy: { createdAt: 'asc' },
      }),
    ])

    res.json({
      products,
      stores,
      orders: orders.length,
      revenue: orders.reduce((sum, order) => sum + order.total, 0).toFixed(2),
      allOrders: orders,
    })
  }),
)

router.get(
  '/stores',
  asyncHandler(async (req, res) => {
    const status = req.query.status ? String(req.query.status) : undefined
    const stores = await prisma.store.findMany({
      where: status ? { status } : { status: 'approved' },
      include: storeInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(stores)
  }),
)

router.get(
  '/stores/pending',
  asyncHandler(async (_req, res) => {
    const stores = await prisma.store.findMany({
      where: { status: 'pending' },
      include: storeInclude,
      orderBy: { createdAt: 'desc' },
    })
    res.json(stores)
  }),
)

router.patch(
  '/stores/:id/status',
  asyncHandler(async (req, res) => {
    const status = String(req.body.status || '').toLowerCase()
    if (!['approved', 'rejected', 'pending'].includes(status)) {
      throw new AppError(400, 'status must be approved, rejected, or pending')
    }

    const store = await prisma.store.update({
      where: { id: req.params.id },
      data: {
        status,
        isActive: status === 'approved',
      },
      include: storeInclude,
    })

    if (status === 'approved') {
      await prisma.user.update({
        where: { id: store.userId },
        data: { role: 'VENDOR' },
      })
    }

    res.json(store)
  }),
)

router.patch(
  '/stores/:id/active',
  asyncHandler(async (req, res) => {
    const store = await prisma.store.findUnique({ where: { id: req.params.id } })
    if (!store) throw new AppError(404, 'Store not found')
    if (store.status !== 'approved') {
      throw new AppError(400, 'Only approved stores can be activated')
    }

    const updated = await prisma.store.update({
      where: { id: store.id },
      data: {
        isActive:
          req.body.isActive == null ? !store.isActive : Boolean(req.body.isActive),
      },
      include: storeInclude,
    })
    res.json(updated)
  }),
)

router.get(
  '/coupons',
  asyncHandler(async (_req, res) => {
    const coupons = await prisma.coupon.findMany({
      orderBy: { createdAt: 'desc' },
    })
    res.json(coupons)
  }),
)

router.post(
  '/coupons',
  asyncHandler(async (req, res) => {
    requireFields(req.body, ['code', 'description', 'discount', 'expiresAt'])
    const coupon = await prisma.coupon.create({
      data: {
        code: String(req.body.code).trim().toUpperCase(),
        description: String(req.body.description),
        discount: Number(req.body.discount),
        forNewUser: Boolean(req.body.forNewUser),
        forMember: Boolean(req.body.forMember),
        isPublic: req.body.isPublic == null ? true : Boolean(req.body.isPublic),
        expiresAt: new Date(req.body.expiresAt),
      },
    })
    res.status(201).json(coupon)
  }),
)

router.delete(
  '/coupons/:code',
  asyncHandler(async (req, res) => {
    await prisma.coupon.delete({
      where: { code: req.params.code.toUpperCase() },
    })
    res.json({ ok: true })
  }),
)

router.get(
  '/smtp',
  asyncHandler(async (_req, res) => {
    const record = await getSmtpRecord()
    res.json(publicSmtpSettings(record))
  }),
)

router.put(
  '/smtp',
  asyncHandler(async (req, res) => {
    const existing = await getSmtpRecord()
    const data = parseSmtpBody(req.body, existing)
    const passwordEnc = data.password
      ? encryptSecret(data.password)
      : existing?.passwordEnc || ''

    const record = await prisma.smtpSettings.upsert({
      where: { id: SMTP_ID },
      create: {
        id: SMTP_ID,
        enabled: data.enabled,
        host: data.host,
        port: data.port,
        secure: data.secure,
        username: data.username,
        passwordEnc,
        fromEmail: data.fromEmail,
        fromName: data.fromName,
      },
      update: {
        enabled: data.enabled,
        host: data.host,
        port: data.port,
        secure: data.secure,
        username: data.username,
        passwordEnc,
        fromEmail: data.fromEmail,
        fromName: data.fromName,
      },
    })

    res.json(publicSmtpSettings(record))
  }),
)

router.post(
  '/smtp/test',
  asyncHandler(async (req, res) => {
    const record = await getSmtpRecord()
    const to = String(req.body.to || req.user.email || '').trim().toLowerCase()
    if (!to || !to.includes('@')) {
      throw new AppError(400, 'Enter a valid test email address')
    }

    await sendMail({
      to,
      subject: 'GoCart SMTP test',
      text: 'This is a test email from GoCart. SMTP is working.',
      html: '<p>This is a test email from GoCart. SMTP is working.</p>',
      settings: record,
    })

    res.json({ ok: true, to })
  }),
)

export default router
