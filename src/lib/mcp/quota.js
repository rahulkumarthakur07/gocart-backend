// How much a store's AI apps may do: calls per month from its plan, or from an admin for this
// store, and calls per minute. Counted in the database, since the API can run as several
// processes.
import { Prisma } from '@prisma/client'
import { switchedOff } from '../integrations.js'
import { countTry } from '../limits.js'
import { sendForStore } from '../mail.js'
import { getEffectivePlan } from '../plans.js'
import { prisma } from '../prisma.js'
import { siteUrl } from '../site-url.js'

// Without a plan that includes AI, a store that an admin let in gets these.
const GRANTED = { perMinute: 30, connections: 1 }
const NOTICES = [100, 80]

// null is unlimited, so it wins.
const higher = (a, b) => (a === null || b === null ? null : Math.max(a, b))

// { allowed, reads, writes, perMinute, connections, plan }
export async function mcpLimits(storeId, client = prisma) {
  const [plan, grant] = await Promise.all([
    getEffectivePlan(storeId, client),
    client.storeIntegration.findUnique({ where: { storeId_key: { storeId, key: 'mcp' } } }),
  ])
  const own = plan.mcpAccess
    ? { reads: plan.mcpReadsPerMonth, writes: plan.mcpWritesPerMonth, perMinute: plan.mcpCallsPerMinute, connections: plan.mcpConnections }
    : { reads: 0, writes: 0, perMinute: 0, connections: 0 }
  const granted = Boolean(grant?.granted)
  return {
    plan,
    allowed: plan.mcpAccess || granted,
    ...own,
    ...(granted && {
      reads: higher(own.reads, grant.readLimit ?? 0),
      writes: higher(own.writes, grant.writeLimit ?? 0),
      perMinute: Math.max(own.perMinute, GRANTED.perMinute),
      connections: Math.max(own.connections, GRANTED.connections),
    }),
  }
}

export async function mcpEnabled() {
  if ((await switchedOff()).has('mcp')) return false
  return (await prisma.mcpSettings.findUnique({ where: { id: 'default' } }))?.enabled ?? true
}

// The first day of the month and of the next, UTC.
export function monthOf(now = new Date()) {
  const [year, month] = [now.getUTCFullYear(), now.getUTCMonth()]
  return { month: new Date(Date.UTC(year, month, 1)), resetAt: new Date(Date.UTC(year, month + 1, 1)) }
}

export async function mcpUsage(storeId) {
  const { month, resetAt } = monthOf()
  const row = await prisma.mcpUsage.findUnique({ where: { storeId_month: { storeId, month } } })
  return { reads: row?.reads ?? 0, writes: row?.writes ?? 0, resetAt }
}

const column = (kind) => Prisma.raw(kind === 'writes' ? '"writes"' : '"reads"')
const dayOf = (date) => date.toISOString().slice(0, 10)

// Takes one call from the month, in one statement, so that calls at the same moment cannot
// pass the limit together. Returns { used, month }, or null when there is none left.
export async function takeCall(storeId, kind, limit, now = new Date()) {
  // The first call of a month has no row to compare with.
  if (limit !== null && limit < 1) return null
  const { month } = monthOf(now)
  const name = column(kind)
  const [row] = await prisma.$queryRaw`
    INSERT INTO "McpUsage" ("storeId", "month", ${name}) VALUES (${storeId}, ${dayOf(month)}::date, 1)
    ON CONFLICT ("storeId", "month") DO UPDATE SET ${name} = "McpUsage".${name} + 1
    WHERE ${limit}::int IS NULL OR "McpUsage".${name} < ${limit}::int
    RETURNING ${name} AS "used"`
  return row ? { used: row.used, month } : null
}

export async function giveBack(storeId, kind, month) {
  const name = column(kind)
  await prisma.$executeRaw`
    UPDATE "McpUsage" SET ${name} = GREATEST(${name} - 1, 0)
    WHERE "storeId" = ${storeId} AND "month" = ${dayOf(month)}::date`
}

// Throws 429 when there were too many calls in the last minute.
export const countCall = (storeId, perMinute) => countTry(['mcp', storeId], perMinute, 1)

export function limitMessage(kind, limit, now = new Date()) {
  const { month, resetAt } = monthOf(now)
  const name = (date, options) => date.toLocaleDateString('en-GB', { timeZone: 'UTC', ...options })
  return `This store has used its ${limit} AI ${kind} for ${name(month, { month: 'long', year: 'numeric' })}. They reset on ${name(resetAt, { day: 'numeric', month: 'long', year: 'numeric' })}. The owner can upgrade the plan at ${siteUrl('/store/billing')}`
}

// One email to the owner at 80% and one at 100% of each kind, every month.
export async function noticeUsage(store, kind, limit, { used, month }) {
  if (!limit) return
  const level = NOTICES.find((percent) => used >= Math.ceil((limit * percent) / 100))
  if (!level) return
  const noticed = `${kind}Noticed`
  const { count } = await prisma.mcpUsage.updateMany({ where: { storeId: store.id, month, [noticed]: { lt: level } }, data: { [noticed]: level } })
  if (!count) return
  const { user } = await prisma.store.findUniqueOrThrow({ where: { id: store.id }, select: { user: { select: { email: true } } } })
  const lines = [
    level === 100 ? limitMessage(kind, limit) : `The AI apps connected to ${store.name} have used ${used} of the ${limit} ${kind} your plan includes this month.`,
    level === 100 ? 'Until then, your AI apps cannot do this. Your store and dashboard work as usual.' : `See what they did: ${siteUrl('/store/integrations')}`,
  ]
  await sendForStore(store.id, {
    to: user.email,
    subject: level === 100 ? `${store.name}: AI ${kind} used up for this month` : `${store.name}: ${level}% of the AI ${kind} used`,
    text: lines.join('\n\n'),
    html: lines.map((line) => `<p>${line.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)}</p>`).join(''),
  })
}
