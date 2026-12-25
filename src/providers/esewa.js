// eSewa ePay v2: https://developer.esewa.com.np/pages/Epay
import { createHmac, timingSafeEqual } from 'node:crypto'
import { call, ProviderError, said } from './http.js'

const SIGNED = 'total_amount,transaction_uuid,product_code'
const host = ({ sandbox }) => ({
  form: process.env.ESEWA_FORM_URL || (sandbox ? 'https://rc-epay.esewa.com.np' : 'https://epay.esewa.com.np'),
  status: process.env.ESEWA_STATUS_URL || (sandbox ? 'https://rc.esewa.com.np' : 'https://esewa.com.np'),
})
const sign = (message, { secretKey }) => createHmac('sha256', secretKey).update(message).digest('base64')

async function status(config, { amount, reference }) {
  const query = new URLSearchParams({ product_code: config.productCode, total_amount: String(amount), transaction_uuid: reference })
  const { ok, data } = await call('eSewa', `${host(config).status}/api/epay/transaction/status/?${query}`)
  if (!ok || !data?.status) throw new ProviderError(said(data) || 'eSewa refused the request. Check the merchant code.')
  return data
}

export const esewa = {
  key: 'esewa',
  method: 'ESEWA',
  name: 'eSewa',
  category: 'payments',
  description: 'Shoppers pay from their eSewa wallet on the page of eSewa.',
  docs: 'https://developer.esewa.com.np/',
  onboarding: 'Apply for a merchant account at eSewa. They give you the merchant code and the secret key.',
  currency: 'NPR',
  sandbox: true,
  can: { pay: true, refund: false },
  fields: [
    { key: 'productCode', label: 'Merchant code', help: 'eSewa calls it product code. For tests: EPAYTEST' },
    { key: 'secretKey', label: 'Secret key', secret: true },
  ],

  // The browser sends this form to eSewa.
  async start({ config, payment, backUrl }) {
    const amount = String(payment.amount)
    const signed = `total_amount=${amount},transaction_uuid=${payment.reference},product_code=${config.productCode}`
    return {
      action: {
        type: 'form',
        url: `${host(config).form}/api/epay/main/v2/form`,
        fields: {
          amount, tax_amount: '0', product_service_charge: '0', product_delivery_charge: '0', total_amount: amount,
          transaction_uuid: payment.reference, product_code: config.productCode, success_url: backUrl, failure_url: backUrl,
          signed_field_names: SIGNED, signature: sign(signed, config),
        },
      },
    }
  },

  // What comes back with the browser after a payment: base64 of JSON, signed by eSewa. The
  // signature covers the values as eSewa wrote them, so 1000.0 must not become 1000.
  isGenuine({ config, payment, query }) {
    if (!query.data) return true
    try {
      const raw = Buffer.from(String(query.data), 'base64').toString('utf8')
      const data = JSON.parse(raw)
      const written = (name) => (typeof data[name] === 'number' ? raw.match(new RegExp(`"${name}"\\s*:\\s*([\\d.]+)`))[1] : String(data[name]))
      const names = String(data.signed_field_names).split(',')
      if (!SIGNED.split(',').every((name) => names.includes(name)) || !names.every((name) => /^\w+$/.test(name))) return false
      const [right, given] = [sign(names.map((name) => `${name}=${written(name)}`).join(','), config), String(data.signature)].map((value) => Buffer.from(value))
      return right.length === given.length && timingSafeEqual(right, given) && data.transaction_uuid === payment.reference && data.product_code === config.productCode
    } catch {
      return false
    }
  },

  async lookup({ config, payment }) {
    const data = await status(config, payment)
    // NOT_FOUND is also what eSewa says before the shopper has got there, so it is not the end.
    const isSame = data.transaction_uuid === payment.reference && data.product_code === config.productCode && Number(String(data.total_amount).replaceAll(',', '')) === payment.amount
    if (data.status === 'COMPLETE' && !isSame) throw new ProviderError('eSewa answered for another payment')
    const state = { COMPLETE: 'PAID', CANCELED: 'FAILED', FULL_REFUND: 'FAILED' }[data.status] ?? 'PENDING'
    return { state, status: data.status, transactionId: data.ref_id ?? null }
  },

  // Asks for a payment that does not exist. eSewa has no way to try the secret key alone.
  async test(config) {
    await status(config, { amount: 10, reference: `test-${Date.now()}` })
    return 'eSewa answers for this merchant code. The secret key is only tried by a real payment.'
  },
}
