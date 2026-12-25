import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { call, login, placeOrder, prisma, stop, base } from './setup.js'
import { startMailServer } from './mail-server.js'
import { startSmsServer } from './sms-server.js'
import { esewaAnswer, KEYS, startProviderServer } from './provider-server.js'
import { settlePayment, sweepPayments } from '../src/lib/payments.js'
import { sweepShipments } from '../src/lib/shipments.js'

let provider, phones, mail, admin, vendor, customer, addressId, mine, theirs, storeId
const ESEWA = { enabled: true, sandbox: true, productCode: 'EPAYTEST', secretKey: KEYS.esewa }
const KHALTI = { enabled: true, sandbox: true, secretKey: KEYS.khalti }
const FONEPAY = { enabled: true, sandbox: true, merchantCode: 'SHOP1', username: 'shop', password: 'fonepay-password', secretKey: KEYS.fonepay }
const setUp = (key, body) => call('PUT', `/api/admin/providers/${key}`, { token: admin, body })
const own = (method, path, body, token = vendor) => call(method, `/api/vendor${path}`, { token, body })

const order = (paymentMethod, cart = { [mine.id]: 1 }) => placeOrder(customer, { paymentMethod, cart, addressId, email: 'customer@gocart.local' })
const track = (method, { number, key }, path = '', body) => fetch(`${base}/api/track/${number}${path}`, { method, headers: { 'Content-Type': 'application/json', 'x-order-key': key }, body: body && JSON.stringify(body) }).then(async (res) => ({ status: res.status, data: await res.json() }))
const paymentOf = ({ number }) => prisma.payment.findFirst({ where: { purchase: { number } }, orderBy: { createdAt: 'desc' } })
const comeBack = ({ token }, query = '') => fetch(`${base}/api/payments/return/${token}${query}`, { redirect: 'manual' })
const stock = async () => (await prisma.product.findUnique({ where: { id: mine.id } })).quantity
const until = async (check) => { for (let n = 0; n < 60; n += 1) { if (await check()) return; await new Promise((r) => setTimeout(r, 25)) } assert.fail('It never happened') }

before(async () => {
  provider = await startProviderServer()
  phones = await startSmsServer()
  mail = await startMailServer()
  ;[admin, vendor, customer] = await Promise.all([login('admin@gocart.local', 'Admin123!'), login('happyshop@gocart.local', 'Vendor123!'), login('customer@gocart.local', 'Customer123!')])
  storeId = (await prisma.store.findFirst({ where: { user: { email: 'happyshop@gocart.local' } } })).id
  await prisma.order.deleteMany()
  const nepali = await prisma.currency.findUnique({ where: { code: 'NPR' } }) ?? await prisma.currency.create({ data: { code: 'NPR', name: 'Nepalese rupee', symbol: 'Rs.', decimalPlaces: 2, locale: 'en-NP' } })
  await prisma.store.updateMany({ data: { currencyId: nepali.id, deliveryFee: 0 } })
  await prisma.offer.deleteMany()
  mine = await prisma.product.findFirst({ where: { storeId, published: true, variants: { none: {} } } })
  theirs = await prisma.product.findFirst({ where: { storeId: { not: storeId }, published: true, variants: { none: {} }, store: { status: 'approved', isActive: true } } })
  await prisma.product.updateMany({ data: { price: 500, quantity: 1000, published: true } })
  addressId = (await prisma.address.findFirst({ where: { user: { email: 'customer@gocart.local' } } })).id
})
beforeEach(() => prisma.rateLimit.deleteMany())
after(async () => {
  provider.close(); phones.close(); mail.close?.()
  await stop()
})

