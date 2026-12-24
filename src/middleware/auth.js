import { isLiveStore } from '../lib/catalog.js'
import { currencySelect } from '../lib/currency.js'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { publicUserSelect } from '../lib/serialize.js'
import { staffInclude } from '../lib/staff.js'
import { readBearerToken, verifyToken } from '../lib/auth.js'

export const SUSPENDED = 'This account is suspended. Contact us if you think this is a mistake.'

async function loadUser(userId) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...publicUserSelect,
      suspendedAt: true,
      store: { include: { currency: { select: currencySelect } } },
      staff: staffInclude,
    },
  })
  if (!user) return null
  const { suspendedAt, ...known } = user
  // A token from before the account was suspended is worth nothing.
  if (suspendedAt) throw new AppError(401, SUSPENDED)
  return known
}

export const optionalAuth = asyncHandler(async (req, _res, next) => {
  const token = readBearerToken(req)
  if (!token) return next()

  try {
    const payload = verifyToken(token)
    req.user = await loadUser(payload.sub)
  } catch {
    req.user = null
  }
  next()
})

export const requireAuth = asyncHandler(async (req, _res, next) => {
  const token = readBearerToken(req)
  if (!token) throw new AppError(401, 'Authentication required')

  let payload
  try {
    payload = verifyToken(token)
  } catch {
    throw new AppError(401, 'Invalid or expired token')
  }

  const user = await loadUser(payload.sub)
  if (!user) throw new AppError(401, 'User not found')
  req.user = user
  next()
})

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError(401, 'Authentication required'))
    if (!roles.includes(req.user.role)) {
      return next(new AppError(403, 'You are not authorized to access this resource'))
    }
    next()
  }
}

export const requireAdmin = [requireAuth, requireRole('ADMIN')]

export const requireVendorStore = [
  requireAuth,
  asyncHandler(async (req, _res, next) => {
    const { role, staff } = req.user
    const isSeller = role === 'VENDOR' || role === 'ADMIN'
    const owned = isSeller ? req.user.store : null
    if (!isSeller && !staff) throw new AppError(403, 'You are not authorized to access this resource')
    const store = owned || staff?.store
    if (!store) throw new AppError(403, 'No store is linked to this account')
    if (!isLiveStore(store)) {
      throw new AppError(403, store.status === 'pending' && store.trialEndsAt
        ? 'The trial has ended. The store opens again once an admin approves it.'
        : 'Store is not approved or is inactive')
    }
    req.store = store
    // Set for staff only. The vendor routes check their permissions.
    if (!owned) req.staff = staff
    next()
  }),
]
