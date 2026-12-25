import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { call, login, placeOrder, prisma, stop } from './setup.js'
import { startMailServer } from './mail-server.js'
import { startSmsServer } from './sms-server.js'
import { signToken } from '../src/lib/auth.js'

let phones, mail, admin, vendor, customer, storeId, other
const asAdmin = (method, path, body) => call(method, `/api/admin${path}`, { token: admin, body })
const asVendor = (method, path, body, token = vendor) => call(method, `/api/vendor${path}`, { token, body })
const SMS = { enabled: true, apiKey: 'eksms_test_key', templateId: '', senderId: '' }
const PERSON = { name: 'Sita Rai', password: 'Secret123!', phone: '9841222333', address: { street: 'Lakeside 6', city: 'Pokhara', state: 'Gandaki', country: 'Nepal' } }
const register = (more) => call('POST', '/api/account/register', { body: { ...PERSON, confirmPassword: PERSON.password, ...more } })
const verify = (registrationId, code) => call('POST', '/api/account/register/verify', { body: { registrationId, code } })

before(async () => {
  phones = await startSmsServer()
  delete process.env.EK_MESSAGE_API_KEY
  delete process.env.EK_MESSAGE_TEMPLATE_ID
  mail = await startMailServer()
  ;[admin, vendor, customer] = await Promise.all([login('admin@gocart.local', 'Admin123!'), login('happyshop@gocart.local', 'Vendor123!'), login('customer@gocart.local', 'Customer123!')])
  storeId = (await prisma.store.findFirst({ where: { user: { email: 'happyshop@gocart.local' } } })).id
  other = await login('techbazaar@gocart.local', 'Vendor123!')
})
beforeEach(() => prisma.rateLimit.deleteMany())
after(async () => {
  phones.close(); mail.close?.()
  await stop()
})

test('SMS for new customers can only be chosen once SMS works, and then it is what counts', async () => {
  assert.equal((await call('GET', '/api/account/registration')).data.method, 'EMAIL')
  assert.equal((await asAdmin('PUT', '/verification', { registrationMethod: 'SMS' })).status, 409)
  const saved = await asAdmin('PUT', '/sms', SMS)
  assert.deepEqual([saved.status, saved.data.ready, saved.data.hasApiKey], [200, true, true])
  assert.ok(!JSON.stringify(saved.data).includes(SMS.apiKey))
  assert.equal((await asAdmin('POST', '/sms/test', { phone: '9841000000' })).status, 200)
  phones.sms(1)
  assert.equal((await asAdmin('PUT', '/verification', { registrationMethod: 'SMS' })).data.registrationMethod, 'SMS')
  assert.equal((await asAdmin('PUT', '/sms', { ...SMS, enabled: false })).data.reason, 'sms_in_use')

  const { status, data } = await register({ email: 'sita@example.com' })
  assert.deepEqual([status, data.channel], [201, 'SMS'], JSON.stringify(data))
  const [{ to, code }] = phones.sms(1)
  assert.equal(to, '9841222333')
  assert.equal((await register({ email: 'sita@example.com' })).data.reason, 'wait')
  assert.equal(await prisma.user.count({ where: { email: 'sita@example.com' } }), 0)
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0')
  assert.equal((await verify(data.registrationId, wrong)).status, 400)
  const done = await verify(data.registrationId, code)
  assert.equal(done.status, 201, JSON.stringify(done.data))
  assert.equal((await verify(data.registrationId, code)).status, 400)
  const row = await prisma.user.findUnique({ where: { email: 'sita@example.com' } })
  assert.ok(row.phoneVerifiedAt)

  // The number is known, so ordering needs no SMS. With another number it does.
  const { token } = done.data
  const product = await prisma.product.findFirst({ where: { storeId, published: true, quantity: { gt: 5 }, variants: { none: {} } } })
  const start = (phone) => call('POST', '/api/checkout/phone', { token, body: { phone, email: 'sita@example.com', cart: { [product.id]: 1 }, address: { name: 'Sita Rai', ...PERSON.address } } })
  const known = await start('9841222333')
  assert.deepEqual([known.status, known.data.verified], [201, true], JSON.stringify(known.data))
  phones.sms(0)
  const order = await call('POST', '/api/orders', { token, body: { verificationId: known.data.verificationId, paymentMethod: 'COD', phone: '9841222333', email: 'sita@example.com', cart: { [product.id]: 1 }, address: { name: 'Sita Rai', ...PERSON.address } } })
  assert.equal(order.status, 201, JSON.stringify(order.data))
  const { data: profile } = await call('PATCH', '/api/account', { token, body: { phone: '+977 9841222444' } })
  assert.equal(profile.phoneVerified, false)
  assert.equal((await start('9841222444')).data.verified, undefined)
  const [{ code: second }] = phones.sms(1)
  assert.equal(second.length, 6)
})

