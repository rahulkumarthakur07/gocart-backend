import { fromCents, offerSnapshot, priceProduct } from './pricing.js'

export const liveStoreWhere = {
  status: 'approved',
  isActive: true,
}

export function isLiveStore(store) {
  return store?.status === 'approved' && store?.isActive
}

export function isInStock(product) {
  return product.published && product.quantity > 0
}

// Public data only: no login emails of store owners or reviewers.
export const publicStoreSelect = {
  id: true,
  name: true,
  username: true,
  description: true,
  address: true,
  logo: true,
  email: true,
  contact: true,
  status: true,
  isActive: true,
  createdAt: true,
}

export const productInclude = {
  store: { select: publicStoreSelect },
  rating: {
    select: {
      id: true,
      rating: true,
      review: true,
      createdAt: true,
      reply: true,
      repliedAt: true,
      user: { select: { name: true, image: true } },
    },
    orderBy: { createdAt: 'desc' },
  },
}

export function serializeStore(store) {
  const { status, isActive, ...rest } = store
  return { ...rest, slug: store.username }
}

// `price` is what the shopper pays now; `basePrice` is the price without the offer.
export function serializeProduct(product, offers) {
  const { baseCents, saleCents, offer } = priceProduct(product, offers)
  const { sku, lowStockThreshold, published, ...rest } = product
  return {
    ...rest,
    price: fromCents(saleCents),
    basePrice: fromCents(baseCents),
    offer: offer ? { ...offerSnapshot(offer), endsAt: offer.endsAt } : null,
    inStock: isInStock(product),
    ...(product.store ? { store: serializeStore(product.store) } : {}),
  }
}

export function serializeVendorProduct(product) {
  return {
    ...product,
    inStock: isInStock(product),
    lowStock: product.quantity <= product.lowStockThreshold,
  }
}
