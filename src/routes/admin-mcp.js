import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { has, onePage, readList } from '../lib/lists.js'
import { mcpEnabled, mcpLimits, monthOf } from '../lib/mcp/quota.js'
import { parseGrant } from '../lib/integrations.js'
import { bool } from '../lib/validate.js'

// Mounted by admin.js, which checks the admin role.
const router = Router()

// Every store that has connected an AI app, used one this month, or was let in by an admin.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { month, resetAt } = monthOf()
    const asked = readList(req.query, { name: 1 }, ['name', 'asc'])
    const uses = { OR: [{ mcpConnections: { some: { revokedAt: null } } }, { mcpUsage: { some: { month } } }, { integrations: { some: { key: 'mcp', granted: true } } }] }
    const where = { AND: [uses, ...(asked.q ? [{ OR: [{ name: has(asked.q) }, { username: has(asked.q) }] }] : [])] }
    const { rows, ...paging } = await onePage(asked, async (part) => {
      const [rows, total] = await Promise.all([
        prisma.store.findMany({
          where,
          select: {
            id: true,
            name: true,
            username: true,
            mcpUsage: { where: { month } },
            integrations: { where: { key: 'mcp', granted: true }, select: { readLimit: true, writeLimit: true } },
            _count: { select: { mcpConnections: { where: { revokedAt: null } }, mcpCalls: { where: { ok: false, createdAt: { gte: month } } } } },
          },
          orderBy: [{ name: asked.dir }, { id: 'asc' }],
          ...part,
        }),
        prisma.store.count({ where }),
      ])
      return { rows, total }
    })
    const items = await Promise.all(rows.map(async ({ mcpUsage: [usage], integrations: [grant], _count, ...store }) => {
      const { plan, allowed, reads, writes } = await mcpLimits(store.id)
      return {
        ...store,
        plan: plan.name,
        allowed,
        limits: { reads, writes },
        used: { reads: usage?.reads ?? 0, writes: usage?.writes ?? 0 },
        failed: _count.mcpCalls,
        connections: _count.mcpConnections,
        grant: grant ?? null,
      }
    }))
    res.json({ items, ...paging, enabled: await mcpEnabled(), resetAt })
  }),
)

// The switch for all stores.
router.put(
  '/',
  asyncHandler(async (req, res) => {
    const enabled = bool(req.body.enabled, 'enabled')
    await prisma.mcpSettings.upsert({ where: { id: 'default' }, create: { id: 'default', enabled }, update: { enabled } })
    await prisma.integrationSwitch.upsert({ where: { key: 'mcp' }, create: { key: 'mcp', enabled }, update: { enabled } })
    res.json({ enabled })
  }),
)

// What one store gets besides its plan: { readLimit, writeLimit }, or { granted: false } to
// leave it with the plan.
router.patch(
  '/stores/:storeId',
  asyncHandler(async (req, res) => {
    const { count } = await prisma.storeIntegration.updateMany({
      where: { storeId: req.params.storeId, key: 'mcp', granted: true },
      data: req.body.granted === false ? { granted: false, requestStatus: null, readLimit: null, writeLimit: null } : parseGrant(req.body),
    })
    if (!count) throw new AppError(404, 'This store has no access of its own')
    res.json({ ok: true })
  }),
)

export default router