test('an expired code and too many guesses open no account', async () => {
  const { data } = await register({ email: 'late@example.com', phone: '9841222555' })
  const [{ code }] = phones.sms(1)
  await prisma.pendingRegistration.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } })
  assert.equal((await verify(data.registrationId, code)).status, 400)
  await prisma.rateLimit.deleteMany()
  const again = await register({ email: 'late@example.com', phone: '9841222555' })
  const [{ code: next }] = phones.sms(1)
  const wrong = String((Number(next) + 1) % 1_000_000).padStart(6, '0')
  for (let n = 0; n < 5; n += 1) await verify(again.data.registrationId, wrong)
  assert.notEqual((await verify(again.data.registrationId, next)).status, 201)
  assert.equal(await prisma.user.count({ where: { email: 'late@example.com' } }), 0)
  assert.equal((await asAdmin('PUT', '/verification', { registrationMethod: 'EMAIL' })).status, 200)
})

test('the chat of the landing page is turned on and off by an admin', async () => {
  assert.equal((await call('GET', '/api/site-chat')).data.tawk, null)
  assert.equal((await asVendor('PUT', '/../admin/site-chat', {})).status, 403)
  const saved = await asAdmin('PUT', '/site-chat', { enabled: true, propertyId: '64f0a1b2c3d4e5f6a7b8c9d0', widgetId: '1h9abcdef' })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  assert.deepEqual((await call('GET', '/api/site-chat')).data.tawk, { propertyId: '64f0a1b2c3d4e5f6a7b8c9d0', widgetId: '1h9abcdef' })
  await asAdmin('PUT', '/site-chat', { enabled: false, propertyId: '64f0a1b2c3d4e5f6a7b8c9d0', widgetId: '1h9abcdef' })
  assert.equal((await call('GET', '/api/site-chat')).data.tawk, null)
})

test('an admin works in the store of a vendor, and nothing more', async () => {
  for (const token of [vendor, customer]) assert.equal((await call('POST', `/api/admin/stores/${storeId}/impersonate`, { token })).status, 403)
  const hash = (await prisma.user.findUnique({ where: { email: 'happyshop@gocart.local' } })).password
  const { status, data } = await asAdmin('POST', `/stores/${storeId}/impersonate`)
  assert.equal(status, 201, JSON.stringify(data))
  assert.ok(!JSON.stringify(data).includes(hash))
  const { token, impersonation } = data
  const me = await call('GET', '/api/auth/me', { token })
  assert.deepEqual([me.data.user.email, me.data.impersonation.id, me.data.impersonation.adminId], ['happyshop@gocart.local', impersonation.id, undefined])
  assert.equal((await asVendor('GET', '/orders?page=1', undefined, token)).status, 200)
  assert.equal((await asVendor('PATCH', '/store', { description: 'Changed for the owner' }, token)).status < 300, true)

  // Not the admin area, not the account, not the keys, and no session inside a session.
  for (const path of ['/users', '/dashboard', '/analytics', '/sms']) assert.equal((await call('GET', `/api/admin${path}`, { token })).status, 403)
  assert.equal((await call('POST', `/api/admin/stores/${storeId}/impersonate`, { token })).status, 403)
  for (const [method, path] of [['PATCH', '/api/account'], ['PUT', '/api/vendor/integrations/smtp'], ['PUT', '/api/vendor/providers/payments/khalti'], ['POST', '/api/vendor/support'], ['POST', '/api/vendor/staff']]) {
    assert.equal((await call(method, path, { token, body: {} })).status, 403, path)
  }
  const { data: list } = await asAdmin('GET', '/impersonations?page=1')
  assert.deepEqual([list.items[0].storeName, list.items[0].endedAt, list.items[0].changes > 0], [impersonation.storeName, null, true])

  assert.equal((await asAdmin('POST', `/impersonations/${impersonation.id}/end`)).status, 200)
  const over = await asVendor('GET', '/orders?page=1', undefined, token)
  assert.deepEqual([over.status, over.data.reason], [401, 'impersonation_over'])
  assert.equal((await asAdmin('GET', '/users?page=1')).status, 200)
  assert.equal((await asVendor('GET', '/orders?page=1')).status, 200)
  assert.equal((await prisma.user.findUnique({ where: { email: 'happyshop@gocart.local' } })).password, hash)
  assert.ok((await asAdmin('GET', '/impersonations?page=1')).data.items[0].endedAt)
  assert.equal(await prisma.adminEvent.count({ where: { action: 'vendor.impersonated' } }), 2)
})

