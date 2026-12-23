import { prisma } from './prisma.js'
import { isInStock, isLiveStore, productInclude, serializeProduct } from './catalog.js'
import { resolveCoupon } from './coupons.js'
import { fromMinor } from './currency.js'
import { loadLiveOffers, priceLines } from './pricing.js'

const MAX_LINES = 100
const MAX_QUANTITY = 999

// Carts are { [productId]: quantity }. Anything that is not a positive whole number is dropped.
export function asCart(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const cart = {}
  for (const [productId, raw] of Object.entries(value).slice(0, MAX_LINES)) {
    const quantity = Math.min(Number(raw), MAX_QUANTITY)
    if (Number.isInteger(quantity) && quantity > 0) cart[productId] = quantity
  }
  return cart
}

function lineIssue(product, quantity) {
  if (!product.published || !isLiveStore(product.store)) return 'unavailable'
  if (product.quantity <= 0) return 'out_of_stock'
  if (quantity > product.quantity) return 'insufficient_stock'
  return null
}

export async function quoteCart(rawCart, { user = null, couponCode } = {}) {
  const requested = asCart(rawCart)
  const products = await prisma.product.findMany({
    where: { id: { in: Object.keys(requested) } },
    include: productInclude,
    orderBy: { createdAt: 'desc' },
  })
  // Deleted products are left out, so clients can replace their cart with this one.
  const cart = Object.fromEntries(products.map((p) => [p.id, requested[p.id]]))

  let coupon = null
  let couponError = null
  if (couponCode) {
    try {
      coupon = await resolveCoupon(couponCode, user)
    } catch (error) {
      if (!error.status) throw error
      couponError = error.message
    }
  }

  const offers = await loadLiveOffers([...new Set(products.map((p) => p.storeId))])
  const sellable = products.filter((p) => isInStock(p) && isLiveStore(p.store))
  const priced = priceLines(
    sellable.map((product) => ({ product, quantity: cart[product.id] })),
    offers,
    coupon,
  )

  const amounts = (sums, { decimalPlaces }) => ({
    subtotal: fromMinor(sums.subtotalMinor, decimalPlaces),
    offerDiscount: fromMinor(sums.offerDiscountMinor, decimalPlaces),
    couponDiscount: fromMinor(sums.couponDiscountMinor, decimalPlaces),
    total: fromMinor(sums.totalMinor, decimalPlaces),
  })
  const stores = priced.groups.map((group) => {
    const { id, name, username, currency } = group.items[0].product.store
    return { id, name, username, currency, ...amounts(group, currency) }
  })
  // Null when the stores use different currencies: then only `stores` has totals.
  const currency = priced.mixed ? null : (stores[0] || products[0]?.store)?.currency ?? null

  const items = products.map((product) => ({
    ...serializeProduct(product, offers),
    availableQuantity: product.quantity,
    quantity: cart[product.id],
    issue: lineIssue(product, cart[product.id]),
  }))

  return {
    cart,
    items,
    stores,
    currency,
    ...(priced.mixed
      ? { subtotal: null, offerDiscount: null, couponDiscount: null, total: null }
      : amounts(priced, currency || { decimalPlaces: 0 })),
    storeCount: stores.length,
    coupon: coupon
      ? { code: coupon.code, description: coupon.description, discount: coupon.discount }
      : null,
    couponError,
    canCheckout: items.length > 0 && items.every((item) => !item.issue),
  }
}
