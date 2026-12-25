import { prisma } from './prisma.js'
import { isInStock, isLiveStore, productInclude, serializeProduct } from './catalog.js'
import { resolveCoupon } from './coupons.js'
import { fromMinor } from './currency.js'
import { loadLiveOffers, priceLines } from './pricing.js'
import { parseCartKey, resolveOption } from './variants.js'

const MAX_LINES = 100
const MAX_QUANTITY = 999

// Carts are { [productId]: quantity }, or { 'productId:variantId': quantity } for a product
// with colors or sizes. Other keys, and anything that is not a positive whole number, are dropped.
export function asCart(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const cart = {}
  for (const [key, raw] of Object.entries(value).slice(0, MAX_LINES)) {
    const quantity = Math.min(Number(raw), MAX_QUANTITY)
    if (/^[^:]+(:[^:]+)?$/.test(key) && Number.isInteger(quantity) && quantity > 0) cart[key] = quantity
  }
  return cart
}

// Every product and option in the cart, with what is left of it. Products must be loaded with
// optionsInclude; keys of products that are not in the list are left out.
export function cartLines(cart, products) {
  const entries = Object.entries(cart).map(([key, quantity]) => ({ key, quantity, ...parseCartKey(key) }))
  return products.flatMap((product) =>
    entries
      .filter((entry) => entry.productId === product.id)
      .map(({ key, quantity, variantId }) => ({ key, product, quantity, ...resolveOption(product, variantId) })),
  )
}

export const cartProductIds = (cart) => [...new Set(Object.keys(cart).map((key) => parseCartKey(key).productId))]

function lineIssue({ product, quantity, available, problem }) {
  if (!product.published || !isLiveStore(product.store)) return 'unavailable'
  if (problem) return problem
  if (available <= 0) return 'out_of_stock'
  if (quantity > available) return 'insufficient_stock'
  return null
}

export async function quoteCart(rawCart, { user = null, couponCode } = {}) {
  const requested = asCart(rawCart)
  const products = await prisma.product.findMany({
    where: { id: { in: cartProductIds(requested) } },
    include: productInclude,
    orderBy: { createdAt: 'desc' },
  })
  // Deleted products are left out, so clients can replace their cart with this one.
  const lines = cartLines(requested, products)
  const cart = Object.fromEntries(lines.map((line) => [line.key, line.quantity]))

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
  const sellable = lines.filter(({ product, available }) => available > 0 && isInStock(product) && isLiveStore(product.store))
  const priced = priceLines(sellable, offers, coupon)

  const amounts = (sums, { decimalPlaces }) => ({
    subtotal: fromMinor(sums.subtotalMinor, decimalPlaces),
    offerDiscount: fromMinor(sums.offerDiscountMinor, decimalPlaces),
    couponDiscount: fromMinor(sums.couponDiscountMinor, decimalPlaces),
    deliveryFee: fromMinor(sums.deliveryFeeMinor, decimalPlaces),
    total: fromMinor(sums.totalMinor, decimalPlaces),
  })
  const stores = priced.groups.map((group) => {
    const { id, name, username, logo, currency, freeDeliveryFrom, deliveryEstimate } = group.store
    return { id, name, username, logo, currency, freeDeliveryFrom, deliveryEstimate, ...amounts(group, currency) }
  })
  // Null when the stores use different currencies: then only `stores` has totals.
  const currency = priced.mixed ? null : (stores[0] || products[0]?.store)?.currency ?? null

  // id is the product's; key is the line's, which differs once an option is chosen.
  const items = lines.map((line) => ({
    ...serializeProduct(line.product, offers),
    key: line.key,
    variant: line.variant,
    availableQuantity: line.available,
    quantity: line.quantity,
    issue: lineIssue(line),
  }))

  return {
    cart,
    items,
    stores,
    currency,
    ...(priced.mixed
      ? { subtotal: null, offerDiscount: null, couponDiscount: null, deliveryFee: null, total: null }
      : amounts(priced, currency || { decimalPlaces: 0 })),
    storeCount: stores.length,
    coupon: coupon
      ? { code: coupon.code, description: coupon.description, discount: coupon.discount }
      : null,
    couponError,
    canCheckout: items.length > 0 && items.every((item) => !item.issue),
  }
}
