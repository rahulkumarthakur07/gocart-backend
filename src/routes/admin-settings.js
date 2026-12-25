import { logAdmin } from '../lib/admin-log.js'
import { asyncHandler } from '../lib/http.js'
import { countTry } from '../lib/limits.js'
import { sendList } from '../lib/lists.js'
import { requireNepaliMobile } from '../lib/phone.js'
import { paymentList, recheckPayment, refundPayment, settleShare } from '../lib/payments.js'
import { platformAccounts, savePlatformAccount, testPlatformAccount } from '../lib/provider-accounts.js'
import { getSiteChat, saveSiteChat } from '../lib/site-chat.js'
import { NEWS } from '../lib/sms-news.js'
import { publicSmsSettings, saveSmsSettings, sendTestSms } from '../lib/sms.js'
import { registrationMethod, saveVerification, verificationSettings } from '../lib/verification.js'

const withNews = (settings) => ({ ...settings, newsOptions: Object.entries(NEWS).map(([key, { label, group }]) => ({ key, label, group })) })

// Providers of payments and couriers, SMS, how new customers are verified, and the chat of the landing page. Added to the router of
// admin.js, which checks the admin role. Keys go in and never come out.
export function addSettingsRoutes(router) {
  router.get('/providers', asyncHandler(async (_req, res) => res.json({ providers: await platformAccounts() })))
  // See savePlatformAccount() for the body. Only the names of what changed are written down.
  router.put('/providers/:key', asyncHandler(async (req, res) => {
    const saved = await savePlatformAccount(req.params.key, req.body)
    const keys = saved.fields.filter(({ key, secret }) => secret && req.body[key]).map(({ label }) => label.toLowerCase())
    await logAdmin(req, 'settings.changed', saved.name, [saved.enabled ? 'On' : 'Off', saved.sandbox && 'test mode', `stores: ${saved.vendorAccess.toLowerCase()}`, keys.length && `new ${keys.join(', ')}`].filter(Boolean).join(', '))
    res.json(saved)
  }))
  router.post('/providers/:key/test', asyncHandler(async (req, res) => {
    await countTry(['provider-test', req.user.id], 60, 60)
    res.json(await testPlatformAccount(req.params.key))
  }))

  router.get('/payments', asyncHandler((req, res) => sendList(req, res, paymentList())))
  router.post('/payments/:id/check', asyncHandler(async (req, res) => res.json(await recheckPayment({ id: req.params.id }))))
  // { byApi: true } or { note }. A payment to a store's own account is up to that store.
  router.post('/payments/:id/refund', asyncHandler(async (req, res) => {
    const payment = await refundPayment({ id: req.params.id, storeId: null }, req.body, req.user.name)
    await logAdmin(req, 'payment.refunded', payment.purchase.number, `${payment.methodName}, ${payment.currencyCode} ${payment.refunds.at(-1).amount}`)
    res.json(payment)
  }))
  // { note }: how the store got its part. Empty to undo it.
  router.patch('/payment-shares/:id', asyncHandler(async (req, res) => {
    const payment = await settleShare(req.params.id, req.body)
    const share = payment.shares.find(({ id }) => id === req.params.id)
    await logAdmin(req, 'payment.settled', share.store.name, `${share.order.number}: ${share.settledAt ? share.settledNote : 'undone'}`)
    res.json(payment)
  }))

  router.get('/sms', asyncHandler(async (_req, res) => res.json(withNews(await publicSmsSettings()))))
  // { enabled, apiKey?, templateId, senderId }. Without an apiKey the saved one stays.
  router.put('/sms', asyncHandler(async (req, res) => {
    const saved = await saveSmsSettings(req.body, async () => (await registrationMethod()) === 'SMS')
    await logAdmin(req, 'settings.changed', 'SMS', `${saved.enabled ? 'On' : 'Off'}${req.body.apiKey ? ', new API key' : ''}`)
    res.json(withNews(saved))
  }))
  // { phone }
  router.post('/sms/test', asyncHandler(async (req, res) => {
    const phone = requireNepaliMobile(req.body.phone)
    await countTry(['sms-test', req.user.id], 20, 60)
    await sendTestSms(phone)
    res.json({ ok: true, phone })
  }))

  router.get('/verification', asyncHandler(async (_req, res) => res.json(await verificationSettings())))
  // { registrationMethod: 'EMAIL' | 'SMS' }
  router.put('/verification', asyncHandler(async (req, res) => {
    const saved = await saveVerification(req.body)
    await logAdmin(req, 'settings.changed', 'Verification of new customers', saved.registrationMethod === 'SMS' ? 'SMS' : 'Email')
    res.json(saved)
  }))

  router.get('/site-chat', asyncHandler(async (_req, res) => res.json(await getSiteChat())))
  // { enabled, propertyId, widgetId }
  router.put('/site-chat', asyncHandler(async (req, res) => {
    const saved = await saveSiteChat(req.body)
    await logAdmin(req, 'settings.changed', 'Chat on the landing page', saved.enabled ? 'On' : 'Off')
    res.json(saved)
  }))
}
