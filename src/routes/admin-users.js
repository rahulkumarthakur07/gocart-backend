import { Router } from 'express'
import { logAdmin } from '../lib/admin-log.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { has, oneOf, sendList, yesNo } from '../lib/lists.js'
import { prisma } from '../lib/prisma.js'
import { bool } from '../lib/validate.js'

// Every account, and who has admin access. Mounted by admin.js, which checks the admin role.
const router = Router()

const select = {
  id: true, name: true, email: true, image: true, role: true, isPlus: true, emailVerified: true, suspendedAt: true,
  store: { select: { id: true, name: true, username: true, status: true, isActive: true } },
  staff: { select: { role: true, store: { select: { name: true } } } },
  _count: { select: { buyerOrders: true } },
}
const serialize = ({ _count, ...user }) => ({ ...user, orders: _count.buyerOrders })

router.get(
  '/',
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'user',
      args: { select },
      search: (q) => [{ name: has(q) }, { email: has(q) }, { store: { name: has(q) } }],
      filters: {
        role: (value) => value === 'STAFF' ? { staff: { isNot: null } } : oneOf(['CUSTOMER', 'VENDOR', 'ADMIN'], (role) => ({ role }))(value),
        status: (value) => ({ active: { suspendedAt: null }, suspended: { suspendedAt: { not: null } }, unverified: { emailVerified: false } })[value],
        plus: yesNo({ isPlus: true }, { isPlus: false }),
      },
      sorts: { name: (dir) => ({ name: dir }), email: (dir) => ({ email: dir }), role: (dir) => ({ role: dir }), orders: (dir) => ({ buyerOrders: { _count: dir } }) },
      sort: ['name', 'asc'],
      map: (users) => users.map(serialize),
    })
  }),
)

// Any of { admin, isPlus, suspended }, each true or false. The role itself is not set here:
// VENDOR follows from an approved store.
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params
    const wanted = {}
    for (const key of ['admin', 'isPlus', 'suspended']) if (req.body[key] !== undefined) wanted[key] = bool(req.body[key], key)
    // Nobody can lock themselves out, so there is always an admin left.
    if (id === req.user.id && (wanted.admin === false || wanted.suspended)) throw new AppError(400, 'You cannot take away your own access. Ask another admin.')

    const user = await prisma.$transaction(async (tx) => {
      // Admins who change each other at the same time wait here, and the second one is checked again.
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "role" = 'ADMIN' OR "id" = ${id} ORDER BY "id" FOR UPDATE`
      const me = await tx.user.findUnique({ where: { id: req.user.id }, select: { role: true, suspendedAt: true } })
      if (me?.role !== 'ADMIN' || me.suspendedAt) throw new AppError(403, 'You are not authorized to access this resource')
      const found = await tx.user.findUnique({ where: { id }, select })
      if (!found) throw new AppError(404, 'User not found')

      const data = {}
      const log = (action, detail) => logAdmin(req, action, `${found.name} (${found.email})`, detail, tx)
      if (wanted.suspended !== undefined && wanted.suspended !== Boolean(found.suspendedAt)) {
        if (wanted.suspended && found.role === 'ADMIN' && wanted.admin !== false) throw new AppError(409, 'Take away the admin access first')
        data.suspendedAt = wanted.suspended ? new Date() : null
        await log('user.suspended', wanted.suspended ? 'Suspended' : 'Allowed again')
      }
      if (wanted.admin !== undefined && wanted.admin !== (found.role === 'ADMIN')) {
        if (wanted.admin && !found.emailVerified) throw new AppError(409, 'This person has not verified their email address yet')
        if (wanted.admin && (wanted.suspended ?? found.suspendedAt)) throw new AppError(409, 'This account is suspended')
        data.role = wanted.admin ? 'ADMIN' : found.store?.status === 'approved' ? 'VENDOR' : 'CUSTOMER'
        await log('user.admin', wanted.admin ? 'Given' : 'Taken away')
      }
      if (wanted.isPlus !== undefined && wanted.isPlus !== found.isPlus) {
        data.isPlus = wanted.isPlus
        await log('user.plus', wanted.isPlus ? 'Added' : 'Removed')
      }
      return tx.user.update({ where: { id }, data, select })
    })
    res.json(serialize(user))
  }),
)

export default router