test('an admin connects providers, and no key ever comes back', async () => {
  const wrong = await setUp('khalti', { ...KHALTI, secretKey: 'not-the-key' })
  assert.deepEqual([wrong.data.status, wrong.data.lastError], ['CONNECTION_FAILED', 'Khalti does not know this secret key'])
  const [esewa, khalti, fonepay] = (await Promise.all([setUp('esewa', ESEWA), setUp('khalti', KHALTI), setUp('fonepay', FONEPAY)])).map(({ data }) => data)
  assert.deepEqual([esewa.status, khalti.status, fonepay.status], ['CONNECTED', 'CONNECTED', 'CONNECTED'])
  assert.ok(khalti.lastOkAt)
  // An empty key keeps the saved one.
  assert.equal((await setUp('khalti', { secretKey: '', enabled: true })).data.status, 'CONNECTED')
  const seen = JSON.stringify((await call('GET', '/api/admin/providers', { token: admin })).data)
  for (const secret of [...Object.values(KEYS), 'fonepay-password']) assert.ok(!seen.includes(secret))
  const saved = JSON.stringify(await prisma.platformIntegration.findMany()) + JSON.stringify(await prisma.adminEvent.findMany({ where: { action: 'settings.changed' } }))
  for (const secret of [...Object.values(KEYS), 'fonepay-password']) assert.ok(!saved.includes(secret))
  for (const token of [vendor, customer]) assert.equal((await call('GET', '/api/admin/providers', { token })).status, 403)
  assert.equal((await call('GET', '/api/admin/providers')).status, 401)
  const { data } = await call('GET', `/api/payments/methods?stores=${storeId}`)
  assert.deepEqual(data.methods.map(({ method }) => method), ['COD', 'ESEWA', 'KHALTI', 'FONEPAY'])
})

test('eSewa: the order waits, and is paid once eSewa says so', async () => {
  const left = await stock()
  const placed = await order('ESEWA')
  assert.equal(placed.status, 201, JSON.stringify(placed.data))
  const { action } = placed.data.pay
  assert.deepEqual([action.type, action.fields.total_amount, action.fields.product_code], ['form', '500', 'EPAYTEST'])
  assert.deepEqual([placed.data.orders[0].status, placed.data.payment.due, await stock()], ['AWAITING_PAYMENT', true, left - 1])
  // The store does not see it, and it is no sale.
  assert.equal((await own('GET', '/orders?page=1')).data.total, 0)
  assert.equal((await own('GET', `/orders/${placed.data.orders[0].id}`)).status, 404)

  const payment = await paymentOf(placed.data)
  const data = esewaAnswer({ reference: payment.reference, amount: 500 })
  // The browser says it is paid. eSewa does not.
  const early = await comeBack(payment, `?data=${encodeURIComponent(data)}`)
  assert.equal(early.status, 303)
  assert.match(early.headers.get('location'), new RegExp(`/orders/${placed.data.number}#`))
  assert.equal((await paymentOf(placed.data)).status, 'PENDING')

  provider.state.esewa[payment.reference] = { status: 'COMPLETE', ref: '000AWEO', amount: 500 }
  await comeBack(payment, `?data=${encodeURIComponent(data)}`)
  const { data: now } = await track('GET', placed.data)
  assert.deepEqual([now.orders[0].status, now.orders[0].isPaid, now.payment.due, now.payment.status], ['ORDER_PLACED', true, false, 'PAID'])
  assert.equal((await own('GET', '/orders?page=1')).data.total, 1)

  // The same answer again, and ten at once, change nothing.
  await Promise.all(Array.from({ length: 10 }, () => comeBack(payment, `?data=${encodeURIComponent(data)}`)))
  assert.equal(await prisma.orderEvent.count({ where: { orderId: placed.data.orders[0].id, status: 'ORDER_PLACED' } }), 1)
  assert.equal(await stock(), left - 1)
})

test('eSewa: a forged answer or another amount is not a payment', async () => {
  const { data } = await order('ESEWA')
  const payment = await paymentOf(data)
  const asked = provider.requests.length
  await comeBack(payment, `?data=${encodeURIComponent(esewaAnswer({ reference: payment.reference, amount: 500, key: 'guessed' }))}`)
  assert.equal(provider.requests.length, asked)
  provider.state.esewa[payment.reference] = { status: 'COMPLETE', ref: 'CHEAP', amount: 5 }
  await comeBack(payment)
  assert.equal((await paymentOf(data)).status, 'PENDING')
  assert.equal((await comeBack({ token: 'nobody' })).status, 404)
})

