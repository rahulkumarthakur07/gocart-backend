import { prisma } from './prisma.js'
import { AppError } from './http.js'
import { getDefaultCurrency } from './currency.js'
import { STARTER_PLAN_ID } from './plan-catalog.js'

export const PERIOD_DAYS = 30

export function periodEndFrom(start = new Date()) {
  return new Date(start.getTime() + PERIOD_DAYS * 24 * 60 * 60 * 1000)
}

// A paid plan counts until currentPeriodEnd, whatever its status. After that the
// store has Starter limits until an admin (later: a Stripe webhook) renews it.
export function isLapsed(subscription, now = new Date()) {
  return Boolean(subscription.currentPeriodEnd && subscription.currentPeriodEnd <= now)
}

// Writes down that a store got a plan, or more time on it, and what that cost. The subscription only
// knows the plan of today. This is what the subscription revenue is added up from.
export async function recordPeriod(tx, { storeId, plan, currentPeriodEnd }, { isRenewal = false, startsAt = new Date() } = {}) {
  const { code } = await getDefaultCurrency(tx)
  await tx.subscriptionPeriod.create({ data: { storeId, planId: plan.id, planName: plan.name, price: plan.price, currencyCode: code, isRenewal, startsAt, endsAt: currentPeriodEnd } })
}

export async function getSubscription(storeId, client = prisma) {
  const include = { plan: true, requestedPlan: true }
  return (
    (await client.subscription.findUnique({ where: { storeId }, include })) ||
    client.subscription.upsert({
      where: { storeId },
      create: { storeId, planId: STARTER_PLAN_ID },
      update: {},
      include,
    })
  )
}

export async function getEffectivePlan(storeId, client = prisma) {
  const subscription = await getSubscription(storeId, client)
  if (!isLapsed(subscription)) return subscription.plan
  return client.plan.findUniqueOrThrow({ where: { id: STARTER_PLAN_ID } })
}

// Serialises limit checks per store, so parallel requests cannot pass a cap together.
export function withStoreLock(storeId, fn) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Store" WHERE "id" = ${storeId} FOR UPDATE`
    return fn(tx)
  })
}

export function activeOfferWhere(storeId) {
  return { storeId, isActive: true, endsAt: { gt: new Date() } }
}

export async function getUsage(storeId, client = prisma) {
  const [products, activeOffers, staff, shareLinks] = await Promise.all([
    client.product.count({ where: { storeId } }),
    client.offer.count({ where: activeOfferWhere(storeId) }),
    client.staffMember.count({ where: { storeId } }),
    client.shareLink.count({ where: { storeId } }),
  ])
  return { products, activeOffers, staff, shareLinks }
}

export async function assertCanAddProduct(storeId, tx) {
  const plan = await getEffectivePlan(storeId, tx)
  if (plan.maxProducts == null) return
  const count = await tx.product.count({ where: { storeId } })
  if (count >= plan.maxProducts) {
    throw new AppError(
      403,
      `Your ${plan.name} plan allows ${plan.maxProducts} products. Upgrade your plan to add more.`,
    )
  }
}

export async function assertCanActivateOffer(storeId, tx, exceptOfferId) {
  const plan = await getEffectivePlan(storeId, tx)
  if (plan.maxActiveOffers == null) return
  const count = await tx.offer.count({
    where: {
      ...activeOfferWhere(storeId),
      ...(exceptOfferId ? { id: { not: exceptOfferId } } : {}),
    },
  })
  if (count >= plan.maxActiveOffers) {
    throw new AppError(
      403,
      `Your ${plan.name} plan allows ${plan.maxActiveOffers} active offer${plan.maxActiveOffers === 1 ? '' : 's'}. Pause one or upgrade your plan.`,
    )
  }
}

// Open invites count, so a store cannot invite more people than its plan allows.
export async function assertCanAddStaff(storeId, tx) {
  const plan = await getEffectivePlan(storeId, tx)
  const count = await tx.staffMember.count({ where: { storeId } })
  if (count >= plan.maxStaff) {
    throw new AppError(
      403,
      `Your ${plan.name} plan allows ${plan.maxStaff} staff member${plan.maxStaff === 1 ? '' : 's'}. Remove one or upgrade your plan.`,
    )
  }
}

// Paused links count too.
export async function assertCanAddShareLink(storeId, tx) {
  const plan = await getEffectivePlan(storeId, tx)
  if (plan.maxShareLinks == null) return
  const count = await tx.shareLink.count({ where: { storeId } })
  if (count >= plan.maxShareLinks) {
    throw new AppError(
      403,
      `Your ${plan.name} plan allows ${plan.maxShareLinks} tracked link${plan.maxShareLinks === 1 ? '' : 's'}. Delete one or upgrade your plan.`,
    )
  }
}

export async function assertFeature(storeId, feature, label) {
  const plan = await getEffectivePlan(storeId)
  if (!plan[feature]) {
    throw new AppError(403, `${label} are not included in your ${plan.name} plan`)
  }
  return plan
}
