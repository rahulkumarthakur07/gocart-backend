// Khalti ePayment (KPG-2): https://docs.khalti.com/khalti-epayment/ and https://docs.khalti.com/api/refund/
import { call, ProviderError, said } from './http.js'

const base = ({ sandbox }) => process.env.KHALTI_API_URL || (sandbox ? 'https://dev.khalti.com' : 'https://khalti.com')
const post = (config, path, body) => call('Khalti', `${base(config)}/api${path}`, { method: 'POST', headers: { Authorization: `Key ${config.secretKey}` }, body })
const refused = ({ status, data }) => new ProviderError(status === 401 ? 'Khalti does not know this secret key' : fieldError(data) || said(data) || 'Khalti refused the request', { status })
// { "amount": ["A valid integer is required."] }
const fieldError = (data) => Object.entries(data ?? {}).filter(([, value]) => Array.isArray(value)).map(([key, [first]]) => `${key}: ${first}`.slice(0, 150))[0]
const paisa = (amount) => Math.round(amount * 100)

export const khalti = {
  key: 'khalti',
  method: 'KHALTI',
  name: 'Khalti',
  category: 'payments',
  description: 'Shoppers pay with Khalti, or with the bank and card options that Khalti offers.',
  docs: 'https://docs.khalti.com/',
  onboarding: 'Sign up as a merchant at admin.khalti.com and copy the live secret key. For tests, sign up at develop-admin.khalti.com.',
  currency: 'NPR',
  // Khalti takes nothing under Rs. 10.
  min: 10,
  sandbox: true,
  can: { pay: true, refund: true },
  fields: [{ key: 'secretKey', label: 'Live secret key', secret: true, help: 'The dashboard for tests also calls its key live_secret_key.' }],

  async start({ config, payment, purchase, backUrl, siteUrl }) {
    const answer = await post(config, '/v2/epayment/initiate/', {
      return_url: backUrl,
      website_url: siteUrl,
      amount: paisa(payment.amount),
      purchase_order_id: payment.reference,
      purchase_order_name: `Order ${purchase.number}`,
      customer_info: { name: purchase.name, email: purchase.email, phone: purchase.phone.replace(/^\+977\s*/, '') },
    })
    const { pidx, payment_url: url } = answer.data ?? {}
    if (!answer.ok || !pidx || !/^https?:\/\//.test(url)) throw refused(answer)
    return { providerId: String(pidx), action: { type: 'redirect', url } }
  },

  isGenuine: ({ payment, query }) => !query.pidx || query.pidx === payment.providerId,

  async lookup({ config, payment }) {
    const answer = await post(config, '/v2/epayment/lookup/', { pidx: payment.providerId })
    const { status, total_amount: total, transaction_id: transactionId, pidx } = answer.data ?? {}
    // Expired and User canceled come with the HTTP status 400.
    if (!status) throw refused(answer)
    if (status === 'Completed' && (pidx !== payment.providerId || total !== paisa(payment.amount))) throw new ProviderError('Khalti answered for another payment')
    const state = { Completed: 'PAID', Expired: 'FAILED', 'User canceled': 'FAILED', Refunded: 'FAILED' }[status] ?? 'PENDING'
    return { state, status, transactionId: transactionId ?? null }
  },

  // All of a payment. For a part of one their documentation is not clear about the unit, so that
  // is left to the dashboard of Khalti.
  async refund({ config, payment }) {
    const answer = await post(config, `/merchant-transaction/${encodeURIComponent(payment.transactionId)}/refund/`, {})
    if (!answer.ok) throw refused(answer)
  },

  // Looks up a payment that does not exist: a wrong key gets another answer than a right one.
  async test(config) {
    const answer = await post(config, '/v2/epayment/lookup/', { pidx: 'connection-test' })
    if (answer.status === 401 || answer.status === 403) throw refused(answer)
    return 'Khalti accepts the secret key.'
  },
}
