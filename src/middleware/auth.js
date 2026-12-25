import { isLiveStore } from '../lib/catalog.js'
import { currencySelect } from '../lib/currency.js'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { publicUserSelect } from '../lib/serialize.js'
import { staffInclude } from '../lib/staff.js'
import { readBearerToken, verifyToken } from '../lib/auth.js'
import { SUSPENDED } from '../lib/suspended.js'
import { mayDuringImpersonation, openImpersonation, recordAction } from '../lib/impersonation.js'

export { SUSPENDED }

// Who the token is of, or null. With the token of an admin in a store's dashboard it is the seller,
// and req.impersonation says who is really there.
async function loadUser(req, { sub, iat, imp }) {
  const user = await prisma.user.findUnique({
    where: { id: String(sub ?? '') },
    select: {
      ...publicUserSelect,
      suspendedAt: true,
      sessionsFrom: true,
      store: { include: { currency: { select: currencySelect } } },
      staff: staffInclude,
    },
  })
  if (!user) return null
  const { suspendedAt, sessionsFrom, ...known } = user
  // A token from before the account was suspended is worth nothing.
  if (suspendedAt) throw new AppError(401, SUSPENDED)
  if (sessionsFrom && iat < Math.floor(sessionsFrom.getTime() / 1000)) throw new AppError(401, 'Sign in again')
  if (imp) req.impersonation = await openImpersonation(imp, user.id)
  return known
}

export const optionalAuth = asyncHandler(async (req, _res, next) => {
  const token = readBearerToken(req)
  if (!token) return next()

  try {
    const payload = verifyToken(token)
    req.user = await loadUser(req, payload)
  } catch {
    req.user = null
  }
  // What a guest may do, an admin does as a guest or not at all: never in the seller's name.
  if (req.impersonation && !mayDuringImpersonation(req)) throw new AppError(403, 'Exit the store first')
  next()
})

export const requireAuth = asyncHandler(async (req, res, next) => {
  const token = readBearerToken(req)
  if (!token) throw new AppError(401, 'Authentication required')

  let payload
  try {
    payload = verifyToken(token)
  } catch {
    throw new AppError(401, 'Invalid or expired token')
  }

  const user = await loadUser(req, payload)
  if (!user) throw new AppError(401, 'User not found')
  req.user = user
  if (req.impersonation) {
    if (!mayDuringImpersonation(req)) throw new AppError(403, 'You cannot do this while you are in the store of a vendor. Exit the store first.')
    recordAction(req, res)
  }
  next()
})

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) return next(new AppError(401, 'Authentication required'))
    // Whatever the account is, an admin in a store's dashboard is a seller there and nothing more.
    if (!roles.includes(req.user.role) || (req.impersonation && roles.includes('ADMIN'))) {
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
