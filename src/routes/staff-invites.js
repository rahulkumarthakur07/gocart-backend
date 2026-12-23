import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

router.use(requireAuth)

// An invite belongs to an email address, and nobody can sign in before proving they own
// theirs. So the invite needs no secret link.
const openInvites = (req) => {
  if (!req.user.emailVerified) throw new AppError(403, 'Verify your email to continue')
  return { email: req.user.email, userId: null }
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const invites = await prisma.staffMember.findMany({
      where: openInvites(req),
      select: { id: true, role: true, permissions: true, store: { select: { name: true, logo: true } } },
      orderBy: { createdAt: 'desc' },
    })
    res.json(invites)
  }),
)

router.post(
  '/:id/accept',
  asyncHandler(async (req, res) => {
    const where = { id: req.params.id, ...openInvites(req) }
    if (!(await prisma.staffMember.findFirst({ where }))) throw new AppError(404, 'Invite not found')
    const { staff, store, role, id } = req.user
    if (staff) throw new AppError(409, `You already work for ${staff.store.name}. An account can be staff in one store only.`)
    if (store || role === 'ADMIN') throw new AppError(409, 'This account runs a store or the marketplace, so it cannot be staff. Use another account.')

    const { count } = await prisma.staffMember.updateMany({ where, data: { userId: id, joinedAt: new Date() } })
    if (!count) throw new AppError(404, 'Invite not found')
    res.json({ ok: true })
  }),
)

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const { count } = await prisma.staffMember.deleteMany({ where: { id: req.params.id, ...openInvites(req) } })
    if (!count) throw new AppError(404, 'Invite not found')
    res.json({ ok: true })
  }),
)

export default router