test('Khalti: paid, cancelled and tried again', async () => {
  const { data } = await order('KHALTI')
  assert.match(data.pay.action.url, /^https:\/\/test-pay\.khalti\.com/)
  const first = await paymentOf(data)
  const sent = provider.requests.findLast(({ path }) => path.endsWith('/initiate/'))
  assert.deepEqual([sent.body.amount, sent.body.purchase_order_id, sent.auth], [50000, first.reference, `Key ${KEYS.khalti}`])

  provider.state.khalti[first.providerId].status = 'User canceled'
  // What the address says does not count.
  await comeBack(first, `?pidx=${first.providerId}&status=Completed`)
  assert.equal((await paymentOf(data)).status, 'FAILED')
  assert.equal((await track('GET', data)).data.payment.due, true)

  const again = await track('POST', data, '/pay', { method: 'KHALTI' })
  assert.equal(again.status, 201)
  const second = await paymentOf(data)
  Object.assign(provider.state.khalti[second.providerId], { status: 'Completed', transaction_id: 'KH1' })
  await comeBack(second, `?pidx=${second.providerId}`)
  assert.deepEqual([(await track('GET', data)).data.orders[0].isPaid, (await paymentOf(data)).transactionId], [true, 'KH1'])
  assert.equal((await track('POST', data, '/pay', { method: 'KHALTI' })).status, 409)

  // The same transaction cannot pay for another order.
  const { data: other } = await order('KHALTI')
  const third = await paymentOf(other)
  Object.assign(provider.state.khalti[third.providerId], { status: 'Completed', transaction_id: 'KH1' })
  await comeBack(third)
  assert.equal((await track('GET', other)).data.payment.due, true)
})

test('Fonepay: the page of the order asks until the QR code is paid', async () => {
  const { data } = await order('FONEPAY')
  const payment = await paymentOf(data)
  assert.deepEqual(data.pay.action, { type: 'qr', text: `QR ${payment.reference} 500` })
  assert.ok(payment.reference.length <= 25)
  assert.equal((await track('POST', data, '/payment')).data.payment.due, true)
  provider.state.fonepay[payment.reference] = 'success'
  await prisma.payment.update({ where: { id: payment.id }, data: { checkedAt: null } })
  assert.equal((await track('POST', data, '/payment')).data.orders[0].isPaid, true)
  assert.equal((await track('GET', { ...data, key: 'wrong' })).status, 404)
})

test('nobody pays: the stock comes back. Money that comes later has to be refunded', async () => {
  const left = await stock()
  const { data } = await order('KHALTI')
  await prisma.purchase.update({ where: { number: data.number }, data: { payBy: new Date(Date.now() - 1000) } })
  // While Khalti cannot be asked the order is held.
  provider.state.down = true
  await sweepPayments()
  assert.equal(await stock(), left - 1)
  provider.state.down = false
  await sweepPayments()
  assert.equal(await stock(), left)
  assert.equal((await track('GET', data)).data.orders[0].status, 'CANCELLED')
  assert.equal((await track('POST', data, '/pay', { method: 'KHALTI' })).status, 409)

  const payment = await paymentOf(data)
  Object.assign(provider.state.khalti[payment.providerId], { status: 'Completed', transaction_id: 'KH-LATE' })
  assert.equal(await settlePayment(payment.id), 'PAID')
  const { data: list } = await call('GET', '/api/admin/payments?page=1&status=REFUND', { token: admin })
  const [due] = list.items
  assert.deepEqual([due.refundDue, due.canRefundByApi, due.token, due.needsRefund], [500, true, undefined, true])
  assert.equal((await call('POST', `/api/admin/payments/${due.id}/refund`, { token: vendor, body: { byApi: true } })).status, 403)
  const both = await Promise.all([1, 2].map(() => call('POST', `/api/admin/payments/${due.id}/refund`, { token: admin, body: { byApi: true } })))
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409])
  assert.equal(provider.requests.filter(({ path }) => path.endsWith('/KH-LATE/refund/')).length, 1)
})

test('the provider does not answer: the order is kept, and can be paid in another way', async () => {
  provider.state.down = true
  const { status, data } = await order('KHALTI')
  assert.deepEqual([status, data.pay.error], [201, 'Khalti is not available right now. Try again, or choose another way to pay.'])
  provider.state.down = false
  assert.equal((await track('POST', data, '/pay', { method: 'ESEWA' })).data.action.type, 'form')
  assert.equal((await order('STRIPE')).status, 400)
})

