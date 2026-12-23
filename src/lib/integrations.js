import { prisma } from './prisma.js'
import { AppError } from './http.js'
import { getEffectivePlan } from './plans.js'

// Catalog lives in code. minPlanId is the cheapest plan that includes the app.
export const INTEGRATIONS = [
  {
    key: 'smtp',
    name: 'Email SMTP',
    description: 'Send store mail from your own mail server, including staff invites.',
    minPlanId: 'growth',
    configurable: true,
  },
  {
    key: 'stripe',
    name: 'Card payments',
    description: 'Accept cards at checkout. Stripe stays off until card checkout is enabled for the marketplace.',
    minPlanId: 'business',
    configurable: false,
  },
  {
    key: 'cod',
    name: 'Cash on delivery',
    description: 'Shoppers pay when the order arrives. This is the live checkout method.',
    minPlanId: 'starter',
    configurable: false,
  },
]

export function getIntegration(key) {
  return INTEGRATIONS.find((item) => item.key === key) || null
}

export async function listPlansById(client = prisma) {
  const plans = await client.plan.findMany()
  return Object.fromEntries(plans.map((plan) => [plan.id, plan]))
}

export function planIncludes(plan, integration, plansById) {
  const min = plansById[integration.minPlanId]
  return Boolean(plan && min && plan.sortOrder >= min.sortOrder)
}

export async function accessForStore(storeId, client = prisma) {
  const [plan, grants, plansById, smtp] = await Promise.all([
    getEffectivePlan(storeId, client),
    client.storeIntegration.findMany({ where: { storeId } }),
    listPlansById(client),
    client.storeSmtp.findUnique({ where: { storeId } }),
  ])
  const byKey = Object.fromEntries(grants.map((row) => [row.key, row]))
  return { plan, grants: byKey, plansById, smtp }
}

export function serializeIntegration(integration, { plan, grants, plansById, smtp }) {
  const row = grants[integration.key]
  const included = planIncludes(plan, integration, plansById)
  const granted = Boolean(row?.granted)
  const allowed = included || granted
  return {
    key: integration.key,
    name: integration.name,
    description: integration.description,
    minPlan: {
      id: plansById[integration.minPlanId].id,
      name: plansById[integration.minPlanId].name,
    },
    configurable: integration.configurable,
    included,
    granted,
    allowed,
    requestStatus: row?.requestStatus || null,
    requestedAt: row?.requestedAt || null,
    enabled: integration.key === 'smtp' ? Boolean(smtp?.enabled) : allowed && integration.key === 'cod',
    configured: integration.key === 'smtp' ? Boolean(smtp?.host && smtp?.fromEmail) : false,
  }
}

export async function catalogForStore(storeId, client = prisma) {
  const access = await accessForStore(storeId, client)
  return {
    plan: { id: access.plan.id, name: access.plan.name, sortOrder: access.plan.sortOrder },
    integrations: INTEGRATIONS.map((item) => serializeIntegration(item, access)),
  }
}

export async function assertIntegrationAllowed(storeId, key, client = prisma) {
  const integration = getIntegration(key)
  if (!integration) throw new AppError(404, 'Integration not found')
  const access = await accessForStore(storeId, client)
  const item = serializeIntegration(integration, access)
  if (!item.allowed) {
    throw new AppError(403, `${integration.name} is not included in your ${access.plan.name} plan`)
  }
  return item
}

export async function requestIntegration(storeId, key) {
  const integration = getIntegration(key)
  if (!integration) throw new AppError(404, 'Integration not found')
  const access = await accessForStore(storeId)
  const item = serializeIntegration(integration, access)
  if (item.allowed) {
    throw new AppError(400, `${integration.name} is already included for this store`)
  }
  if (item.requestStatus === 'pending') {
    throw new AppError(409, `${integration.name} is already requested`)
  }
  await prisma.storeIntegration.upsert({
    where: { storeId_key: { storeId, key } },
    create: { storeId, key, requestStatus: 'pending', requestedAt: new Date() },
    update: { requestStatus: 'pending', requestedAt: new Date(), granted: false },
  })
  return catalogForStore(storeId)
}

export async function adminIntegrationBoard() {
  const [plansById, pending, smtp] = await Promise.all([
    listPlansById(),
    prisma.storeIntegration.findMany({
      where: { requestStatus: 'pending' },
      include: {
        store: {
          select: {
            id: true,
            name: true,
            username: true,
            subscription: { include: { plan: true } },
          },
        },
      },
      orderBy: { requestedAt: 'asc' },
    }),
    prisma.smtpSettings.findUnique({ where: { id: 'default' } }),
  ])
  return {
    integrations: INTEGRATIONS.map((item) => ({
      key: item.key,
      name: item.name,
      description: item.description,
      minPlan: { id: plansById[item.minPlanId].id, name: plansById[item.minPlanId].name },
      configurable: item.configurable,
      enabled: item.key === 'smtp' ? Boolean(smtp?.enabled) : item.key === 'cod',
    })),
    requests: pending.map((row) => ({
      id: row.id,
      key: row.key,
      name: getIntegration(row.key)?.name || row.key,
      requestStatus: row.requestStatus,
      requestedAt: row.requestedAt,
      store: { id: row.store.id, name: row.store.name, username: row.store.username },
      plan: row.store.subscription?.plan
        ? { id: row.store.subscription.plan.id, name: row.store.subscription.plan.name }
        : null,
    })),
  }
}

export async function reviewIntegrationRequest(id, action) {
  if (!['approve', 'decline'].includes(action)) {
    throw new AppError(400, 'Action must be approve or decline')
  }
  const row = await prisma.storeIntegration.findUnique({ where: { id } })
  if (!row || row.requestStatus !== 'pending') {
    throw new AppError(404, 'Integration request not found')
  }
  return prisma.storeIntegration.update({
    where: { id },
    data:
      action === 'approve'
        ? { granted: true, requestStatus: 'approved' }
        : { granted: false, requestStatus: 'declined' },
  })
}
