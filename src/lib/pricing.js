// The only place prices are calculated. The cart quote and checkout both use it,
// so a shopper is always charged what they were shown. All sums are in the smallest unit
// of the store's currency ("minor"), and different currencies are never added together.
import { toMinor } from './currency.js'
import { prisma } from './prisma.js'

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

function discountMinor(offer, baseMinor, places) {
  return offer.type === 'PERCENT'
    ? Math.round((baseMinor * offer.value) / 100)
    : toMinor(offer.value, places)
}

// Offers never combine: each product gets the one that saves the shopper most.
// An offer that would make a product free (a fixed amount above its price) is skipped.
export function priceProduct(product, offers) {
  const places = product.store.currency.decimalPlaces
  // 0.4 would round to 0 in a currency without decimals, and nothing is free by accident.
  const baseMinor = Math.max(1, toMinor(product.price, places))
  let best = null
  let bestDiscount = 0
  for (const offer of offers) {
    if (offer.storeId !== product.storeId) continue
    if (offer.productId && offer.productId !== product.id) continue
    if (!isOfferLive(offer)) continue
    const discount = discountMinor(offer, baseMinor, places)
    if (discount > bestDiscount && discount < baseMinor) {
      best = offer
      bestDiscount = discount
    }
  }
  return { baseMinor, saleMinor: baseMinor - bestDiscount, offer: best }
}

// What delivery costs for an order of this value, after its discounts.
function deliveryMinor({ deliveryFee, freeDeliveryFrom, currency: { decimalPlaces } }, valueMinor) {
  if (freeDeliveryFrom != null && valueMinor >= toMinor(freeDeliveryFrom, decimalPlaces)) return 0
  return toMinor(deliveryFee || 0, decimalPlaces)
}

export function offerSnapshot(offer) {
  return offer
    ? { id: offer.id, name: offer.name, type: offer.type, value: offer.value }
    : null
}

// lines: [{ product, quantity }]. Anything else on a line is passed on to the group's items.
// Returns one priced group per store.
export function priceLines(lines, offers, coupon) {
  const stores = new Map()
  for (const line of lines) {
    const { product, quantity } = line
    const priced = priceProduct(product, offers)
    const group = stores.get(product.storeId) || {
      storeId: product.storeId,
      store: product.store,
      currency: product.store.currency,
      items: [],
      subtotalMinor: 0,
      offerDiscountMinor: 0,
    }
    group.items.push({ ...line, ...priced })
    group.subtotalMinor += priced.baseMinor * quantity
    group.offerDiscountMinor += (priced.baseMinor - priced.saleMinor) * quantity
    stores.set(product.storeId, group)
  }

  const groups = [...stores.values()].map((group) => {
    const afterOffers = group.subtotalMinor - group.offerDiscountMinor
    const couponDiscountMinor = coupon
      ? Math.min(afterOffers, Math.max(0, Math.round((afterOffers * coupon.discount) / 100)))
      : 0
    const value = afterOffers - couponDiscountMinor
    const deliveryFeeMinor = deliveryMinor(group.store, value)
    return { ...group, couponDiscountMinor, deliveryFeeMinor, totalMinor: value + deliveryFeeMinor }
  })

  // With more than one currency there is no combined total: these are null.
  const mixed = new Set(groups.map((group) => group.currency.code)).size > 1
  const sum = (key) => (mixed ? null : groups.reduce((total, group) => total + group[key], 0))
  return {
    groups,
    mixed,
    subtotalMinor: sum('subtotalMinor'),
    offerDiscountMinor: sum('offerDiscountMinor'),
    couponDiscountMinor: sum('couponDiscountMinor'),
    deliveryFeeMinor: sum('deliveryFeeMinor'),
    totalMinor: sum('totalMinor'),
  }
}