test('a store connects its own account, and only sees and changes its own', async () => {
  assert.equal((await own('PUT', '/providers/payments/khalti', KHALTI)).status, 403)
  await setUp('khalti', { vendorAccess: 'SELECTED', storeIds: [storeId] })
  const saved = await own('PUT', '/providers/payments/khalti', KHALTI)
  assert.deepEqual([saved.status, saved.data.status], [200, 'CONNECTED'])
  assert.ok(!JSON.stringify(saved.data).includes(KEYS.khalti))
  // Another store, even one that asks for this one.
  const otherVendor = await prisma.store.findUnique({ where: { id: theirs.storeId }, include: { user: true } })
  const { signToken } = await import('../src/lib/auth.js')
  const stranger = signToken(otherVendor.user)
  assert.equal((await own('PUT', `/providers/payments/khalti?storeId=${storeId}`, { ...KHALTI, storeId }, stranger)).status, 403)
  assert.equal((await own('GET', '/providers/payments', undefined, stranger)).data.providers.find(({ key }) => key === 'khalti').status, 'NOT_CONNECTED')

  const { data } = await order('KHALTI')
  const payment = await paymentOf(data)
  assert.equal(payment.storeId, storeId)
  // Two stores in one payment: the platform collects, and each part is written down.
  await setUp('khalti', { feePercent: 10 })
  const { data: both } = await order('KHALTI', { [mine.id]: 1, [theirs.id]: 2 })
  const shared = await paymentOf(both)
  assert.deepEqual([shared.storeId, shared.amount], [null, 1500])
  Object.assign(provider.state.khalti[shared.providerId], { status: 'Completed', transaction_id: 'KH-BOTH' })
  await comeBack(shared)
  const { data: parts } = await own('GET', '/payments?page=1', undefined, stranger)
  assert.equal(JSON.stringify(parts).includes(storeId), false)
  const share = await prisma.paymentShare.findFirst({ where: { paymentId: shared.id, storeId: theirs.storeId } })
  assert.deepEqual([share.amount, share.platformFee], [1000, 100])
  assert.equal((await own('POST', `/payments/${payment.id}/refund`, { note: 'x' }, stranger)).status, 404)
  const settled = await call('PATCH', `/api/admin/payment-shares/${share.id}`, { token: admin, body: { note: 'Bank transfer 12' } })
  assert.equal(settled.data.shares.find(({ id }) => id === share.id).settledNote, 'Bank transfer 12')

  // One of the two is cancelled: only its part has to go back, and Khalti cannot do that for us.
  const toCancel = both.orders.find(({ store }) => store.id === theirs.storeId)
  await own('PATCH', `/orders/${toCancel.id}/status`, { status: 'CANCELLED' }, stranger)
  assert.equal((await call('POST', `/api/admin/payments/${shared.id}/refund`, { token: admin, body: { byApi: true } })).status, 409)
  const refunded = await call('POST', `/api/admin/payments/${shared.id}/refund`, { token: admin, body: { note: 'Khalti dashboard' } })
  assert.deepEqual([refunded.data.refunded, refunded.data.refundDue], [1000, 0])
})

test('a parcel with Nepal Can Move moves its order, and each store has its own', async () => {
  await setUp('ncm', { enabled: true, vendorAccess: 'ALL', sandbox: true })
  const connected = await own('PUT', '/providers/shipping/ncm', { enabled: true, sandbox: true, token: KEYS.ncm, fromBranch: 'TINKUNE' })
  assert.equal(connected.data.status, 'CONNECTED')
  assert.deepEqual((await own('GET', '/couriers/ncm/places')).data.places.map(({ name }) => name), ['TINKUNE', 'POKHARA'])
  const { data } = await order('COD', { [mine.id]: 1, [theirs.id]: 1 })
  const [ours, others] = [storeId, theirs.storeId].map((id) => data.orders.find(({ store }) => store.id === id).id)
  assert.equal((await own('POST', `/orders/${others}/shipment`, { provider: 'ncm', branch: 'POKHARA' })).status, 404)
  const twice = await Promise.all([1, 2].map(() => own('POST', `/orders/${ours}/shipment`, { provider: 'ncm', branch: 'POKHARA', weight: 2 })))
  assert.deepEqual(twice.map(({ status }) => status).sort(), [201, 409], JSON.stringify(twice))
  const booked = twice.find(({ status }) => status === 201).data
  assert.deepEqual([booked.status, booked.courier, booked.trackingNumber, booked.shipments[0].charge], ['READY_FOR_DISPATCH', 'Nepal Can Move', '7000', 150])
  const sent = provider.requests.find(({ path }) => path.endsWith('/order/create')).body
  assert.deepEqual([sent.cod_charge, sent.fbranch, sent.branch, sent.vref_id], ['500', 'TINKUNE', 'POKHARA', booked.number])

  provider.state.ncm[7000] = 'Dispatched'
  await sweepShipments()
  assert.equal((await track('GET', data)).data.orders.find(({ id }) => id === ours).status, 'SHIPPED')
  provider.state.ncm[7000] = 'Delivered'
  const { data: delivered } = await own('POST', `/orders/${ours}/shipment/refresh`)
  assert.deepEqual([delivered.status, delivered.shipments[0].events.map(({ status }) => status)], ['DELIVERED', ['BOOKED', 'IN_TRANSIT', 'DELIVERED']])
  assert.equal((await prisma.order.findUnique({ where: { id: others } })).status, 'ORDER_PLACED')
})

