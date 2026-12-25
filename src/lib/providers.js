// The services a store or the platform connects with an account of its own: payments and couriers.
// To add one, write its file in src/providers and list it here. The apps that are not about an
// account with a provider are in lib/integrations.js.
import { esewa } from '../providers/esewa.js'
import { fonepay } from '../providers/fonepay.js'
import { khalti } from '../providers/khalti.js'
import { ncm } from '../providers/ncm.js'
import { AppError } from './http.js'

// These have an API, but give its documentation only to merchants they have a contract with. The
// store books the parcel there and types in the tracking number here.
const byHand = (key, name, docs, onboarding) => ({
  key, name, docs, onboarding, category: 'shipping', byHand: true, fields: [],
  description: 'Book the parcel with them, then enter the tracking number here.',
  can: { create: false, pickup: false, track: false, cancel: false, label: false },
})

export const PROVIDERS = [
  esewa, khalti, fonepay, ncm,
  byHand('pathao', 'Pathao', 'https://pathao.com/np/parcel/', 'Register as a merchant at parcel.pathao.com. Pathao has no public API documentation for Nepal, so parcels cannot be booked from here yet.'),
  byHand('upaya', 'Upaya', 'https://upaya.com.np/upaya-fulfillment/', 'Upaya offers a free API to registered vendors and sends the documentation on request. Until we have it, parcels cannot be booked from here.'),
]

export function getProvider(key, category) {
  const provider = PROVIDERS.find((item) => item.key === key && (!category || item.category === category))
  if (!provider) throw new AppError(404, 'Provider not found')
  return provider
}
export const byMethod = (method) => PROVIDERS.find((item) => item.method === method)
export const ONLINE_METHODS = PROVIDERS.filter((item) => item.method).map((item) => item.method)
