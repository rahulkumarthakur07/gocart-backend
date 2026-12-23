import { currencySelect } from './currency.js'
import { AppError } from './http.js'

export const PERMISSIONS = [
  'products.read',
  'products.write',
  'inventory.read',
  'inventory.write',
  'orders.read',
  'orders.write',
  'customers.read',
  'shipping.write',
  'reviews.read',
  'reviews.reply',
]

// What each role starts with. The owner can then change the permissions one by one.
export const ROLE_PERMISSIONS = {
  MANAGER: PERMISSIONS,
  INVENTORY: ['products.read', 'inventory.read', 'inventory.write'],
  ORDERS: ['orders.read', 'orders.write', 'customers.read', 'shipping.write'],
  SUPPORT: ['orders.read', 'customers.read', 'reviews.read', 'reviews.reply'],
}

// Changing something is no use without seeing it.
const REQUIRES = {
  'products.write': 'products.read',
  'inventory.write': 'inventory.read',
  'orders.write': 'orders.read',
  'reviews.reply': 'reviews.read',
}

// { role?, permissions? }. A role without permissions brings its own. Without a role the
// permissions are picked one by one, and role is null.
export function parseStaffAccess(body, existing) {
  const role = String((body.role === undefined ? existing?.role : body.role) ?? '').toUpperCase() || null
  if (role && !Object.hasOwn(ROLE_PERMISSIONS, role)) {
    throw new AppError(400, 'Role must be MANAGER, INVENTORY, ORDERS or SUPPORT')
  }
  const unchanged = body.role === undefined && existing?.permissions
  const wanted = body.permissions ?? (unchanged || ROLE_PERMISSIONS[role])
  if (!Array.isArray(wanted) || !wanted.length || wanted.some((name) => !PERMISSIONS.includes(name))) {
    throw new AppError(400, 'Choose at least one permission from the list')
  }
  const all = new Set([...wanted, ...wanted.map((name) => REQUIRES[name])])
  return { role, permissions: PERMISSIONS.filter((name) => all.has(name)) }
}

// The part of a user that says where they work. Loaded with every signed-in user.
export const staffInclude = {
  select: {
    id: true,
    role: true,
    permissions: true,
    store: { select: { id: true, name: true, username: true, logo: true, email: true, status: true, isActive: true, trialEndsAt: true, currency: { select: currencySelect } } },
  },
}

// Owners may do everything in their store. req.staff is only set for staff.
export function allows(req, ...permissions) {
  return !req.staff || permissions.some((name) => req.staff.permissions.includes(name))
}

// Route guards for the vendor API. Every route there uses one of these two.
export function can(...permissions) {
  return (req, _res, next) =>
    next(allows(req, ...permissions) ? undefined : new AppError(403, 'You do not have permission to do this'))
}

export function ownerOnly(req, _res, next) {
  next(req.staff ? new AppError(403, 'Only the store owner can do this') : undefined)
}