test('without an API the store sends it by hand, and the shopper sees the tracking', async () => {
  const { data } = await order('COD')
  const [{ id }] = data.orders
  assert.equal((await own('POST', `/orders/${id}/shipment`, { provider: 'pathao', branch: 'x' })).status, 409)
  await own('PATCH', `/orders/${id}/status`, { status: 'SHIPPED', courier: 'Pathao', trackingNumber: 'PT-1', trackingUrl: 'https://example.com/PT-1' })
  const seen = (await track('GET', data)).data.orders[0]
  assert.deepEqual([seen.status, seen.courier, seen.trackingNumber], ['SHIPPED', 'Pathao', 'PT-1'])
  await own('PATCH', `/orders/${id}/tracking`, { trackingNumber: 'PT-2' })
  await own('PATCH', `/orders/${id}/status`, { status: 'DELIVERED' })
  const parcel = await prisma.shipment.findFirst({ where: { orderId: id }, include: { events: true } })
  assert.deepEqual([parcel.provider, parcel.courier, parcel.trackingNumber, parcel.status, parcel.events.length], ['manual', 'Pathao', 'PT-2', 'DELIVERED', 2])
})

test('news by SMS goes out once, and only what an admin chose', async () => {
  phones.requests.length = 0
  await order('COD')
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(phones.requests.length, 0)
  const saved = await call('PUT', '/api/admin/sms', { token: admin, body: { enabled: true, apiKey: 'eksms_test_key', news: ['order_placed'] } })
  assert.equal(saved.status, 200, JSON.stringify(saved.data))
  assert.ok(!JSON.stringify(saved.data).includes('eksms_test_key'))
  const { data } = await order('COD')
  await until(() => phones.requests.length === 1)
  assert.match(phones.requests[0].body.text, new RegExp(data.orders[0].number))
  // Paid online, it goes out when the money is there.
  const { data: online } = await order('FONEPAY')
  const payment = await paymentOf(online)
  assert.equal(phones.requests.length, 1)
  provider.state.fonepay[payment.reference] = 'success'
  // Fonepay gives every payment its own number. The one of these tests is used up.
  await prisma.payment.updateMany({ where: { transactionId: '17404' }, data: { transactionId: 'earlier' } })
  await settlePayment(payment.id)
  await until(() => phones.requests.length === 2)
})

test('Google Analytics: each store has its own, and only a real ID is taken', async () => {
  assert.equal((await own('PUT', '/integrations/ga4/settings', { enabled: true, measurementId: 'UA-1234' })).status, 400)
  assert.equal((await own('PUT', '/integrations/ga4/settings', { enabled: true, measurementId: 'g-ab12cd34ef' })).data.measurementId, 'G-AB12CD34EF')
  const { data } = await call('GET', `/api/stores/analytics/ids?stores=${storeId},${theirs.storeId}`)
  assert.deepEqual(data, { [storeId]: 'G-AB12CD34EF' })
  await own('PUT', '/integrations/ga4/settings', { enabled: false, measurementId: 'G-AB12CD34EF' })
  assert.deepEqual((await call('GET', `/api/stores/analytics/ids?stores=${storeId}`)).data, {})
})
