import { createHash } from 'node:crypto'
import { prisma } from './prisma.js'
import { AppError, asyncHandler } from './http.js'

const MINUTE = 60 * 1000

// Kept in the database, so a restart does not reset the counts and several API processes
// share them. The key is hashed: it can hold an email address or an IP address.
const hashed = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

// Counts one try. Throws 429 once there were more than `max` within `minutes` of the first.
export async function countTry(parts, max, minutes) {
  const now = new Date()
  const resetAt = new Date(now.getTime() + minutes * MINUTE)
  const [row] = await prisma.$queryRaw`
    INSERT INTO "RateLimit" ("key", "count", "resetAt") VALUES (${hashed(parts)}, 1, ${resetAt})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RateLimit"."resetAt" <= ${now} THEN 1 ELSE "RateLimit"."count" + 1 END,
      "resetAt" = CASE WHEN "RateLimit"."resetAt" <= ${now} THEN ${resetAt} ELSE "RateLimit"."resetAt" END
    RETURNING "count", "resetAt"`
  if (Math.random() < 0.01) await prisma.rateLimit.deleteMany({ where: { resetAt: { lt: now } } })
  if (row.count <= max) return

  const wait = row.resetAt - now
  const left = Math.max(1, Math.ceil(wait / MINUTE))
  const error = new AppError(429, `Too many attempts. Try again in ${left} ${left === 1 ? 'minute' : 'minutes'}.`)
  error.retryAfter = Math.max(1, Math.ceil(wait / 1000))
  throw error
}

export const forgetTries = (...keys) => prisma.rateLimit.deleteMany({ where: { key: { in: keys.map(hashed) } } })

// The visitor's address, or null when only the proxy's own is known: counting that one would
// lock everybody out together.
export function clientIp(req) {
  const ip = String(req.ip || '').replace(/^::ffff:/, '')
  return !ip || /^(::1$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd])/i.test(ip) ? null : ip
}

export function limitIp(name, max, minutes) {
  return asyncHandler(async (req, _res, next) => {
    const ip = clientIp(req)
    if (ip) await countTry([name, ip], max, minutes)
    next()
  })
}
