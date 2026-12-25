import { currencySelect, fromMinor } from './currency.js'
import { offerSnapshot, priceProduct } from './pricing.js'
import { optionsInclude } from './variants.js'

// A new store is open this long before an admin has to approve it.
const TRIAL_DAYS = 3
export const trialEnd = () => new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000)

// Open to shoppers and to the people who run it: approved and not disabled, or still on
// trial. Nothing has to run when a trial ends, so ask again on every request.
export const liveStoreWhere = () => ({
  OR: [
    { status: 'approved', isActive: true },
    { status: 'pending', trialEndsAt: { gt: new Date() } },
  ],
})

const noTrial = () => ({ OR: [{ trialEndsAt: null }, { trialEndsAt: { lte: new Date() } }] })
export const trialWhere = (running) => (running ? { trialEndsAt: { gt: new Date() } } : noTrial())

// The rest. Not simply NOT: that would skip stores without a trialEndsAt.
export const closedStoreWhere = () => ({
  OR: [{ status: 'approved', isActive: false }, { status: 'pending', ...noTrial() }, { status: { notIn: ['approved', 'pending'] } }],
})

export function isLiveStore(store) {
  if (!store) return false
  return store.status === 'approved' ? store.isActive : store.status === 'pending' && store.trialEndsAt > new Date()
}

// Why the people who run a store cannot use it, or null.
export function closedReason(store) {
  if (isLiveStore(store)) return null
  return store.status === 'pending' && store.trialEndsAt
    ? 'The trial has ended. The store opens again once an admin approves it.'
    : 'Store is not approved or is inactive'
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
  trialEndsAt: true,
  createdAt: true,
  deliveryFee: true,
  freeDeliveryFrom: true,
  deliveryEstimate: true,
  returnDays: true,
  currency: { select: currencySelect },
}

export const productInclude = {
  ...optionsInclude,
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

// Where the owner put the store on the map: { lat, lng }, or null.
export const locationOf = ({ latitude, longitude }) => (latitude == null || longitude == null ? null : { lat: latitude, lng: longitude })

export function serializeStore(store) {
  const { status, isActive, trialEndsAt, ...rest } = store
  return { ...rest, slug: store.username }
}

// `price` is what the shopper pays now; `basePrice` is the price without the offer.
export function serializeProduct(product, offers) {
  const { baseMinor, saleMinor, offer } = priceProduct(product, offers)
  const { currency } = product.store
  const { sku, lowStockThreshold, published, ...rest } = product
  return {
    ...rest,
    price: fromMinor(saleMinor, currency.decimalPlaces),
    basePrice: fromMinor(baseMinor, currency.decimalPlaces),
    offer: offer ? { ...offerSnapshot(offer), endsAt: offer.endsAt } : null,
    inStock: isInStock(product),
    currency,
    store: serializeStore(product.store),
  }
}

export function serializeVendorProduct(product, { code, symbol, decimalPlaces, locale }) {
  return {
    ...product,
    currency: { code, symbol, decimalPlaces, locale },
    inStock: isInStock(product),
    lowStock: product.quantity <= product.lowStockThreshold,
  }
}
