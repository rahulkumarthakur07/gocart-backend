// AI apps connected to a store, and their keys and tokens. Only hashes are stored. These
// tokens work on /mcp and nowhere else, and an account's own token does not work there.
import { createHash, randomBytes } from 'node:crypto'
import { currencySelect } from '../currency.js'
import { AppError } from '../http.js'
import { withStoreLock } from '../plans.js'
import { prisma } from '../prisma.js'
import { mcpLimits } from './quota.js'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
export const ACCESS_SECONDS = 60 * 60
const LIFETIME = { CODE: MINUTE, ACCESS: ACCESS_SECONDS * 1000, REFRESH: 60 * DAY }
const PREFIX = { KEY: 'ymk_', CODE: 'ymc_', ACCESS: 'yma_', REFRESH: 'ymr_' }
// An answer can get lost on the way, so a refresh token may be used again for this long.
const REFRESH_AGAIN = MINUTE

const hashOf = (token) => createHash('sha256').update(String(token)).digest('hex')

export class TokenError extends Error {}

async function issue(tx, connectionId, type, extra = {}) {
  const token = PREFIX[type] + randomBytes(32).toString('base64url')
  const expiresAt = LIFETIME[type] ? new Date(Date.now() + LIFETIME[type]) : null
  await tx.mcpToken.create({ data: { hash: hashOf(token), connectionId, type, expiresAt, ...extra } })
  return token
}

// The connection behind an Authorization header, with its store, or null.
export async function findConnection(token) {
  const found = await prisma.mcpToken.findUnique({
    where: { hash: hashOf(token) },
    include: { connection: { include: { store: { include: { currency: { select: currencySelect }, user: { select: { suspendedAt: true } } } } } } },
  })
  if (!found || !['KEY', 'ACCESS'].includes(found.type)) return null
  if (found.expiresAt && found.expiresAt <= new Date()) return null
  const { connection } = found
  // The apps of a suspended owner wait with them.
  if (connection.revokedAt || connection.store.user.suspendedAt) return null
  if (!connection.lastUsedAt || Date.now() - connection.lastUsedAt > MINUTE) {
    await prisma.mcpConnection.updateMany({ where: { id: connection.id }, data: { lastUsedAt: new Date() } })
  }
  return { ...connection, expiresAt: found.expiresAt }
}

export const activeConnections = (storeId, client = prisma) =>
  client.mcpConnection.findMany({ where: { storeId, revokedAt: null }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] })

// After a move to a smaller plan the oldest connections keep working.
export async function isPaused(connection, limit) {
  const active = await activeConnections(connection.storeId)
  return active.findIndex(({ id }) => id === connection.id) >= limit
}

async function connect(tx, store, data) {
  const { allowed, connections, plan } = await mcpLimits(store.id, tx)
  if (!allowed) throw new AppError(403, `AI assistants are not included in your ${plan.name} plan`)
  const active = await activeConnections(store.id, tx)
  // The same app again keeps its place, and gets what was chosen now.
  const same = data.clientId && active.find(({ clientId }) => clientId === data.clientId)
  if (same) return tx.mcpConnection.update({ where: { id: same.id }, data })
  if (active.length >= connections) {
    throw new AppError(403, `Your store can connect ${connections} AI ${connections === 1 ? 'app' : 'apps'}. Disconnect one or upgrade your plan.`)
  }
  return tx.mcpConnection.create({ data: { ...data, storeId: store.id } })
}

export const createKey = (store, { name, scopes }) =>
  withStoreLock(store.id, async (tx) => {
    const connection = await connect(tx, store, { name, scopes })
    return { connection, key: await issue(tx, connection.id, 'KEY') }
  })

export const createCode = (store, { name, clientId, scopes, challenge, redirectUri }) =>
  withStoreLock(store.id, async (tx) => {
    const connection = await connect(tx, store, { name, clientId, scopes })
    return issue(tx, connection.id, 'CODE', { challenge, redirectUri })
  })

export async function disconnect(storeId, id) {
  const { count } = await prisma.mcpConnection.updateMany({ where: { id, storeId, revokedAt: null }, data: { revokedAt: new Date() } })
  if (!count) throw new AppError(404, 'Connection not found')
  await prisma.mcpToken.deleteMany({ where: { connectionId: id } })
}

// Makes the app sign in again. The owner's choice stays.
const signOut = (connectionId) => prisma.mcpToken.deleteMany({ where: { connectionId, type: { not: 'KEY' } } })

async function pair(connection) {
  return prisma.$transaction(async (tx) => {
    await tx.mcpToken.deleteMany({ where: { connectionId: connection.id, expiresAt: { lt: new Date() } } })
    return {
      access_token: await issue(tx, connection.id, 'ACCESS'),
      token_type: 'Bearer',
      expires_in: ACCESS_SECONDS,
      refresh_token: await issue(tx, connection.id, 'REFRESH'),
      // What the owner allowed, which can be less than the app asked for.
      scope: connection.scopes.join(' '),
    }
  })
}

// Marks a code or refresh token as used, once. `again` says how long it may be used again.
async function use(token, type, clientId, again = 0) {
  const hash = hashOf(token)
  const now = new Date()
  const { count } = await prisma.mcpToken.updateMany({ where: { hash, type, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } })
  const found = await prisma.mcpToken.findUnique({ where: { hash }, include: { connection: true } })
  if (!found || found.type !== type || found.expiresAt <= now || found.connection.revokedAt) throw new TokenError()
  if (!count && now - found.usedAt > again) {
    // Two parties have it, and one of them should not.
    await signOut(found.connectionId)
    throw new TokenError()
  }
  if (found.connection.clientId !== clientId) throw new TokenError()
  return found
}

export async function exchangeCode({ code, clientId, redirectUri, verifier }) {
  const found = await use(code, 'CODE', clientId)
  const challenge = createHash('sha256').update(String(verifier ?? '')).digest('base64url')
  if (found.redirectUri !== redirectUri || found.challenge !== challenge) throw new TokenError()
  return pair(found.connection)
}

export const refresh = async ({ token, clientId }) => pair((await use(token, 'REFRESH', clientId, REFRESH_AGAIN)).connection)

export async function revokeToken(token) {
  const found = await prisma.mcpToken.findUnique({ where: { hash: hashOf(token) } })
  if (found && ['ACCESS', 'REFRESH'].includes(found.type)) await signOut(found.connectionId)
}
