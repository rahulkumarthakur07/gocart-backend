// Fonepay dynamic QR, after their "Technical Specification Document, Merchant Integration through
// Device for Dynamic QR", version 1.1 of July 2024. Merchants get it from Fonepay or their bank; it
// is not on their website.
import { createHmac, randomUUID } from 'node:crypto'
import { call, ProviderError, said } from './http.js'

const base = ({ sandbox }) => process.env.FONEPAY_API_URL || (sandbox ? 'https://uat-new-merchant-api.fonepay.com' : 'https://merchantapi.fonepay.com')
const sign = ({ secretKey }, ...parts) => createHmac('sha512', secretKey).update(parts.join(',')).digest('hex')
const post = (config, name, body) => call('Fonepay', `${base(config)}/api/merchant/merchantDetailsForThirdParty/${name}`, {
  method: 'POST', body: { ...body, merchantCode: config.merchantCode, username: config.username, password: config.password },
})
const getStatus = (config, prn) => post(config, 'thirdPartyDynamicQrGetStatus', { prn, dataValidation: sign(config, prn, config.merchantCode) })

export const fonepay = {
  key: 'fonepay',
  method: 'FONEPAY',
  name: 'Fonepay QR',
  category: 'payments',
  description: 'Shoppers scan a QR code with their mobile banking app.',
  docs: 'https://fonepay.com/business',
  onboarding: 'Ask your bank or Fonepay for Dynamic QR with API access. They give you the merchant code, user name, password and secret key.',
  currency: 'NPR',
  sandbox: true,
  can: { pay: true, refund: false },
  fields: [
    { key: 'merchantCode', label: 'Merchant code' },
    { key: 'username', label: 'User name' },
    { key: 'password', label: 'Password', secret: true },
    { key: 'secretKey', label: 'Secret key', secret: true },
  ],

  async start({ config, payment, purchase }) {
    const { reference: prn, amount } = payment
    const [remarks1, remarks2] = [purchase.number, 'Yetiwize']
    const { ok, data } = await post(config, 'thirdPartyDynamicQrDownload', {
      amount: String(amount), prn, remarks1, remarks2, dataValidation: sign(config, amount, prn, config.merchantCode, remarks1, remarks2),
    })
    if (!ok || !data?.success || !data.qrMessage) throw new ProviderError(said(data) || 'Fonepay did not make a QR code')
    return { action: { type: 'qr', text: String(data.qrMessage) } }
  },

  isGenuine: () => true,

  // The answer has no amount in it. The amount was signed with this number when the QR was made.
  // Their document shows "failed" for a payment that nobody has made yet, so it is not the end.
  async lookup({ config, payment }) {
    const { ok, data } = await getStatus(config, payment.reference)
    if (!ok || !data?.paymentStatus) throw new ProviderError(said(data) || 'Fonepay refused the request')
    if (data.prn !== payment.reference || data.merchantCode !== config.merchantCode) throw new ProviderError('Fonepay answered for another payment')
    const paid = data.paymentStatus === 'success'
    return { state: paid ? 'PAID' : 'PENDING', status: String(data.paymentStatus).slice(0, 40), transactionId: paid ? String(data.fonepayTraceId) : null }
  },

  // Asks for a payment that does not exist.
  async test(config) {
    const { ok, data } = await getStatus(config, randomUUID().slice(0, 25))
    if (!ok && !data?.paymentStatus) throw new ProviderError(said(data) || 'Fonepay refused the request')
    return 'Fonepay accepts these details.'
  },
}