test('a ticket: opened, answered, changed, and closed to every other store', async () => {
  assert.equal((await call('GET', '/api/vendor/support')).status, 401)
  assert.equal((await asVendor('POST', '/support', { subject: '', category: 'OTHER', message: 'x' })).status, 400)
  const { status, data: ticket } = await asVendor('POST', '/support', { subject: 'My payout', category: 'OTHER', message: 'Where is it?' })
  assert.equal(status, 201, JSON.stringify(ticket))
  assert.equal((await asAdmin('GET', '/support/unread')).data.unread, 1)
  const { data: list } = await asAdmin('GET', '/support?page=1&status=ACTIVE&q=payout')
  assert.deepEqual([list.items.length, list.items[0].store.id], [1, storeId])
  for (const [method, path, body] of [['GET', ''], ['POST', '/messages', { message: 'Hi' }]]) assert.equal((await asVendor(method, `/support/${ticket.id}${path}`, body, other)).status, 404)
  assert.equal((await call('GET', '/api/admin/support', { token: vendor })).status, 403)

  await asAdmin('GET', `/support/${ticket.id}`)
  assert.equal((await asAdmin('GET', '/support/unread')).data.unread, 0)
  const replied = await asAdmin('POST', `/support/${ticket.id}/messages`, { message: 'It is on its way', status: 'WAITING_FOR_VENDOR' })
  assert.equal(replied.status, 201, JSON.stringify(replied.data))
  assert.equal((await asVendor('GET', '/support/unread')).data.unread, 1)
  const { data: seen } = await asVendor('GET', `/support/${ticket.id}`)
  assert.deepEqual([seen.status, seen.messages.filter(({ body }) => body).map(({ fromSupport }) => fromSupport)], ['WAITING_FOR_VENDOR', [false, true]])
  assert.equal((await asVendor('GET', '/support/unread')).data.unread, 0)
  assert.equal((await asVendor('POST', `/support/${ticket.id}/messages`, { message: 'Thanks' })).data.status, 'OPEN')
  const me = (await prisma.user.findUnique({ where: { email: 'admin@gocart.local' } })).id
  const changed = await asAdmin('PATCH', `/support/${ticket.id}`, { status: 'RESOLVED', assignedToId: me })
  assert.deepEqual([changed.data.status, changed.data.assignedTo.id], ['RESOLVED', me])
  assert.equal((await asAdmin('GET', '/support?page=1&assigned=me')).data.items.length, 1)
  assert.equal((await asAdmin('GET', '/support?page=1&assigned=nobody')).data.items.length, 0)
  assert.equal((await asAdmin('PATCH', `/support/${ticket.id}`, { assignedToId: (await prisma.user.findUnique({ where: { email: 'customer@gocart.local' } })).id })).status, 400)
})

test('the figures of the dashboard are those of the database, in days of Nepal', async () => {
  await prisma.order.deleteMany()
  await prisma.subscriptionPeriod.deleteMany()
  const currency = await prisma.currency.findFirst({ where: { isDefault: true } })
  const user = await prisma.user.findUnique({ where: { email: 'customer@gocart.local' } })
  const address = await prisma.address.findFirst({ where: { userId: user.id } })
  const make = (total, createdAt, more) => prisma.order.create({ data: { total, storeId, userId: user.id, addressId: address.id, paymentMethod: 'COD', currencyCode: currency.code, currencySymbol: currency.symbol, currencyDecimalPlaces: currency.decimalPlaces, currencyLocale: currency.locale, createdAt, ...more } })
  await Promise.all([
    make(100, new Date('2026-03-09T18:20:00Z')), // the 10th in Nepal, 00:05
    make(50, new Date('2026-03-09T18:10:00Z')), // still the 9th
    make(70, new Date('2026-03-10T10:00:00Z'), { status: 'CANCELLED' }),
    make(80, new Date('2026-03-10T10:00:00Z'), { status: 'AWAITING_PAYMENT' }),
    make(200, new Date('2026-03-10T12:00:00Z'), { status: 'DELIVERED', refunded: 30 }),
    make(40, new Date()),
  ])
  const { status, data } = await asAdmin('GET', '/analytics?from=2026-03-09&to=2026-03-10')
  assert.equal(status, 200, JSON.stringify(data))
  assert.deepEqual(data.period.series, [{ date: '2026-03-09', orders: 1, sales: 50 }, { date: '2026-03-10', orders: 2, sales: 270 }])
  assert.deepEqual([data.period.gross, data.period.refunded, data.period.net, data.period.orders], [350, 30, 320, 3])
  assert.deepEqual([data.overview.orders, data.overview.completedOrders, data.overview.cancelledOrders], [6, 1, 1])
  assert.deepEqual([data.sales.today.net, data.sales.last30.net, data.sales.all.net], [40, 40, 360])
  assert.deepEqual([data.period.topVendors[0].id, data.period.topVendors[0].sales], [storeId, 320])
  assert.equal(data.overview.vendors, await prisma.store.count())

  // Paid plans count while their time runs.
  const growth = await prisma.plan.findFirst({ where: { price: { gt: 0 } }, orderBy: { sortOrder: 'asc' } })
  const plan = async () => (await asAdmin('GET', '/analytics')).data.subscriptions
  await prisma.subscription.updateMany({ data: { currentPeriodEnd: new Date(Date.now() - 1000), planId: growth.id, status: 'active' } })
  const lapsed = await plan()
  assert.deepEqual([lapsed.mrr, lapsed.active, lapsed.expired === lapsed.total], [0, 0, true])
  const changed = await asAdmin('PATCH', `/subscriptions/${storeId}`, { action: 'renew' })
  assert.equal(changed.status, 200, JSON.stringify(changed.data))
  const renewed = await plan()
  assert.deepEqual([renewed.mrr, renewed.revenue, renewed.paid, renewed.active], [growth.price, growth.price, 1, 1])
  assert.equal((await call('GET', '/api/admin/analytics', { token: vendor })).status, 403)
})
