import { prisma } from './prisma.js'
import { isInStock, isLiveStore, productInclude, serializeProduct } from './catalog.js'
import { resolveCoupon } from './coupons.js'
import { fromCents, loadLiveOffers, priceLines } from './pricing.js'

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

  const items = products.map((product) => ({
    ...serializeProduct(product, offers),
    availableQuantity: product.quantity,
    quantity: cart[product.id],
    issue: lineIssue(product, cart[product.id]),
  }))

  return {
    cart,
    items,
    subtotal: fromCents(priced.subtotalCents),
    offerDiscount: fromCents(priced.offerDiscountCents),
    couponDiscount: fromCents(priced.couponDiscountCents),
    total: fromCents(priced.totalCents),
    storeCount: priced.groups.length,
    coupon: coupon
      ? { code: coupon.code, description: coupon.description, discount: coupon.discount }
      : null,
    couponError,
    canCheckout: items.length > 0 && items.every((item) => !item.issue),
  }
}
