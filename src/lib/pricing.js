// The only place prices are calculated. The cart quote and checkout both use it,
// so a shopper is always charged what they were shown. All sums are in cents.
import { prisma } from './prisma.js'

export const toCents = (amount) => Math.round(Number(amount) * 100)
export const fromCents = (cents) => cents / 100

export function isOfferLive(offer, now = new Date()) {
  return (
    offer.isActive &&
    offer.startsAt <= now &&
    offer.endsAt > now &&
    (offer.maxUses == null || offer.usedCount < offer.maxUses)
  )
}

export function loadLiveOffers(storeIds, client = prisma) {
  const now = new Date()
  return client.offer
    .findMany({
      where: {
        storeId: { in: storeIds },
        isActive: true,
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
      orderBy: { createdAt: 'asc' },
    })
    .then((offers) => offers.filter((offer) => isOfferLive(offer, now)))
}

function discountCents(offer, baseCents) {
  return offer.type === 'PERCENT'
    ? Math.round((baseCents * offer.value) / 100)
    : toCents(offer.value)
}

// Offers never combine: each product gets the one that saves the shopper most.
// An offer that would make a product free (a fixed amount above its price) is skipped.
export function priceProduct(product, offers) {
  const baseCents = toCents(product.price)
  let best = null
  let bestDiscount = 0
  for (const offer of offers) {
    if (offer.storeId !== product.storeId) continue
    if (offer.productId && offer.productId !== product.id) continue
    if (!isOfferLive(offer)) continue
    const discount = discountCents(offer, baseCents)
    if (discount > bestDiscount && discount < baseCents) {
      best = offer
      bestDiscount = discount
    }
  }
  return { baseCents, saleCents: baseCents - bestDiscount, offer: best }
}

export function offerSnapshot(offer) {
  return offer
    ? { id: offer.id, name: offer.name, type: offer.type, value: offer.value }
    : null
}

// lines: [{ product, quantity }]. Returns one priced group per store.
export function priceLines(lines, offers, coupon) {
  const stores = new Map()
  for (const { product, quantity } of lines) {
    const priced = priceProduct(product, offers)
    const group = stores.get(product.storeId) || {
      storeId: product.storeId,
      items: [],
      subtotalCents: 0,
      offerDiscountCents: 0,
    }
    group.items.push({ product, quantity, ...priced })
    group.subtotalCents += priced.baseCents * quantity
    group.offerDiscountCents += (priced.baseCents - priced.saleCents) * quantity
    stores.set(product.storeId, group)
  }

  const groups = [...stores.values()].map((group) => {
    const afterOffers = group.subtotalCents - group.offerDiscountCents
    const couponDiscountCents = coupon
      ? Math.min(afterOffers, Math.max(0, Math.round((afterOffers * coupon.discount) / 100)))
      : 0
    return { ...group, couponDiscountCents, totalCents: afterOffers - couponDiscountCents }
  })

  const sum = (key) => groups.reduce((total, group) => total + group[key], 0)
  return {
    groups,
    subtotalCents: sum('subtotalCents'),
    offerDiscountCents: sum('offerDiscountCents'),
    couponDiscountCents: sum('couponDiscountCents'),
    totalCents: sum('totalCents'),
  }
}
