// Nepal Can Move. Vendors find the API documentation in the NCM portal, under Resources. What is
// used here follows its edition of 27 May 2026, as github.com/Laravel-Nepal/nepal-can-move-php describes it.
import { call, ProviderError, said } from './http.js'

const base = ({ sandbox }) => process.env.NCM_API_URL || (sandbox ? 'https://demo.nepalcanmove.com' : 'https://portal.nepalcanmove.com')

async function ask(config, path, options) {
  const { ok, status, data } = await call('Nepal Can Move', `${base(config)}/api${path}`, { headers: { Authorization: `Token ${config.token}` }, ...options })
  if (ok && data) return data
  if (status === 401 || status === 403) throw new ProviderError('Nepal Can Move does not know this token', { status })
  // { "Error": { "phone": "is not valid" } }
  const fields = Object.entries(Object(data?.Error)).filter(([key]) => !/^\d+$/.test(key)).map(([key, value]) => `${key}: ${value}`).join(', ').slice(0, 200)
  throw new ProviderError(fields || said(data) || 'Nepal Can Move refused the request', { status })
}

const STATUSES = {
  'Pickup Complete': 'PICKED_UP', 'Drop off Order Collected': 'PICKED_UP',
  Dispatched: 'IN_TRANSIT', Arrived: 'IN_TRANSIT', 'Sent for Delivery': 'OUT_FOR_DELIVERY', 'Returned to Warehouse': 'IN_TRANSIT',
  Delivered: 'DELIVERED', 'Sent to Vendor': 'RETURNING', Cancelled: 'CANCELLED',
}
const TYPES = ['Door2Door', 'Branch2Door', 'Door2Branch', 'Branch2Branch']

export const ncm = {
  key: 'ncm',
  name: 'Nepal Can Move',
  category: 'shipping',
  description: 'Books the parcel, asks for the pickup and follows it until it is delivered.',
  docs: 'https://nepalcanmove.com/',
  onboarding: 'Register as a vendor at portal.nepalcanmove.com. Once they approve you, make a token under Resources, API Integration.',
  sandbox: true,
  // No call to cancel is documented, and labels are printed in their portal.
  can: { create: true, pickup: true, track: true, cancel: false, label: false },
  fields: [
    { key: 'token', label: 'API token', secret: true },
    { key: 'fromBranch', label: 'Your NCM branch', help: 'The branch that collects your parcels, such as TINKUNE' },
  ],
  types: TYPES,

  async places(config) {
    const rows = await ask(config, '/v2/branches')
    if (!Array.isArray(rows)) throw new ProviderError('Nepal Can Move sent no branches')
    return rows.map(({ name, district_name: district, areas_covered: areas }) => ({ name: String(name), district: String(district ?? ''), areas: String(areas ?? '') }))
  },

  async create({ config, parcel }) {
    const data = await ask(config, '/v1/order/create', {
      method: 'POST',
      body: {
        name: parcel.name, phone: parcel.phone, phone2: '', cod_charge: String(parcel.cod), address: parcel.address,
        fbranch: config.fromBranch, branch: parcel.branch, package: parcel.contents, vref_id: parcel.reference,
        instruction: parcel.note, delivery_type: TYPES.includes(parcel.type) ? parcel.type : TYPES[0], weight: String(parcel.weight),
      },
    })
    if (!data.orderid) throw new ProviderError('Nepal Can Move sent no order number. Look in their portal before you try again.')
    return { externalId: String(data.orderid), trackingNumber: String(data.orderid), charge: Number(data.delivery_charge) || null }
  },

  // [{ externalId, status, note }] of those it knows.
  async track(config, externalIds) {
    const { result = {} } = await ask(config, '/v1/orders/statuses', { method: 'POST', body: { orders: externalIds.map(Number) } })
    return Object.entries(result).map(([externalId, note]) => ({ externalId, note: String(note).slice(0, 100), status: STATUSES[note] ?? 'BOOKED' }))
  },

  async test(config) {
    await ask(config, '/v2/vendor/assigned-branches')
    return 'Nepal Can Move accepts the token.'
  },
}
