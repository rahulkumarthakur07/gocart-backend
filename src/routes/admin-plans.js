import { Router } from 'express'
import { getDefaultCurrency } from '../lib/currency.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { INTEGRATIONS, switchedOff } from '../lib/integrations.js'
import { STARTER_PLAN_ID } from '../lib/plan-catalog.js'
import { prisma } from '../lib/prisma.js'
import { bool, idList, integer, money, text } from '../lib/validate.js'

// Mounted by admin.js, which checks the admin role.
const router = Router()

const include = {
  templates: { select: { templateId: true } },
  integrations: { select: { key: true } },
  _count: { select: { subscriptions: true, requests: true } },
}
const features = ['inventoryAlerts', 'salesReports', 'advancedReports', 'priorityListing', 'shareLinkStats', 'isActive', 'isFeatured']
// Cash on delivery belongs to every plan, so it is not a choice.
const choices = INTEGRATIONS.filter((item) => !item.always)

const serialize = ({ templates, integrations, _count, ...plan }) => ({
  ...plan,
  isStarter: plan.id === STARTER_PLAN_ID,
  templateIds: templates.map((row) => row.templateId),
  integrationKeys: integrations.map((row) => row.key),
  stores: _count.subscriptions,
  requests: _count.requests,
})

async function find(id) {
  const plan = await prisma.plan.findUnique({ where: { id }, include })
  if (!plan) throw new AppError(404, 'Plan not found')
  return plan
}

// An empty limit is no limit.
const limit = (value, label) => (value === null || value === '' ? null : integer(value, label))

async function parsePlan(body, existing) {
  const has = (name) => !existing || body[name] !== undefined
  const starter = existing?.id === STARTER_PLAN_ID
  const data = {}
  if (has('name')) data.name = text(body.name, 'Name', 40)
  if (has('description')) data.description = text(body.description, 'Description', 120)
  if (has('price')) {
    if (starter && Number(body.price) !== 0) throw new AppError(400, 'Every store starts on this plan, so it stays free')
    data.price = starter ? 0 : money(body.price, 'Price', (await getDefaultCurrency()).decimalPlaces)
  }
  if (has('maxProducts')) data.maxProducts = limit(body.maxProducts ?? null, 'Products')
  if (has('maxActiveOffers')) data.maxActiveOffers = limit(body.maxActiveOffers ?? null, 'Active offers')
  if (has('maxShareLinks')) data.maxShareLinks = limit(body.maxShareLinks ?? null, 'Tracked links')
  if (has('maxStaff')) data.maxStaff = integer(body.maxStaff, 'Staff members', { max: 1000 })
  for (const name of features) if (body[name] !== undefined) data[name] = bool(body[name], name)
  if (starter && data.isActive === false) throw new AppError(400, 'Every store starts on this plan, so it cannot be hidden')
  if (body.mcpReadsPerMonth !== undefined) data.mcpReadsPerMonth = limit(body.mcpReadsPerMonth, 'Reads per month')
  if (body.mcpWritesPerMonth !== undefined) data.mcpWritesPerMonth = limit(body.mcpWritesPerMonth, 'Writes per month')
  if (body.mcpCallsPerMinute !== undefined) data.mcpCallsPerMinute = integer(body.mcpCallsPerMinute, 'Calls per minute', { min: 1, max: 1000 })
  if (body.mcpConnections !== undefined) data.mcpConnections = integer(body.mcpConnections, 'AI apps', { min: 1, max: 100 })
  if (body.mcpAccess !== undefined) data.mcpAccess = bool(body.mcpAccess, 'AI assistant')

  const replace = existing ? { deleteMany: {} } : {}
  if (body.integrationKeys !== undefined) {
    const keys = idList(body.integrationKeys, 'Integrations')
    if (!keys.every((key) => choices.some((item) => item.key === key))) throw new AppError(400, 'Unknown integration')
    data.integrations = { ...replace, create: keys.map((key) => ({ key })) }
    data.mcpAccess = keys.includes('mcp')
  }
  if (data.mcpAccess && !existing?.mcpAccess) {
    if (data.mcpReadsPerMonth === undefined && (existing?.mcpReadsPerMonth ?? 0) === 0) data.mcpReadsPerMonth = 2000
    if (data.mcpWritesPerMonth === undefined && (existing?.mcpWritesPerMonth ?? 0) === 0) data.mcpWritesPerMonth = 300
    if ((data.mcpCallsPerMinute ?? existing?.mcpCallsPerMinute ?? 0) < 1) data.mcpCallsPerMinute = 30
    if ((data.mcpConnections ?? existing?.mcpConnections ?? 0) < 1) data.mcpConnections = 2
  }
  if (body.templateIds !== undefined) {
    const ids = idList(body.templateIds, 'Templates')
    if ((await prisma.template.count({ where: { id: { in: ids } } })) !== ids.length) throw new AppError(400, 'Unknown template')
    data.templates = { ...replace, create: ids.map((templateId) => ({ templateId })) }
  }
  return data
}

