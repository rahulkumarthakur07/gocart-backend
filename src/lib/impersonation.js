// An admin working in the dashboard of a store, to help its owner. The admin gets a token of their
// own for the seller's account. No password is asked for, shown or changed. ImpersonationSession is
// the record: who, whose store, from when to when, and what was changed. The token is worth nothing
// without it, so ending the record ends the session at once, and so does an admin who is no longer one.
import { AppError } from './http.js'
import { logAdmin } from './admin-log.js'
import { signImpersonation } from './auth.js'
import { isLiveStore } from './catalog.js'
import { prisma } from './prisma.js'
import { serializeUser } from './serialize.js'
import { staffInclude } from './staff.js'

const HOURS = 1
const over = () => new AppError(401, 'This session in the store has ended', 'impersonation_over')
const isOpen = () => ({ endedAt: null, expiresAt: { gt: new Date() } })

export async function startImpersonation(req, storeId) {
  const store = await prisma.store.findUnique({ where: { id: storeId }, include: { user: { include: { store: true, staff: staffInclude } } } })
  if (!store) throw new AppError(404, 'Store not found')
  const { user } = store
  // Another admin's account would be more than a store.
  if (user.role !== 'VENDOR') throw new AppError(403, 'This store belongs to an admin, so nobody can work in it for them')
  if (user.suspendedAt) throw new AppError(409, 'The account of this vendor is suspended')
  if (!isLiveStore(store)) throw new AppError(409, 'This store is turned off, so its dashboard is closed. Turn it on first.')

  const session = await prisma.$transaction(async (tx) => {
    // One store at a time.
    await tx.impersonationSession.updateMany({ where: { adminId: req.user.id, ...isOpen() }, data: { endedAt: new Date() } })
    const made = await tx.impersonationSession.create({
      data: {
        adminId: req.user.id, adminName: req.user.name, userId: user.id, vendorName: user.name, storeId: store.id, storeName: store.name,
        expiresAt: new Date(Date.now() + HOURS * 60 * 60 * 1000),
      },
    })
    await logAdmin(req, 'vendor.impersonated', store.name, `Started, as ${user.name}`, tx)
    return made
  })
  return { token: signImpersonation(user, session), user: serializeUser(user), impersonation: describe(session) }
}

const describe = ({ id, adminName, vendorName, storeName, expiresAt }) => ({ id, adminName, vendorName, storeName, expiresAt })

// Ends one of an admin's own. Ending it twice changes nothing.
export async function endImpersonation(req, id) {
  const { count } = await prisma.impersonationSession.updateMany({ where: { id, adminId: req.user.id, ...isOpen() }, data: { endedAt: new Date() } })
  const session = await prisma.impersonationSession.findFirst({ where: { id, adminId: req.user.id } })
  if (!session) throw new AppError(404, 'Session not found')
  if (count) await logAdmin(req, 'vendor.impersonated', session.storeName, 'Ended')
  return { ok: true }
}

// The open session of a token, checked on every request. Throws once it is over.
export async function openImpersonation(id, userId) {
  const session = await prisma.impersonationSession.findFirst({ where: { id: String(id), userId, ...isOpen(), admin: { role: 'ADMIN', suspendedAt: null } } })
  if (!session) throw over()
  return { ...describe(session), adminId: session.adminId }
}

// Reading is allowed, and working in the store. What would outlast the session or speak for the
// person is not: their profile and orders, who works in the store, the keys of AI apps, its mail
// server, its accounts for payments and couriers, and messages to support.
const OPEN = /^\/api\/(vendor|uploads)(\/|$)/
const CLOSED = /^\/api\/vendor\/(staff|mcp|integrations\/smtp|support|providers)(\/|$)/
export function mayDuringImpersonation({ method, originalUrl }) {
  if (['GET', 'HEAD'].includes(method)) return true
  try {
    // The routes also match other ways to write the same address.
    const path = decodeURIComponent(originalUrl.split('?')[0]).toLowerCase()
    return OPEN.test(path) && !CLOSED.test(path)
  } catch {
    return false
  }
}

// Adds every change to the record once it is answered. Not what was in it.
export function recordAction({ method, originalUrl, impersonation }, res) {
  if (['GET', 'HEAD'].includes(method)) return
  res.once('finish', () => {
    prisma.impersonationAction
      .create({ data: { sessionId: impersonation.id, method, path: originalUrl.split('?')[0].slice(0, 200), status: res.statusCode } })
      .catch((error) => console.error('[Yetiwize] A change by an admin was not recorded:', error.message))
  })
}