// Plans are listed by price, and one at most stands out.
async function settle(tx, plan) {
  if (plan.isFeatured) await tx.plan.updateMany({ where: { id: { not: plan.id }, isFeatured: true }, data: { isFeatured: false } })
  const plans = await tx.plan.findMany({ orderBy: [{ price: 'asc' }, { sortOrder: 'asc' }], select: { id: true, sortOrder: true } })
  for (const [index, { id, sortOrder }] of plans.entries()) {
    if (sortOrder !== index + 1) await tx.plan.update({ where: { id }, data: { sortOrder: index + 1 } })
  }
  return tx.plan.findUniqueOrThrow({ where: { id: plan.id }, include })
}

async function keepMcpLink(plan) {
  if (plan.mcpAccess) {
    await prisma.planIntegration.upsert({
      where: { planId_key: { planId: plan.id, key: 'mcp' } },
      create: { planId: plan.id, key: 'mcp' },
      update: {},
    })
  } else {
    await prisma.planIntegration.deleteMany({ where: { planId: plan.id, key: 'mcp' } })
  }
}

async function assertNameFree(name, id) {
  if (name && (await prisma.plan.findFirst({ where: { name: { equals: name, mode: 'insensitive' }, id: { not: id } } }))) {
    throw new AppError(409, `There is already a plan called ${name}`)
  }
}

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const [plans, templates, off] = await Promise.all([
      prisma.plan.findMany({ include, orderBy: { sortOrder: 'asc' } }),
      prisma.template.findMany({ select: { id: true, name: true, isPublished: true }, orderBy: { createdAt: 'asc' } }),
      switchedOff(),
    ])
    res.json({
      plans: plans.map(serialize),
      integrations: choices.map(({ key, name }) => ({ key, name, enabled: !off.has(key) })),
      templates,
    })
  }),
)

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const data = await parsePlan(req.body)
    await assertNameFree(data.name)
    const slug = data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'plan'
    const taken = new Set((await prisma.plan.findMany({ where: { id: { startsWith: slug } }, select: { id: true } })).map((row) => row.id))
    let id = slug
    for (let n = 2; taken.has(id); n += 1) id = `${slug}-${n}`
    const plan = await prisma.$transaction(async (tx) => settle(tx, await tx.plan.create({ data: { id, sortOrder: taken.size + 1000, ...data } })))
    await keepMcpLink(plan)
    res.status(201).json(serialize(await find(plan.id)))
  }),
)

// Limits and features count at once for the stores on the plan.
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const existing = await find(req.params.id)
    const data = await parsePlan(req.body, existing)
    await assertNameFree(data.name, existing.id)
    const plan = await prisma.$transaction(async (tx) => settle(tx, await tx.plan.update({ where: { id: existing.id }, data })))
    await keepMcpLink(plan)
    res.json(serialize(await find(plan.id)))
  }),
)

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const plan = await find(req.params.id)
    if (plan.id === STARTER_PLAN_ID) throw new AppError(400, 'Every store starts on this plan, so it cannot be deleted')
    // Checked by the delete itself, so a store cannot slip in between.
    const { count } = await prisma.plan.deleteMany({ where: { id: plan.id, subscriptions: { none: {} }, requests: { none: {} } } })
    if (!count) throw new AppError(409, 'Stores use or asked for this plan, so it cannot be deleted. Hide it instead.')
    res.json({ ok: true })
  }),
)

export default router
