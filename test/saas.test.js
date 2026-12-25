import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import sharp from 'sharp'
import { startMailServer } from './mail-server.js'
import { base, call, login, placeOrder, prisma, stop } from './setup.js'
import { parsePeriod } from '../src/lib/analytics.js'
import { PERMISSIONS, ROLE_PERMISSIONS } from '../src/lib/staff.js'
import vendorRouter from '../src/routes/vendor.js'
import { hashPassword } from '../src/lib/auth.js'
import { priceLines, priceProduct } from '../src/lib/pricing.js'
import { SHOP_THEMES } from '../src/lib/shop-blocks.js'

let admin, happy, tech, customer, addressId
let lamp, headphones

const DAY = 86_400_000
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString()
const product = (over = {}) => ({
  name: 'Test item', description: 'A test item', category: 'Others', mrp: 20, price: 10, quantity: 5, ...over,
})
const usdOrder = { currencyCode: 'USD', currencySymbol: '$', currencyDecimalPlaces: 2, currencyLocale: 'en-US' }
const offer = (over = {}) => ({ name: 'Sale', type: 'PERCENT', value: 10, endsAt: inDays(5), ...over })
const setCart = (cart, token = customer) => call('PUT', '/api/cart', { token, body: { cart } })
const checkout = (body = {}, token = customer) =>
  placeOrder(token, { addressId, ...body })
const stock = async (id) => (await prisma.product.findUnique({ where: { id } })).quantity

before(async () => {
  admin = await login('admin@gocart.local', 'Admin123!')
  happy = await login('happyshop@gocart.local', 'Vendor123!')
  tech = await login('techbazaar@gocart.local', 'Vendor123!')
  customer = await login('customer@gocart.local', 'Customer123!')
  addressId = (await prisma.address.findFirst()).id
})
beforeEach(async () => {
  lamp = await prisma.product.findFirst({ where: { name: 'Modern table lamp' } })
  headphones = await prisma.product.findFirst({ where: { name: 'Wireless headphones' } })
})
after(stop)

test('pricing picks the best offer, then the coupon, and is never negative or free by accident', () => {
  const usd = { code: 'USD', decimalPlaces: 2 }
  const item = { id: 'p', storeId: 's', price: 29, store: { currency: usd } }
  const live = { storeId: 's', productId: null, isActive: true, startsAt: new Date(0), endsAt: new Date(Date.now() + DAY), maxUses: null, usedCount: 0 }
  const percent = { ...live, id: 'a', type: 'PERCENT', value: 20 }
  const fixed = { ...live, id: 'b', type: 'FIXED', value: 7 }
  assert.equal(priceProduct(item, [percent, fixed]).saleMinor, 2200)
  assert.equal(priceProduct(item, [{ ...fixed, value: 50 }]).saleMinor, 2900)
  assert.equal(priceProduct(item, [{ ...fixed, storeId: 'other' }]).saleMinor, 2900)
  assert.equal(priceProduct(item, [{ ...fixed, maxUses: 1, usedCount: 1 }]).saleMinor, 2900)
  assert.equal(priceProduct(item, [{ ...fixed, endsAt: new Date(0) }]).saleMinor, 2900)
  assert.equal(priceLines([{ product: item, quantity: 2 }], [fixed], { discount: 10 }).totalMinor, 3960)
  assert.equal(priceLines([{ product: item, quantity: 2 }], [fixed], { discount: 500 }).totalMinor, 0)

  // Rounding follows the currency: none, three or four decimals.
  const priceIn = (decimalPlaces, price, offers = []) => priceProduct({ ...item, price, store: { currency: { code: 'X', decimalPlaces } } }, offers).saleMinor
  assert.equal(priceIn(0, 1500), 1500)
  assert.equal(priceIn(0, 999, [percent]), 799)
  assert.equal(priceIn(0, 0.3), 1, 'never rounds down to free')
  assert.equal(priceIn(3, 1.235, [percent]), 988)
  assert.equal(priceIn(4, 1.2345), 12345)
  const mixed = priceLines([
    { product: item, quantity: 1 },
    { product: { ...item, id: 'q', storeId: 't', store: { currency: { code: 'JPY', decimalPlaces: 0 } } }, quantity: 1 },
  ], [], null)
  assert.deepEqual([mixed.mixed, mixed.totalMinor, ...mixed.groups.map((g) => g.totalMinor)], [true, null, 2900, 29])
})

test('public stores are live only and expose no login emails', async () => {
  const { status, data } = await call('GET', '/api/stores/HappyShop')
  assert.equal(status, 200)
  assert.equal(data.slug, 'happyshop')
  assert.equal(data.products.length, 5)
  assert.equal(data.offers.length, 1)
  const sale = data.products.find((p) => p.id === lamp.id)
  assert.deepEqual([sale.price, sale.basePrice, sale.inStock], [23.2, 29, true])

  assert.equal((await call('GET', '/api/stores/pending-gadgets')).status, 404)
  const store = await prisma.store.findUnique({ where: { username: 'techbazaar' } })
  await call('PATCH', `/api/admin/stores/${store.id}/active`, { token: admin, body: { isActive: false } })
  assert.equal((await call('GET', '/api/stores/techbazaar')).status, 404)
  assert.equal((await call('GET', `/api/products/${headphones.id}`)).status, 404)
  await call('PATCH', `/api/admin/stores/${store.id}/active`, { token: admin, body: { isActive: true } })

  for (const url of ['/api/stores', '/api/stores/happyshop', '/api/products']) {
    assert.ok(!JSON.stringify((await call('GET', url)).data).includes('@gocart.local'), url)
  }
})

test('checkout splits by store, applies offer then coupon, and takes stock', async () => {
  const before = [await stock(lamp.id), await stock(headphones.id)]
  await setCart({ [lamp.id]: 2, [headphones.id]: 1 })
  const quote = await call('POST', '/api/cart/quote', {
    token: customer, body: { cart: { [lamp.id]: 2, [headphones.id]: 1 }, couponCode: 'NEW20' },
  })
  assert.deepEqual(
    [quote.data.subtotal, quote.data.offerDiscount, quote.data.couponDiscount, quote.data.total],
    [87, 11.6, 15.08, 60.32],
  )
  assert.equal((await checkout({ couponCode: 'NEW20', expectedTotal: 87 })).status, 409)
  assert.equal((await checkout({ paymentMethod: 'STRIPE' })).status, 400)

  const { status, data } = await checkout({ couponCode: 'NEW20', expectedTotal: quote.data.total })
  assert.equal(status, 201)
  assert.equal(data.orders.length, 2)
  const order = data.orders.find((o) => o.store.username === 'happyshop')
  assert.deepEqual([order.subtotal, order.offerDiscount, order.couponDiscount, order.total], [58, 11.6, 9.28, 37.12])
  assert.equal(order.offers[0].name, 'Lamp week')
  assert.equal(order.coupon.code, 'NEW20')
  assert.equal(order.isPaid, false)
  assert.deepEqual([await stock(lamp.id), await stock(headphones.id)], [before[0] - 2, before[1] - 1])
  assert.equal((await checkout()).status, 400, 'cart is emptied')

  // NEW20 is for the first order only.
  const again = await call('POST', '/api/cart/quote', { token: customer, body: { cart: { [lamp.id]: 1 }, couponCode: 'NEW20' } })
  assert.equal(again.data.coupon, null)
  assert.match(again.data.couponError, /new users/)

  // Cancel restores stock and the offer use once, even when requested twice at the same time.
  const cancels = await Promise.all([1, 2].map(() => call('PATCH', `/api/orders/${order.id}/cancel`, { token: customer })))
  assert.deepEqual(cancels.map((c) => c.status).sort(), [200, 409])
  assert.equal(await stock(lamp.id), before[0])
  assert.equal((await prisma.offer.findFirst({ where: { name: 'Lamp week' } })).usedCount, 0)
})

test('delivery is added per store, is free from the amount the store chose, and stays on the order', async () => {
  const shop = (body, token = happy) => call('PATCH', '/api/vendor/store', { token, body })
  const quote = async (cart, more) => (await call('POST', '/api/cart/quote', { token: customer, body: { cart, ...more } })).data
  assert.equal((await shop({ deliveryFee: -1 })).status, 400)
  assert.equal((await shop({ deliveryFee: true })).status, 400)
  assert.equal((await shop({ deliveryFee: 4.555, freeDeliveryFrom: 40 })).data.deliveryFee, 4.56)
  await shop({ deliveryFee: 4.5 })

  const one = await quote({ [lamp.id]: 1 })
  assert.deepEqual([one.subtotal, one.offerDiscount, one.deliveryFee, one.total, one.stores[0].freeDeliveryFrom], [29, 5.8, 4.5, 27.7, 40])
  const two = await quote({ [lamp.id]: 2 })
  assert.deepEqual([two.deliveryFee, two.total], [0, 46.4], 'free from 40, after discounts')
  const both = await quote({ [lamp.id]: 1, [headphones.id]: 1 })
  assert.deepEqual([both.deliveryFee, both.stores.map((store) => store.deliveryFee).sort()], [4.5, [0, 4.5]])
  const seen = (await call('GET', `/api/products/${lamp.id}`)).data.store
  assert.deepEqual([seen.deliveryFee, seen.freeDeliveryFrom], [4.5, 40])

  // The fee changed after the shopper saw the total.
  await setCart({ [lamp.id]: 1 })
  await shop({ deliveryFee: 6 })
  assert.equal((await checkout({ expectedTotal: one.total })).status, 409)
  const { status, data } = await checkout({ expectedTotal: 29.2 })
  assert.equal(status, 201)
  assert.deepEqual([data.orders[0].deliveryFee, data.orders[0].total], [6, 29.2])
  const cleared = (await shop({ deliveryFee: '', freeDeliveryFrom: '' })).data
  assert.deepEqual([cleared.deliveryFee, cleared.freeDeliveryFrom], [0, null])
  assert.equal((await prisma.order.findUnique({ where: { id: data.orders[0].id } })).deliveryFee, 6)
  await call('PATCH', `/api/orders/${data.orders[0].id}/cancel`, { token: customer })
  await prisma.order.delete({ where: { id: data.orders[0].id } })
})

test('the last unit is sold once, and a double click makes one order', async () => {
  await prisma.product.update({ where: { id: headphones.id }, data: { quantity: 1 } })
  const owner = await prisma.user.findUnique({ where: { email: 'happyshop@gocart.local' } })
  const { id, userId, createdAt, ...rest } = await prisma.address.findFirst()
  const other = await prisma.address.create({ data: { ...rest, userId: owner.id } })
  await setCart({ [headphones.id]: 1 })
  await setCart({ [headphones.id]: 1 }, happy)
  const race = await Promise.all([checkout(), checkout({ addressId: other.id }, happy)])
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409])
  assert.equal(await stock(headphones.id), 0)
  await setCart({}, happy)

  await setCart({ [lamp.id]: 1 })
  const count = await prisma.order.count()
  const doubles = await Promise.all([checkout(), checkout()])
  assert.deepEqual(doubles.map((r) => r.status).sort(), [201, 400])
  assert.equal(await prisma.order.count(), count + 1)

  await prisma.product.update({ where: { id: headphones.id }, data: { quantity: 3 } })
  await setCart({ [headphones.id]: 4 })
  const over = await checkout()
  assert.equal(over.status, 409)
  assert.match(over.data.error, /Only 3/)
  assert.equal(await stock(headphones.id), 3)
})

test('an offer with a use limit stops at the limit', async () => {
  const pen = (await call('POST', '/api/vendor/products', { token: happy, body: product({ name: 'Pen' }) })).data
  const made = await call('POST', '/api/vendor/offers', { token: happy, body: offer({ productId: pen.id, value: 50, maxUses: 1 }) })
  assert.equal(made.status, 201)
  await setCart({ [pen.id]: 1 })
  assert.equal((await checkout({ expectedTotal: 5 })).status, 201)
  assert.equal((await call('GET', `/api/products/${pen.id}`)).data.price, 10)
})

test('Starter limits are enforced by the API, also for parallel requests', async () => {
  const add = () => call('POST', '/api/vendor/products', { token: tech, body: product() })
  const results = await Promise.all(Array.from({ length: 20 }, add)) // 4 exist already
  assert.equal(results.filter((r) => r.status === 201).length, 16)
  const refused = results.find((r) => r.status !== 201)
  assert.equal(refused.status, 403)
  assert.match(refused.data.error, /20 products/)

  const first = await call('POST', '/api/vendor/offers', { token: tech, body: offer() })
  assert.equal(first.status, 201)
  assert.equal((await call('POST', '/api/vendor/offers', { token: tech, body: offer() })).status, 403)
  const paused = await call('POST', '/api/vendor/offers', { token: tech, body: offer({ isActive: false }) })
  assert.equal(paused.status, 201)
  const resume = (id, isActive) => call('PATCH', `/api/vendor/offers/${id}`, { token: tech, body: { isActive } })
  assert.equal((await resume(paused.data.id, true)).status, 403)
  await resume(first.data.id, false)
  assert.equal((await resume(paused.data.id, true)).status, 200)
  assert.equal((await call('GET', '/api/vendor/reports', { token: tech })).status, 403)
})

test('upgrades wait for an admin; a lapsed plan falls back to Starter', async () => {
  const asked = await call('POST', '/api/vendor/billing/plan', { token: tech, body: { planId: 'growth' } })
  assert.deepEqual([asked.data.plan.id, asked.data.requestedPlan.id], ['starter', 'growth'])
  assert.equal((await call('POST', '/api/vendor/products', { token: tech, body: product() })).status, 403)

  const store = await prisma.store.findUnique({ where: { username: 'techbazaar' } })
  const manage = (body, token = admin) => call('PATCH', `/api/admin/subscriptions/${store.id}`, { token, body })
  assert.equal((await manage({ action: 'approve' }, tech)).status, 403)
  assert.equal((await manage({ action: 'approve', expectedPlanId: 'business' })).status, 409)
  assert.equal((await manage({ action: 'approve', expectedPlanId: 'growth' })).data.planId, 'growth')
  assert.equal((await call('POST', '/api/vendor/products', { token: tech, body: product() })).status, 201)
  assert.equal((await call('GET', '/api/vendor/reports', { token: tech })).status, 200)

  await manage({ currentPeriodEnd: new Date(Date.now() - DAY).toISOString() })
  assert.equal((await call('POST', '/api/vendor/products', { token: tech, body: product() })).status, 403)
  assert.equal((await call('GET', '/api/vendor/billing', { token: tech })).data.effectivePlan.id, 'starter')
  assert.equal((await manage({ action: 'renew' })).data.lapsed, false)

  const down = await call('POST', '/api/vendor/billing/plan', { token: tech, body: { planId: 'starter' } })
  assert.deepEqual([down.data.plan.id, down.data.currentPeriodEnd], ['starter', null])
})

test('stock history records adjustments, sales and cancels, and matches the stock', async () => {
  const mug = (await call('POST', '/api/vendor/products', { token: happy, body: product({ name: 'Mug', quantity: 10, lowStockThreshold: 6 }) })).data
  const inventory = (body) => call('PATCH', `/api/vendor/inventory/${mug.id}`, { token: happy, body })
  const detail = async () => (await call('GET', `/api/vendor/inventory/${mug.id}`, { token: happy })).data

  assert.equal((await inventory({ adjust: 5 })).data.quantity, 15)
  assert.equal((await inventory({ adjust: -99 })).status, 409)
  await inventory({ quantity: 12 })
  await inventory({ quantity: 12, lowStockThreshold: 7 }) // stock did not change
  await call('PATCH', `/api/vendor/products/${mug.id}`, { token: happy, body: { quantity: 8, price: 9 } })
  await call('PATCH', `/api/vendor/products/${mug.id}`, { token: happy, body: { price: 10 } })

  await setCart({ [mug.id]: 2 })
  const [order] = (await checkout()).data.orders
  let data = await detail()
  assert.deepEqual([data.product.quantity, data.product.lowStock, data.lowStockAlert], [6, true, true])
  assert.equal(data.sales.length, 1)
  const [sale] = data.sales
  assert.deepEqual([sale.orderId, sale.quantity, sale.price, sale.status], [order.id, 2, order.orderItems[0].price, 'ORDER_PLACED'])
  assert.ok(sale.customer && sale.createdAt)

  await Promise.all([1, 2].map(() => call('PATCH', `/api/vendor/orders/${order.id}/status`, { token: happy, body: { status: 'CANCELLED' } })))
  data = await detail()
  assert.equal(data.sales[0].status, 'CANCELLED')
  assert.deepEqual(
    data.movements.map((m) => [m.type, m.change, m.quantityAfter, m.orderId]),
    [
      ['CANCEL_RESTOCK', 2, 8, order.id],
      ['SALE', -2, 6, order.id],
      ['ADJUSTMENT', -4, 8, null],
      ['ADJUSTMENT', -3, 12, null],
      ['ADJUSTMENT', 5, 15, null],
      ['ADJUSTMENT', 10, 10, null],
    ],
  )

  // Sales and adjustments at the same moment still form one unbroken chain.
  await setCart({ [mug.id]: 1 })
  await Promise.all([checkout(), inventory({ adjust: 3 }), inventory({ quantity: 20 }), inventory({ adjust: -1 })])
  const chain = (await detail()).movements.reverse()
  let running = 0
  for (const m of chain) assert.equal((running += m.change), m.quantityAfter)
  assert.equal(running, await stock(mug.id))
})

test('low stock is visible on every plan, the alert only on plans that include it', async () => {
  const store = await prisma.store.findUnique({ where: { username: 'techbazaar' } })
  const item = await prisma.product.create({ data: { ...product({ quantity: 1 }), images: [], storeId: store.id } })
  const subscription = await prisma.subscription.findUnique({ where: { storeId: store.id } })
  const see = async (planId) => {
    await prisma.subscription.update({ where: { storeId: store.id }, data: { planId, currentPeriodEnd: null } })
    const { status, data } = await call('GET', `/api/vendor/inventory/${item.id}`, { token: tech })
    return [status, data.product.lowStock, data.lowStockAlert]
  }
  assert.deepEqual(await see('starter'), [200, true, false])
  assert.deepEqual(await see('growth'), [200, true, true])
  await prisma.subscription.update({
    where: { storeId: store.id },
    data: { planId: subscription.planId, currentPeriodEnd: subscription.currentPeriodEnd },
  })
  await prisma.product.delete({ where: { id: item.id } })
})

test('vendors cannot reach another store', async () => {
  const techStore = await prisma.store.findUnique({ where: { username: 'techbazaar' } })
  const techOffer = await prisma.offer.findFirst({ where: { storeId: techStore.id } })
  const techOrder = await prisma.order.findFirst({ where: { storeId: techStore.id } })
  const attempts = [
    ['GET', `/api/vendor/inventory/${headphones.id}`],
    ['PATCH', `/api/vendor/products/${headphones.id}`, { price: 1 }],
    ['PATCH', `/api/vendor/inventory/${headphones.id}`, { quantity: 0 }],
    ['DELETE', `/api/vendor/products/${headphones.id}`],
    ['PATCH', `/api/vendor/offers/${techOffer.id}`, { value: 90 }],
    ['DELETE', `/api/vendor/offers/${techOffer.id}`],
    ['PATCH', `/api/vendor/orders/${techOrder.id}`, { isPaid: true }],
    ['PATCH', `/api/vendor/orders/${techOrder.id}/status`, { status: 'SHIPPED' }],
    ['PATCH', `/api/vendor/orders/${techOrder.id}/status`, { status: 'CANCELLED' }],
    ['POST', '/api/vendor/offers', offer({ productId: headphones.id })],
  ]
  for (const [method, url, body] of attempts) {
    assert.equal((await call(method, url, { token: happy, body })).status, 404, `${method} ${url}`)
  }
  const made = await call('POST', '/api/vendor/products', { token: happy, body: product({ storeId: techStore.id }) })
  assert.notEqual(made.data.storeId, techStore.id)
})

test('orders move forward only, and cannot be cancelled once shipped', async () => {
  await setCart({ [lamp.id]: 1 })
  const { data } = await checkout()
  const id = data.orders[0].id
  const move = (status) => call('PATCH', `/api/vendor/orders/${id}/status`, { token: happy, body: { status } })
  assert.equal((await move('SHIPPED')).status, 200)
  assert.equal((await move('PROCESSING')).status, 409)
  assert.equal((await move('CANCELLED')).status, 409)
  assert.equal((await call('PATCH', `/api/orders/${id}/cancel`, { token: customer })).status, 409)
  assert.equal((await move('DELIVERED')).status, 200)
  const rate = await call('POST', '/api/ratings', { token: customer, body: { orderId: id, productId: lamp.id, rating: 5, review: 'Great lamp' } })
  assert.equal(rate.status, 201)
  assert.equal((await call('GET', '/api/ratings/me', { token: customer })).data.length, 1)
  assert.equal((await call('DELETE', `/api/vendor/products/${lamp.id}`, { token: happy })).status, 409)
})

test('a shipped order can carry a courier and tracking, which its shopper sees', async () => {
  await setCart({ [lamp.id]: 1 })
  const { id } = (await checkout()).data.orders[0]
  const track = (body, token = happy) => call('PATCH', `/api/vendor/orders/${id}/tracking`, { token, body })
  const ship = (body) => call('PATCH', `/api/vendor/orders/${id}/status`, { token: happy, body: { status: 'SHIPPED', ...body } })
  assert.equal((await track({ courier: 'NCM' })).status, 409, 'not shipped yet')
  assert.equal((await ship({ trackingUrl: 'javascript:alert(1)' })).status, 400)
  const shipped = await ship({ courier: ' NCM ', trackingNumber: 'NP-1' })
  assert.deepEqual([shipped.status, shipped.data.courier, shipped.data.trackingNumber, shipped.data.trackingUrl], [200, 'NCM', 'NP-1', null])
  assert.equal((await track({ courier: 'x' }, tech)).status, 404, 'another store')
  await track({ trackingUrl: 'https://track.example.com/NP-1', trackingNumber: '' })
  const seen = (await call('GET', `/api/orders/${id}`, { token: customer })).data
  assert.deepEqual([seen.courier, seen.trackingNumber, seen.trackingUrl], ['NCM', null, 'https://track.example.com/NP-1'])
  await prisma.stockMovement.deleteMany({ where: { orderId: id } })
  await prisma.order.delete({ where: { id } })
  await prisma.product.update({ where: { id: lamp.id }, data: { quantity: { increment: 1 } } })
})

test('order emails go to the store and the shopper, and a broken mail server stops no order', async () => {
  const server = await startMailServer()
  const settings = { enabled: true, host: '127.0.0.1', port: server.port, fromEmail: 'shop@example.com', username: '', passwordEnc: '' }
  await prisma.smtpSettings.upsert({ where: { id: 'default' }, create: settings, update: settings })
  const place = async () => {
    await setCart({ [lamp.id]: 1 })
    return (await checkout()).data.orders[0].id
  }
  const move = (id, body) => call('PATCH', `/api/vendor/orders/${id}/status`, { token: happy, body })
  const { email: storeEmail, name: shop } = await prisma.store.findUnique({ where: { username: 'happyshop' } })

  const id = await place()
  const placed = await server.mails(2)
  assert.deepEqual(placed.map((mail) => mail.to).sort(), ['customer@gocart.local', storeEmail].sort())
  const own = placed.find((mail) => mail.to === 'customer@gocart.local')
  assert.match(own.subject, /^Your Yetiwize order YW-[0-9A-F]{10}$/)
  assert.ok(own.text.includes(shop))
  assert.equal(own.replyTo, storeEmail)
  assert.match(own.text, /1 × Modern table lamp, \$23\.20 each: \$23\.20/)
  assert.match(own.text, /\/orders/)

  await move(id, { status: 'PROCESSING' })
  await move(id, { status: 'SHIPPED', courier: 'NCM', trackingNumber: 'NP-7' })
  const [shipped] = await server.mails(1)
  assert.match(shipped.subject, /on its way/)
  assert.match(shipped.text, /Courier: NCM: NP-7/)
  await move(id, { status: 'DELIVERED' })
  assert.match((await server.mails(1))[0].subject, /was delivered/)

  const second = await place()
  await server.mails(2)
  await move(second, { status: 'CANCELLED' })
  assert.deepEqual((await server.mails(1)).map((mail) => [mail.to, mail.subject]), [['customer@gocart.local', `${shop} cancelled your order`]])

  server.close()
  const third = await place()
  assert.ok(third, 'ordered without a mail server')
  assert.equal((await call('PATCH', `/api/orders/${third}/cancel`, { token: customer })).status, 200)
  await prisma.smtpSettings.update({ where: { id: 'default' }, data: { enabled: false, host: '' } })
  await prisma.stockMovement.deleteMany({ where: { orderId: { in: [id, second, third] } } })
  await prisma.order.deleteMany({ where: { id: { in: [id, second, third] } } })
  await prisma.product.update({ where: { id: lamp.id }, data: { quantity: { increment: 1 } } })
})

test('a delivered order can be returned once, within the time, and refunds come off the sales', async () => {
  await setCart({ [lamp.id]: 2, [headphones.id]: 1 })
  const orders = (await checkout()).data.orders
  const order = orders.find((entry) => entry.store.username === 'happyshop')
  const item = order.orderItems[0]
  const ask = (items, more, token = customer) => call('POST', `/api/orders/${order.id}/returns`, { token, body: { reason: 'DAMAGED', items, ...more } })
  const some = (quantity) => [{ orderItemId: item.id, quantity }]
  const answer = (id, body, token = happy) => call('PATCH', `/api/vendor/returns/${id}`, { token, body })
  const earned = async () => (await call('GET', '/api/vendor/earnings', { token: happy })).data.total
  const spent = async () => (await call('GET', '/api/vendor/customers', { token: happy })).data.find((row) => row.email === 'customer@gocart.local').spent

  assert.equal((await ask(some(1))).status, 409, 'not delivered yet')
  const delivered = await call('PATCH', `/api/vendor/orders/${order.id}/status`, { token: happy, body: { status: 'DELIVERED' } })
  assert.ok(delivered.data.deliveredAt)
  const { returnUntil } = (await call('GET', `/api/orders/${order.id}`, { token: customer })).data
  assert.equal(Math.round((new Date(returnUntil) - Date.now()) / DAY), 7)

  assert.equal((await ask([])).status, 400)
  assert.equal((await ask(some(1), { reason: 'x' })).status, 400)
  assert.equal((await ask([{ orderItemId: orders.find((entry) => entry !== order).orderItems[0].id, quantity: 1 }])).status, 400, 'an item of another order')
  assert.equal((await ask(some(1), {}, tech)).status, 404, 'another shopper')
  // Asked for both twice at the same time: only one gets through.
  const twice = await Promise.all([ask(some(2)), ask(some(2))])
  assert.deepEqual(twice.map(({ status }) => status).sort(), [201, 409])
  const first = twice.find(({ status }) => status === 201).data.returns[0].id
  const withdraw = () => call('PATCH', `/api/orders/${order.id}/returns/${first}/withdraw`, { token: customer })
  assert.equal((await withdraw()).data.returns[0].status, 'WITHDRAWN')
  assert.equal((await withdraw()).status, 409)

  const { id } = (await ask(some(1), { note: 'Broken switch' })).data.returns[0]
  assert.equal((await call('GET', '/api/vendor/orders?page=1', { token: happy })).data.newReturns, 1)
  const page = (await call('GET', '/api/vendor/returns?page=1&status=REQUESTED&q=lamp', { token: happy })).data
  assert.deepEqual([page.total, page.items[0].suggestedRefund, page.items[0].maxRefund, page.items[0].note], [1, 23.2, 46.4, 'Broken switch'])
  assert.equal((await call('GET', '/api/vendor/returns?page=1', { token: tech })).data.total, 0)
  assert.equal((await answer(id, { status: 'APPROVED' }, tech)).status, 404)
  assert.equal((await answer(id, { status: 'DECLINED' })).status, 400, 'say why')
  assert.equal((await answer(id, { status: 'APPROVED' })).status, 200)

  const [before, spentBefore, stockBefore] = [await earned(), await spent(), await stock(lamp.id)]
  assert.equal((await answer(id, { status: 'REFUNDED', refundAmount: 46.41 })).status, 400)
  const settle = await Promise.all([1, 2].map(() => answer(id, { status: 'REFUNDED', refundAmount: 23.2, restock: true })))
  assert.deepEqual(settle.map(({ status }) => status).sort(), [200, 409])
  assert.equal(await stock(lamp.id), stockBefore + 1)
  assert.equal((await prisma.stockMovement.findFirst({ where: { productId: lamp.id }, orderBy: { id: 'desc' } })).type, 'RETURN_RESTOCK')
  assert.deepEqual([before - await earned(), spentBefore - await spent()].map((n) => Math.round(n * 100) / 100), [23.2, 23.2])

  // The other one, too late.
  await prisma.order.update({ where: { id: order.id }, data: { deliveredAt: new Date(Date.now() - 8 * DAY) } })
  assert.equal((await ask(some(1))).status, 409)

  const ids = orders.map((entry) => entry.id)
  await prisma.stockMovement.deleteMany({ where: { orderId: { in: ids } } })
  await prisma.order.deleteMany({ where: { id: { in: ids } } })
  await prisma.product.update({ where: { id: lamp.id }, data: { quantity: { increment: 1 } } })
  await prisma.product.update({ where: { id: headphones.id }, data: { quantity: { increment: 1 } } })
})

test('vendors mark cash orders as paid, but not cancelled or card orders', async () => {
  await prisma.product.update({ where: { id: lamp.id }, data: { quantity: 5 } })
  await setCart({ [lamp.id]: 1 })
  const { id, status } = (await checkout()).data.orders[0]
  const mark = (isPaid) => call('PATCH', `/api/vendor/orders/${id}`, { token: happy, body: { isPaid } })
  const paid = await mark(true)
  assert.deepEqual([paid.status, paid.data.isPaid, paid.data.status, paid.data.user.email], [200, true, status, 'customer@gocart.local'])
  assert.equal((await mark('yes')).status, 400)
  assert.equal((await call('PATCH', `/api/vendor/orders/${id}/status`, { token: happy, body: { status: 'CANCELLED' } })).status, 200)
  // The money was given back.
  assert.equal((await mark(false)).data.isPaid, false)
  assert.equal((await mark(true)).status, 409)
  await prisma.order.update({ where: { id }, data: { status: 'PROCESSING', paymentMethod: 'STRIPE' } })
  assert.equal((await mark(true)).status, 409)
  await prisma.order.update({ where: { id }, data: { status: 'CANCELLED', paymentMethod: 'COD' } })
})

test('shoppers manage only their own addresses, reviews and profile', async () => {
  const body = { name: 'Home', email: 'c@example.com', street: 's', city: 'c', state: 's', zip: 1, country: 'c', phone: '1' }
  const made = (await call('POST', '/api/addresses', { token: customer, body })).data
  const remove = (id, token) => call('DELETE', `/api/addresses/${id}`, { token })
  assert.equal((await remove(made.id, happy)).status, 404)
  assert.ok(!(await call('GET', '/api/addresses', { token: happy })).data.some((a) => a.id === made.id))
  assert.equal((await remove(made.id, customer)).status, 200)
  const used = await remove(addressId, customer)
  assert.equal(used.status, 409)
  assert.match(used.data.error, /used by an order/)

  const [review] = (await call('GET', '/api/ratings/me', { token: customer })).data
  assert.deepEqual([review.product.id, review.product.name], [lamp.id, lamp.name])
  assert.deepEqual((await call('GET', '/api/ratings/me', { token: tech })).data, [])

  const update = (over, token = customer) => call('PATCH', '/api/auth/me', { token, body: over })
  const { user } = (await call('GET', '/api/auth/me', { token: customer })).data
  assert.equal((await update({ name: '   ' })).status, 400)
  assert.equal((await update({ image: 'javascript:alert(1)' })).status, 400)
  assert.equal((await update({ name: 'x' }, null)).status, 401)
  const saved = await update({ name: ' New Name ', image: '/uploads/a-b.png', role: 'ADMIN', email: 'x@example.com' })
  assert.deepEqual(
    [saved.data.user.name, saved.data.user.image, saved.data.user.role, saved.data.user.email],
    ['New Name', '/uploads/a-b.png', 'CUSTOMER', user.email],
  )
  assert.equal((await update({ name: user.name, image: '' })).data.user.image, '')
})

test('admin routes need an admin, and the dashboard matches the database', async () => {
  for (const url of ['dashboard', 'stores', 'customers', 'products', 'categories', 'currencies', 'templates', 'orders', 'reviews', 'subscriptions', 'offers', 'coupons', 'smtp', 'integrations', 'mcp', 'banner']) {
    assert.equal((await call('GET', `/api/admin/${url}`, { token: happy })).status, 403)
    assert.equal((await call('GET', `/api/admin/${url}`, { token: customer })).status, 403)
    assert.equal((await call('GET', `/api/admin/${url}`)).status, 401)
    assert.equal((await call('GET', `/api/admin/${url}`, { token: admin })).status, 200)
  }
  const { data } = await call('GET', '/api/admin/dashboard', { token: admin })
  const paid = await prisma.order.aggregate({ where: { status: { not: 'CANCELLED' } }, _sum: { total: true } })
  assert.equal(data.products, await prisma.product.count())
  assert.equal(data.orders, await prisma.order.count())
  assert.equal(data.revenue, paid._sum.total.toFixed(2))
})

test('admin lists cover every store and leak no passwords', async () => {
  const list = async (name) => {
    const { data } = await call('GET', `/api/admin/${name}`, { token: admin })
    assert.ok(!/"password"|"cart"/.test(JSON.stringify(data)), name)
    return data
  }
  const [customers, products, orders, reviews] = [
    await list('customers'), await list('products'), await list('orders'), await list('reviews'),
  ]
  const me = customers.find((c) => c.email === 'customer@gocart.local')
  const where = { userId: me.id }
  const paid = await prisma.order.aggregate({ where: { ...where, status: { not: 'CANCELLED' } }, _sum: { total: true } })
  assert.equal(me.orders, await prisma.order.count({ where }))
  assert.equal(me.spent, Number(paid._sum.total.toFixed(2)))
  assert.ok(me.lastOrderAt)
  assert.ok(!customers.some((c) => c.role === 'ADMIN' && !c.orders))

  assert.equal(products.length, await prisma.product.count())
  assert.ok(new Set(products.map((p) => p.store.id)).size > 1)
  assert.equal(products.find((p) => p.id === lamp.id).isLive, true)
  await prisma.product.update({ where: { id: lamp.id }, data: { published: false } })
  assert.equal((await list('products')).find((p) => p.id === lamp.id).isLive, false)
  await prisma.product.update({ where: { id: lamp.id }, data: { published: true } })

  assert.equal(orders.length, await prisma.order.count())
  const items = await prisma.orderItem.aggregate({ where: { orderId: orders[0].id }, _sum: { quantity: true } })
  assert.equal(orders[0].units, items._sum.quantity)
  assert.ok(orders[0].store.name && orders[0].user.name)

  assert.equal(reviews.length, await prisma.rating.count())
  assert.deepEqual([reviews[0].product.name, reviews[0].product.store.name], ['Modern table lamp', 'Happy Shop'])
})

test('vendor customers, reviews and earnings cover their own store only', async () => {
  const get = (name, token) => call('GET', `/api/vendor/${name}`, { token })
  // A second shopper who only orders from Tech Bazaar.
  const { id: buyer } = await prisma.user.create({
    data: { name: 'Tech Only', email: 'techonly@gocart.local', password: 'x', emailVerified: true },
  })
  const techStore = await prisma.store.findUnique({ where: { username: 'techbazaar' } })
  await prisma.order.create({
    data: { userId: buyer, storeId: techStore.id, addressId, ...usdOrder, paymentMethod: 'COD', subtotal: 12.5, total: 12.5 },
  })
  // Both stores also have a cancelled order, which must not count as money.
  const { id: userId } = await prisma.user.findUnique({ where: { email: 'customer@gocart.local' } })
  for (const username of ['happyshop', 'techbazaar']) {
    const store = await prisma.store.findUnique({ where: { username } })
    await prisma.order.create({
      data: { userId, storeId: store.id, addressId, ...usdOrder, paymentMethod: 'COD', subtotal: 999, total: 999, status: 'CANCELLED' },
    })
  }

  for (const [token, username] of [[happy, 'happyshop'], [tech, 'techbazaar']]) {
    const { id: storeId } = await prisma.store.findUnique({ where: { username } })
    const earned = async (where) =>
      Number(((await prisma.order.aggregate({ where: { storeId, ...where }, _sum: { total: true } }))._sum.total || 0).toFixed(2))

    const { data: customers } = await get('customers', token)
    assert.equal(customers.some((c) => c.id === buyer), username === 'techbazaar')
    assert.equal(customers.reduce((n, c) => n + c.orders, 0), await prisma.order.count({ where: { storeId } }))
    for (const c of customers) {
      assert.equal(c.spent, await earned({ userId: c.id, status: { not: 'CANCELLED' } }))
      assert.deepEqual(Object.keys(c).sort(), ['currency', 'email', 'id', 'image', 'lastOrderAt', 'name', 'orders', 'otherCurrencyOrders', 'spent'])
    }

    const { data: reviews } = await get('reviews', token)
    const own = await prisma.rating.findMany({ where: { product: { storeId } } })
    assert.deepEqual(reviews.map((r) => r.id).sort(), own.map((r) => r.id).sort())
    assert.ok(!JSON.stringify(reviews).includes('@'))

    const { data: earnings } = await get('earnings', token)
    const { data: dashboard } = await get('dashboard', token)
    assert.equal(earnings.total, dashboard.totalEarnings)
    assert.equal(earnings.delivered, await earned({ status: 'DELIVERED' }))
    assert.equal(Number((earnings.delivered + earnings.inProgress).toFixed(2)), earnings.total)
    const ids = await prisma.order.findMany({ where: { storeId, status: { not: 'CANCELLED' } }, select: { id: true } })
    assert.deepEqual(earnings.orders.map((o) => o.id).sort(), ids.map((o) => o.id).sort())

    // A store sent by the client changes nothing.
    const other = username === 'happyshop' ? techStore.id : 'x'
    assert.deepEqual((await get(`earnings?storeId=${other}`, token)).data, earnings)
  }
  assert.ok((await get('reviews', happy)).data.length > 0)
  for (const name of ['customers', 'reviews', 'earnings']) {
    assert.equal((await get(name, customer)).status, 403)
    assert.equal((await get(name)).status, 401)
  }
})

// What each vendor route needs from staff. null: the owner only.
const STAFF_ACCESS = {
  'GET /dashboard': PERMISSIONS,
  'GET /reports': null,
  'GET /analytics': ['orders.read'],
  'GET /products': ['products.read'],
  'POST /products': ['products.write'],
  'PATCH /products/:id': ['products.write'],
  'DELETE /products/:id': ['products.write'],
  'GET /categories': ['products.read'],
  'POST /categories': ['products.write'],
  'PATCH /categories/:name': ['products.write'],
  'DELETE /categories/:name': ['products.write'],
  'GET /import/products': ['products.write'],
  'POST /import/products/preview': ['products.write'],
  'POST /import/products': ['products.write'],
  'GET /import/inventory': ['inventory.write'],
  'POST /import/inventory/preview': ['inventory.write'],
  'POST /import/inventory': ['inventory.write'],
  'GET /inventory': ['inventory.read'],
  'GET /inventory/:id': ['inventory.read'],
  // These name customers, so inventory.read alone is not enough either.
  'GET /inventory/:id/sales': [],
  'GET /inventory/:id/movements': ['inventory.read'],
  'PATCH /inventory/:id': ['inventory.write'],
  'GET /orders': ['orders.read', 'shipping.write'],
  'GET /orders/:id': ['orders.read', 'shipping.write'],
  'PATCH /orders/:id': ['orders.write'],
  'PATCH /orders/:id/status': ['orders.write', 'shipping.write'],
  'PATCH /orders/:id/tracking': ['orders.write', 'shipping.write'],
  'GET /order-events': ['orders.read'],
  'GET /pos': ['orders.write'],
  'GET /pos/locations': ['orders.write'],
  'POST /pos': ['orders.write'],
  'GET /returns': ['orders.read'],
  'PATCH /returns/:id': ['orders.write'],
  'GET /customers': ['customers.read'],
  'GET /customers/:id': ['customers.read'],
  'GET /reviews': ['reviews.read'],
  'PATCH /reviews/:id': ['reviews.reply'],
  'GET /earnings': null,
  'GET /offers': null,
  'POST /offers': null,
  'PATCH /offers/:id': null,
  'DELETE /offers/:id': null,
  'GET /providers/:category': null,
  'PUT /providers/:category/:key': null,
  'POST /providers/:category/:key/test': null,
  'DELETE /providers/:category/:key': null,
  'GET /payments': null,
  'GET /payments/own': null,
  'POST /payments/:id/check': null,
  'POST /payments/:id/refund': null,
  'GET /couriers': ['orders.write', 'shipping.write'],
  'GET /couriers/:key/places': ['orders.write', 'shipping.write'],
  'POST /orders/:id/shipment': ['orders.write', 'shipping.write'],
  'POST /orders/:id/shipment/refresh': ['orders.write', 'shipping.write'],
  'DELETE /orders/:id/shipment': ['orders.write', 'shipping.write'],
  'GET /support': null,
  'GET /support/unread': null,
  'GET /support/:id': null,
  'POST /support': null,
  'POST /support/:id/messages': null,
  'GET /billing': null,
  'POST /billing/plan': null,
  'DELETE /billing/request': null,
  'GET /currency': PERMISSIONS,
  'GET /store': null,
  'PATCH /store': null,
  'GET /staff': null,
  'POST /staff': null,
  'PATCH /staff/:id': null,
  'DELETE /staff/:id': null,
  'GET /site': null,
  'PUT /site/name': null,
  'PUT /site/template': null,
  'PUT /site/draft': null,
  'PUT /site/design': null,
  'POST /site/css': null,
  'GET /site/check': null,
  'POST /site/draft/update': null,
  'POST /site/publish': null,
  'POST /site/unpublish': null,
  'POST /site/publish-ask': null,
  'GET /site/subscribers': null,
  'GET /site/versions/:number': null,
  'POST /site/versions/:number/revert': null,
  'GET /links': ['orders.read'],
  'POST /links': null,
  'GET /links/:id': ['orders.read'],
  'PATCH /links/:id': null,
  'DELETE /links/:id': null,
  'GET /integrations': null,
  'GET /integrations/smtp': null,
  'PUT /integrations/smtp': null,
  'POST /integrations/smtp/test': null,
  'GET /integrations/:key/settings': null,
  'PUT /integrations/:key/settings': null,
  'POST /integrations/:key/request': null,
  'GET /mcp': null,
  'GET /mcp/calls': null,
  'POST /mcp/keys': null,
  'PATCH /mcp/connections/:id': null,
  'DELETE /mcp/connections/:id': null,
  'GET /mcp/requests/:id': null,
  'POST /mcp/requests/:id': null,
}

test('every vendor route checks staff permissions', async () => {
  const routes = vendorRouter.stack.filter((layer) => layer.route).flatMap(({ route }) =>
    Object.keys(route.methods).map((method) => `${method.toUpperCase()} ${route.path}`))
  assert.deepEqual(routes.sort(), Object.keys(STAFF_ACCESS).sort())

  const staff = await login('staff@gocart.local', 'Staff123!')
  const where = { email: 'staff@gocart.local' }
  const member = await prisma.staffMember.findFirst({ where })
  for (const permission of [...PERMISSIONS, null]) {
    await prisma.staffMember.update({ where: { id: member.id }, data: { permissions: permission ? [permission] : [] } })
    for (const [route, needs] of Object.entries(STAFF_ACCESS)) {
      const [method, path] = route.split(' ')
      const { status } = await call(method, `/api/vendor${path.replace(':id', 'none')}`, { token: staff, body: method === 'GET' ? undefined : {} })
      const allowed = Boolean(needs?.includes(permission))
      assert.equal(status !== 403, allowed, `${route} with ${permission}: ${status}`)
    }
  }
  await prisma.staffMember.update({ where: { id: member.id }, data: { permissions: ROLE_PERMISSIONS.ORDERS } })
  assert.equal((await call('GET', '/api/admin/stores', { token: staff })).status, 403)
})

test('sign-in and codes stop after too many wrong tries, without locking out other places', async () => {
  const email = 'pending@gocart.local'
  const from = (ip, url, body) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) })
  const tryLogin = async (ip, password) => (await from(ip, '/api/auth/login', { email, password })).status
  for (let n = 0; n < 9; n += 1) assert.equal(await tryLogin('203.0.113.5', 'wrong'), 401)
  assert.equal(await tryLogin('203.0.113.5', 'Vendor123!'), 200, 'a right password clears the count')
  for (let n = 0; n < 10; n += 1) assert.equal(await tryLogin('203.0.113.5', 'wrong'), 401)
  const blocked = await from('203.0.113.5', '/api/auth/login', { email, password: 'Vendor123!' })
  assert.equal(blocked.status, 429)
  assert.ok(Number(blocked.headers.get('retry-after')) > 0)
  assert.match((await blocked.json()).error, /Try again in \d+ minutes/)
  assert.equal(blocked.headers.get('x-powered-by'), null)
  assert.equal(await tryLogin('203.0.113.6', 'Vendor123!'), 200)

  await prisma.rateLimit.updateMany({ data: { resetAt: new Date(Date.now() - 1000) } })
  assert.equal(await tryLogin('203.0.113.5', 'wrong'), 401, 'it opens again by itself')

  // Five guesses for a code, also when they are sent together. Then even the right one fails.
  const { data } = await call('POST', '/api/auth/forgot-password', { body: { email } })
  const guess = (otp) => call('POST', '/api/auth/verify-otp', { body: { email, purpose: 'RESET_PASSWORD', otp } })
  const guesses = await Promise.all(Array.from({ length: 8 }, () => guess('000000')))
  assert.deepEqual(guesses.map(({ status }) => status).sort(), [400, 400, 400, 400, 400, 429, 429, 429])
  assert.equal((await guess(data.devOtp)).status, 429)
})

test('the brief catalogue has the same products and prices, without what a card does not show', async () => {
  const [full, brief] = [(await call('GET', '/api/products')).data, (await call('GET', '/api/products?brief=1')).data]
  const card = ({ id, name, price, basePrice, offer, inStock, category, images, rating }) =>
    ({ id, name, price, basePrice, offer, inStock, category, images, rating: rating.map((r) => r.rating).sort() })
  assert.deepEqual(brief.map(card), full.map(card))
  for (const key of ['description', 'details', 'variants', 'colors', 'sku']) assert.ok(!(key in brief[0]), key)
})

test('dashboard lists answer one page at a time, searched, filtered and sorted by the server', async () => {
  const get = async (path, token = happy) => {
    const { status, data } = await call('GET', `/api/${path}`, { token })
    assert.equal(status, 200, `${path}: ${JSON.stringify(data)}`)
    return data
  }
  const store = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  await prisma.product.createMany({
    data: Array.from({ length: 23 }, (_, index) => ({
      name: `Paged ${String(index).padStart(2, '0')}`, description: 'd', mrp: 10, price: 5, images: [], category: lamp.category,
      storeId: store.id, quantity: index % 3 ? 50 : 0, published: index !== 1,
    })),
  })

  // Every row is on exactly one page, and a page past the end is the last one.
  const pages = [1, 2, 3].map((page) => get(`vendor/products?q=PAGED&sort=name&dir=asc&page=${page}`))
  const [first, , last] = await Promise.all(pages)
  assert.deepEqual([first.total, first.pageCount, first.items.length, last.items.length], [23, 3, 10, 3])
  assert.ok(first.categories.includes(lamp.category))
  const names = (await Promise.all(pages)).flatMap((page) => page.items.map((item) => item.name))
  assert.deepEqual(names, [...new Set(names)].sort())
  assert.equal((await get('vendor/products?q=paged&page=99')).page, 3)
  assert.equal((await get('vendor/products?q=paged&page=x&pageSize=9999')).items.length, 23)
  assert.equal((await get('vendor/products?q=paged&stock=out&page=1')).total, 8)
  assert.equal((await get('vendor/products?q=paged&stock=in&published=no&page=1')).total, 1)
  assert.equal((await get('vendor/products?q=nothing-like-this&page=1')).total, 0)
  assert.equal((await get('vendor/products?names=1')).length, await prisma.product.count({ where: { storeId: store.id } }))

  // Low stock follows each product's own level.
  const all = await get('vendor/inventory')
  for (const [stock, test] of [['low', (p) => p.quantity > 0 && p.quantity <= p.lowStockThreshold], ['in', (p) => p.quantity > p.lowStockThreshold]]) {
    assert.equal((await get(`vendor/inventory?stock=${stock}&page=1`)).total, all.filter(test).length, stock)
  }

  // Each list has the same rows with and without pages, stays in its own store, and takes
  // every sort. An unknown sort or filter is ignored.
  const lists = {
    'vendor/products': ['name', 'category', 'sku', 'mrp', 'price', 'quantity', 'lowStockThreshold'],
    'vendor/orders': ['total', 'customer', 'name', 'payment', 'status'],
    'vendor/customers': ['name', 'orders', 'spent', 'lastOrder'],
    'vendor/reviews': ['rating', 'product', 'customer'],
    'vendor/earnings': ['subtotal', 'total', 'status', 'payment'],
    'vendor/offers': ['name', 'ends', 'used'],
    [`vendor/inventory/${lamp.id}/sales`]: ['status', 'customer', 'quantity', 'price'],
    [`vendor/inventory/${lamp.id}/movements`]: ['change'],
    'admin/stores': ['name', 'owner', 'plan'],
    'admin/stores/pending': ['name'],
    'admin/customers': ['name', 'orders', 'spent', 'lastOrder'],
    'admin/products': ['name', 'store', 'category', 'price', 'quantity'],
    'admin/orders': ['customer', 'store', 'total', 'payment', 'status'],
    'admin/reviews': ['rating', 'product', 'customer'],
    'admin/coupons': ['code', 'discount', 'expires'],
    'admin/subscriptions': ['name', 'plan', 'products', 'ends', 'request'],
    'admin/offers': ['name', 'store', 'used'],
  }
  for (const [path, sorts] of Object.entries(lists)) {
    const token = path.startsWith('admin') ? admin : happy
    const data = await get(path, token)
    const everything = Array.isArray(data) ? data : data.orders || data.stores
    for (const sort of ['created', 'x; DROP', ...sorts]) {
      const found = []
      for (let page = 1, count = 1; page <= count; page++) {
        const part = await get(`${path}?page=${page}&pageSize=20&dir=desc&nope=1&sort=${encodeURIComponent(sort)}`, token)
        assert.deepEqual([part.page, part.total], [page, everything.length], `${path} ${sort}`)
        found.push(...part.items)
        count = part.pageCount
      }
      const key = (row) => String(row.id ?? row.code)
      assert.deepEqual(found.map(key).sort(), everything.map(key).sort(), `${path} by ${sort}`)
    }
  }

  // Filters agree with the rows they show.
  const orders = await get('vendor/orders')
  const placed = await get('vendor/orders?status=ORDER_PLACED,PROCESSING&page=1&pageSize=50')
  assert.equal(placed.total, orders.filter((o) => ['ORDER_PLACED', 'PROCESSING'].includes(o.status)).length)
  assert.equal(Object.values(placed.counts).reduce((a, b) => a + b, 0), orders.length)
  assert.equal((await get('vendor/orders?after=2001-01-01T00:00:00Z&before=2002-01-01T00:00:00Z&page=1')).total, 0)
  assert.equal((await get('vendor/orders?after=2001-01-01T00:00:00Z&page=1')).total, orders.length)
  const { orders: list, ...totals } = await get('vendor/earnings')
  assert.deepEqual((await get('vendor/earnings?status=DELIVERED&page=1')).totals, totals)
  const reviews = await get('vendor/reviews')
  const five = await get('vendor/reviews?rating=5&page=1')
  assert.deepEqual([five.total, five.reviews], [reviews.filter((r) => r.rating === 5).length, reviews.length])
  const buyers = await get('vendor/customers')
  const average = buyers.reduce((sum, c) => sum + c.spent, 0) / buyers.length
  assert.equal((await get('vendor/customers?show=high&page=1')).total, buyers.filter((c) => c.spent > average).length)
  assert.equal((await get('vendor/customers?show=repeat&page=1')).total, buyers.filter((c) => c.orders > 1).length)
  const offers = await get('admin/offers', admin)
  assert.equal((await get('admin/offers?status=active&page=1', admin)).total, offers.filter((o) => o.isLive).length)
  assert.equal((await get('admin/offers?review=yes&page=1', admin)).total, offers.filter((o) => o.needsReview).length)
  const live = (await get('admin/products', admin)).filter((p) => p.isLive).length
  assert.equal((await get('admin/products?status=live&page=1', admin)).total, live)

  const { stores } = await get('admin/subscriptions', admin)
  for (const [status, test] of [['active', (s) => !s.lapsed && s.subscription.status === 'active'], ['expired', (s) => s.lapsed]]) {
    assert.equal((await get(`admin/subscriptions?status=${status}&page=1`, admin)).total, stores.filter(test).length, status)
  }
  assert.ok(stores.some((s) => !s.subscription.currentPeriodEnd))

  const detail = await get(`vendor/inventory/${lamp.id}`)
  const brief = await get(`vendor/inventory/${lamp.id}?brief=1`)
  assert.deepEqual([brief.sales, brief.movements, brief.unitsSold], [undefined, undefined, detail.sales.reduce((n, s) => (s.status === 'CANCELLED' ? n : n + s.quantity), 0)])
  assert.equal((await call('GET', `/api/vendor/inventory/${headphones.id}/movements`, { token: happy })).status, 404)
  assert.equal((await call('GET', `/api/vendor/inventory/${headphones.id}/sales`, { token: happy })).status, 404)

  // Staff who only ship cannot find an order by the account behind it, nor sort by its total.
  const { id } = await prisma.staffMember.findFirst({ where: { email: 'staff@gocart.local' } })
  const staff = await login('staff@gocart.local', 'Staff123!')
  await prisma.staffMember.update({ where: { id }, data: { permissions: ['shipping.write'] } })
  assert.equal((await get('vendor/orders?q=customer%40gocart&page=1', staff)).total, 0)
  const [byTotal, byDate] = [await get('vendor/orders?sort=total&dir=asc&page=1', staff), await get('vendor/orders?page=1', staff)]
  assert.deepEqual(byTotal, byDate)
  assert.deepEqual(Object.keys(byDate.items[0]).sort(), ['address', 'courier', 'createdAt', 'deliveryEstimate', 'events', 'id', 'number', 'orderItems', 'shipments', 'status', 'trackingNumber', 'trackingUrl'])
  await prisma.staffMember.update({ where: { id }, data: { permissions: ROLE_PERMISSIONS.ORDERS } })
  await prisma.product.deleteMany({ where: { name: { startsWith: 'Paged ' } } })
})

test('staff see and change only what their permissions cover, in their own store', async () => {
  const staff = await login('staff@gocart.local', 'Staff123!')
  const { id } = await prisma.staffMember.findFirst({ where: { email: 'staff@gocart.local' } })
  const allow = (...permissions) => prisma.staffMember.update({ where: { id }, data: { permissions } })
  const get = async (path) => (await call('GET', `/api/vendor/${path}`, { token: staff })).data
  const patch = (path, body) => call('PATCH', `/api/vendor/${path}`, { token: staff, body })
  const happyStore = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  const techOrder = await prisma.order.findFirst({ where: { store: { username: 'techbazaar' } } })

  // Shipping only: no prices or accounts, no cancelling, nothing from another store.
  await allow('shipping.write')
  await prisma.product.update({ where: { id: lamp.id }, data: { quantity: 5 } })
  await setCart({ [lamp.id]: 1 })
  const order = (await checkout()).data.orders[0]
  const orders = await get('orders')
  assert.equal(orders.length, await prisma.order.count({ where: { storeId: happyStore.id } }))
  assert.deepEqual(Object.keys(orders[0]).sort(), ['address', 'courier', 'createdAt', 'deliveryEstimate', 'events', 'id', 'number', 'orderItems', 'shipments', 'status', 'trackingNumber', 'trackingUrl'])
  assert.equal((await patch(`orders/${order.id}/status`, { status: 'CANCELLED' })).status, 403)
  const moved = await patch(`orders/${order.id}/status`, { status: 'PROCESSING' })
  assert.deepEqual([moved.status, moved.data.status, moved.data.total], [200, 'PROCESSING', undefined])
  assert.equal((await patch(`orders/${techOrder.id}/status`, { status: 'SHIPPED' })).status, 404)
  await allow('orders.read', 'orders.write')
  assert.equal((await patch(`orders/${order.id}/status`, { status: 'CANCELLED' })).status, 200)

  // Products without inventory: no stock changes. An unchanged low stock level is fine.
  await allow('products.read', 'products.write')
  const { quantity, lowStockThreshold } = await prisma.product.findUnique({ where: { id: lamp.id } })
  assert.equal((await patch(`products/${lamp.id}`, { quantity: quantity + 1 })).status, 403)
  assert.equal((await patch(`products/${lamp.id}`, { lowStockThreshold: lowStockThreshold + 1 })).status, 403)
  assert.equal((await patch(`products/${lamp.id}`, { name: lamp.name, lowStockThreshold })).status, 200)
  assert.equal((await patch(`products/${headphones.id}`, { name: 'x' })).status, 404)

  // Earnings, and customers' names in the sales history, stay hidden.
  await allow('inventory.read')
  assert.equal((await get(`inventory/${lamp.id}`)).sales, null)
  const dashboard = await get('dashboard')
  assert.deepEqual([dashboard.totalEarnings, dashboard.totalOrders, dashboard.ratings], [null, null, null])
  assert.equal(dashboard.features.salesReports, false)
  assert.ok(dashboard.totalProducts > 0)

  // A reply is public, and can be removed.
  await allow('reviews.read', 'reviews.reply')
  const [review] = await get('reviews')
  assert.equal((await patch(`reviews/${review.id}`, { reply: ' Thank you ' })).data.reply, 'Thank you')
  const shown = async () => (await call('GET', `/api/products/${lamp.id}`)).data.rating.find((r) => r.id === review.id).reply
  assert.equal(await shown(), 'Thank you')
  assert.equal((await call('PATCH', `/api/vendor/reviews/${review.id}`, { token: tech, body: { reply: 'x' } })).status, 404)
  await patch(`reviews/${review.id}`, { reply: '' })
  assert.equal(await shown(), null)
  await allow(...ROLE_PERMISSIONS.ORDERS)

  // Disabling the store locks staff out too.
  await prisma.store.update({ where: { id: happyStore.id }, data: { isActive: false } })
  assert.equal((await call('GET', '/api/vendor/orders', { token: staff })).status, 403)
  await prisma.store.update({ where: { id: happyStore.id }, data: { isActive: true } })
})

test('owners invite staff by email, within the plan limit', async () => {
  const invite = (address, over = {}, token = tech) => call('POST', '/api/vendor/staff', { token, body: { email: address, role: 'SUPPORT', ...over } })
  const person = async (name) => {
    const email = `${name}@gocart.local`
    await prisma.user.create({ data: { name, email, password: await hashPassword('Person123!'), emailVerified: true } })
    return login(email, 'Person123!')
  }
  const answer = (method, id, token, path = '') => call(method, `/api/staff-invites/${id}${path}`, { token })
  const accept = (id, token) => answer('POST', id, token, '/accept')
  const [ann, bob] = [await person('ann'), await person('bob')]

  assert.equal((await invite('not-an-email')).status, 400)
  assert.equal((await invite('ann@gocart.local', { role: 'OWNER' })).status, 400)
  assert.equal((await invite('ann@gocart.local', { permissions: ['billing'] })).status, 400)
  assert.equal((await invite('ann@gocart.local', { permissions: [] })).status, 400)
  assert.equal((await invite('techbazaar@gocart.local')).status, 400)

  // Tech Bazaar is on Starter: one person, also when two invites arrive together.
  const both = await Promise.all([invite('Ann@gocart.local'), invite('bob@gocart.local')])
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 403])
  await prisma.staffMember.deleteMany({ where: { store: { username: 'techbazaar' } } })
  const made = await invite('Ann@gocart.local', { permissions: ['products.write'] })
  assert.deepEqual([made.data.email, made.data.permissions], ['ann@gocart.local', ['products.read', 'products.write']])
  assert.equal((await invite('ann@gocart.local')).status, 409)
  const { id } = made.data

  // Only the invited address can answer, and nothing opens before it does.
  assert.equal((await call('GET', '/api/staff-invites')).status, 401)
  assert.deepEqual((await call('GET', '/api/staff-invites', { token: bob })).data, [])
  assert.equal((await accept(id, bob)).status, 404)
  assert.equal((await answer('DELETE', id, bob)).status, 404)
  assert.equal((await call('GET', '/api/vendor/products', { token: ann })).status, 403)
  assert.equal((await call('GET', '/api/staff-invites', { token: ann })).data[0].store.name, 'Tech Bazaar')
  assert.equal((await accept(id, ann)).status, 200)
  assert.equal((await accept(id, ann)).status, 404)

  // Ann now works for Tech Bazaar, and only there.
  const mine = await call('GET', '/api/vendor/products', { token: ann })
  assert.ok(mine.data.some((p) => p.id === headphones.id) && !mine.data.some((p) => p.id === lamp.id))
  assert.equal((await call('GET', '/api/auth/me', { token: ann })).data.user.staff.store.name, 'Tech Bazaar')
  const second = await invite('ann@gocart.local', {}, happy)
  assert.equal(second.status, 201)
  assert.equal((await accept(second.data.id, ann)).status, 409)
  assert.equal((await answer('DELETE', second.data.id, ann)).status, 200)
  const application = { name: 'A', username: 'ann-shop', description: 'd', email: 'a@example.com', contact: '1', address: 'a' }
  assert.equal((await call('POST', '/api/stores', { token: ann, body: application })).status, 409)

  // A store owner cannot be staff.
  const owner = await invite('techbazaar@gocart.local', {}, happy)
  assert.equal((await accept(owner.data.id, tech)).status, 409)
  await call('DELETE', `/api/vendor/staff/${owner.data.id}`, { token: happy })

  // Changes and removal apply to the next request. Other owners cannot touch her.
  const edit = (method, token, body) => call(method, `/api/vendor/staff/${id}`, { token, body })
  assert.equal((await edit('PATCH', happy, { role: 'MANAGER' })).status, 404)
  assert.equal((await edit('DELETE', happy)).status, 404)
  assert.deepEqual((await edit('PATCH', tech, {})).data.permissions, ['products.read', 'products.write'])
  assert.deepEqual((await edit('PATCH', tech, { role: 'SUPPORT' })).data.permissions, ROLE_PERMISSIONS.SUPPORT)
  assert.equal((await call('GET', '/api/vendor/products', { token: ann })).status, 403)
  assert.equal((await call('GET', '/api/vendor/reviews', { token: ann })).status, 200)
  assert.equal((await edit('DELETE', tech)).status, 200)
  assert.equal((await call('GET', '/api/vendor/reviews', { token: ann })).status, 403)
})

test('stores have categories of their own, with images, that other stores do not notice', async () => {
  const at = (method, name, token, body) => call(method, `/api/vendor/categories${name ? `/${encodeURIComponent(name)}` : ''}`, { token, body })
  const mine = async (token = happy) => (await at('GET', '', token)).data
  const find = async (name, token) => (await mine(token)).categories.find((category) => category.name === name)
  const save = (category, token = happy) => call('POST', '/api/vendor/products', { token, body: product({ category }) })
  const registered = (name) => prisma.category.findUnique({ where: { name } })
  const picture = 'https://example.com/a.png'

  // What the products use is in the list from the start, and not offered twice.
  const first = await mine()
  const used = await prisma.product.findMany({ where: { store: { username: 'happyshop' } }, distinct: ['category'], select: { category: true } })
  for (const { category } of used) assert.ok(first.categories.some(({ name, products }) => name === category && products > 0), category)
  assert.ok(first.shared.length && first.shared.every(({ name }) => !first.categories.some((category) => category.name === name)))

  const made = await at('POST', '', happy, { name: ' Gift 100%_sets ', image: picture })
  assert.deepEqual([made.status, made.data.name, made.data.image, made.data.products], [201, 'Gift 100%_sets', picture, 0])
  assert.equal((await at('POST', '', happy, { name: 'gift 100%_SETS' })).status, 409)
  assert.equal((await at('POST', '', happy, { name: ' ' })).status, 400)
  assert.equal((await at('POST', '', happy, { name: 'Bad', image: 'javascript:1' })).status, 400)

  // Only this store may use it, and nobody else sees it.
  assert.equal((await save('Gift 100%_sets', tech)).status, 400)
  assert.ok(!(await call('GET', '/api/categories')).data.some(({ name }) => name === 'Gift 100%_sets'))
  assert.equal(await find('Gift 100%_sets', tech), undefined)
  assert.equal((await at('DELETE', 'Gift 100%_sets', tech)).status, 404)
  const item = (await save('Gift 100%_sets')).data
  assert.equal((await at('DELETE', 'Gift 100%_sets', happy)).status, 409)
  const page = (await call('GET', '/api/stores/happyshop')).data
  assert.deepEqual(page.categories, [{ name: 'Gift 100%_sets', image: picture }])

  // The same name in another store is the same row. A rename leaves the other store alone.
  assert.equal((await at('POST', '', tech, { name: 'GIFT 100%_sets' })).data.name, 'Gift 100%_sets')
  // Changing a product, because the plan of this store is full.
  const others = await prisma.product.findFirst({ where: { store: { username: 'techbazaar' } } })
  const move = (category) => call('PATCH', `/api/vendor/products/${others.id}`, { token: tech, body: { category } })
  assert.equal((await move('Gift 100%_sets')).status, 200)
  assert.equal((await at('PATCH', 'Gift 100%_sets', happy, { name: 'GIFT 100%_sets' })).status, 409)
  const renamed = await at('PATCH', 'Gift 100%_sets', happy, { name: 'Presents' })
  assert.deepEqual([renamed.status, renamed.data.name, renamed.data.image, renamed.data.products], [200, 'Presents', picture, 1])
  assert.equal(await find('Gift 100%_sets'), undefined)
  assert.equal((await prisma.product.findUnique({ where: { id: others.id } })).category, 'Gift 100%_sets')
  // Alone, even the capitals can change.
  assert.equal((await at('PATCH', 'Presents', happy, { name: 'presents', image: '' })).data.image, '')
  assert.equal((await prisma.product.findUnique({ where: { id: item.id } })).category, 'presents')
  assert.equal(await registered('Presents'), null)

  // A shared one keeps its products elsewhere and its sizes here.
  const shirt = (await save('Clothing')).data
  await at('PATCH', 'Clothing', happy, { image: picture })
  assert.equal((await at('PATCH', 'Clothing', happy, { name: 'presents' })).status, 409)
  const shirts = (await at('PATCH', 'Clothing', happy, { name: 'Shirts' })).data
  assert.deepEqual([shirts.name, shirts.image, shirts.sizes.includes('XL')], ['Shirts', picture, true])
  assert.ok((await registered('Clothing')).isShared)

  // Admins see it, cannot delete it while a store has it, and can open it to all stores.
  const listed = (await call('GET', '/api/admin/categories', { token: admin })).data.find(({ name }) => name === 'Shirts')
  assert.deepEqual([listed.isShared, listed.products, listed.stores], [false, 1, 1])
  for (const { id } of [item, shirt]) assert.equal((await call('DELETE', `/api/vendor/products/${id}`, { token: happy })).status, 200)
  assert.equal((await call('DELETE', `/api/admin/categories/${listed.id}`, { token: admin })).status, 409)
  assert.equal((await call('POST', '/api/admin/categories', { token: admin, body: { name: 'Shirts' } })).data.isShared, true)
  assert.ok((await mine(tech)).shared.some(({ name }) => name === 'Shirts'))

  // Gone from the store; a store's own category goes away completely with its last user.
  assert.equal((await at('DELETE', 'Shirts', happy)).status, 200)
  assert.ok(await registered('Shirts'))
  assert.equal((await at('DELETE', 'presents', happy)).status, 200)
  assert.equal(await registered('presents'), null)
  assert.equal((await move(others.category)).status, 200)
  assert.equal((await at('DELETE', 'Gift 100%_sets', tech)).status, 200)
  await prisma.category.delete({ where: { name: 'Shirts' } })
})

test('admins manage categories, and products can only use those', async () => {
  const names = async () => (await call('GET', '/api/categories')).data.map((c) => c.name)
  const add = (name, token = admin) => call('POST', '/api/admin/categories', { token, body: { name } })
  const edit = (method, id, token = admin, body) => call(method, `/api/admin/categories/${id}`, { token, body })
  const save = (category) => call('POST', '/api/vendor/products', { token: happy, body: product({ category }) })

  // Every value the products already use is a category.
  const used = await prisma.product.findMany({ distinct: ['category'], select: { category: true } })
  const all = await names()
  for (const { category } of used) assert.ok(all.includes(category), category)

  assert.equal((await add('Garden', happy)).status, 403)
  assert.equal((await add('Garden', null)).status, 401)
  assert.equal((await save('Garden')).status, 400)
  const garden = await add('  Garden ')
  assert.deepEqual([garden.status, garden.data.name, garden.data.products], [201, 'Garden', 0])
  assert.equal((await add('garden')).status, 409)
  assert.equal((await add(' ')).status, 400)
  const { id } = garden.data

  const made = await save('Garden')
  assert.equal(made.status, 201)
  const patch = (category) =>
    call('PATCH', `/api/vendor/products/${made.data.id}`, { token: happy, body: { category } })
  assert.equal((await patch('Nope')).status, 400)

  // A rename reaches the products, the shop filter and the admin list.
  for (const method of ['PATCH', 'DELETE']) assert.equal((await edit(method, id, happy, { name: 'X' })).status, 403)
  assert.equal((await edit('PATCH', id, admin, { name: 'OTHERS' })).status, 409)
  assert.equal((await edit('PATCH', id, admin, { name: 'garden' })).status, 200)
  const renamed = await edit('PATCH', id, admin, { name: 'Garden & Patio' })
  assert.deepEqual([renamed.data.name, renamed.data.products], ['Garden & Patio', 1])
  const shop = await call('GET', `/api/products?category=${encodeURIComponent('Garden & Patio')}`)
  assert.deepEqual(shop.data.map((p) => p.id), [made.data.id])

  // Only an unused category can be deleted.
  assert.equal((await edit('DELETE', id)).status, 409)
  assert.equal((await patch('Others')).status, 200)
  assert.equal((await edit('DELETE', id)).status, 200)
  assert.equal((await edit('DELETE', id)).status, 404)
  assert.ok(!(await names()).includes('Garden & Patio'))
  await call('DELETE', `/api/vendor/products/${made.data.id}`, { token: happy })
})

test('an owner puts the store on the map, and shoppers see it on the store page', async () => {
  const patch = (location) => call('PATCH', '/api/vendor/store', { token: happy, body: { location } })
  const page = async () => (await call('GET', '/api/stores/happyshop')).data
  assert.equal((await page()).location, null)
  assert.deepEqual((await patch({ lat: 27.71724512, lng: 85.32396 })).data.location, { lat: 27.717245, lng: 85.32396 })
  const shown = await page()
  assert.deepEqual(shown.location, { lat: 27.717245, lng: 85.32396 })
  assert.ok(!('latitude' in shown))
  for (const wrong of [{ lat: 91, lng: 0 }, { lat: 0, lng: 181 }, { lat: '27', lng: 85 }, { lat: 27 }, 'here', {}]) assert.equal((await patch(wrong)).status, 400)
  // Other changes leave it alone.
  assert.deepEqual((await call('PATCH', '/api/vendor/store', { token: happy, body: { name: 'Happy Shop' } })).data.location, shown.location)
  assert.equal((await patch(null)).data.location, null)
  assert.equal((await page()).location, null)
})

test('store application: validate, reject, resubmit, approve', async () => {
  const body = { name: 'New', username: 'new-shop', description: 'd', email: 'n@example.com', contact: '1', address: 'a' }
  const apply = (over) => call('POST', '/api/stores', { token: customer, body: { ...body, ...over } })
  assert.equal((await apply({ username: 'bad slug' })).status, 400)
  assert.equal((await apply({ username: 'ME' })).status, 400)
  const taken = await apply({ username: 'happyshop' })
  assert.equal(taken.status, 409)
  assert.match(taken.data.error, /store link is taken/)
  const free = (username, token = customer) => call('GET', `/api/stores/username/${encodeURIComponent(username)}`, { token })
  assert.deepEqual((await free('New-Shop')).data, { username: 'new-shop', available: true })
  assert.equal((await free('HappyShop')).data.available, false)
  assert.equal((await free('happyshop', happy)).data.available, true)
  assert.equal((await free('bad slug')).status, 400)
  assert.equal((await free('new-shop', null)).status, 401)
  assert.equal((await apply({ location: { lat: 100, lng: 0 } })).status, 400)
  const made = await apply({ username: 'New-Shop', location: { lat: 27.7, lng: 85.3 } })
  assert.deepEqual([made.data.latitude, made.data.longitude], [27.7, 85.3])
  assert.deepEqual([made.status, made.data.username, made.data.status], [201, 'new-shop', 'pending'])
  assert.equal((await apply()).status, 409)

  // Open for three days without an approval, to shoppers too.
  const id = made.data.id
  const vendor = (method, path, body) => call(method, `/api/vendor/${path}`, { token: customer, body })
  const days = (new Date(made.data.trialEndsAt) - Date.now()) / 86400000
  assert.ok(days > 2.99 && days <= 3, String(days))
  const item = (await vendor('POST', 'products', product({ name: 'Trial item' }))).data
  const page = async () => (await call('GET', '/api/stores/new-shop')).status
  const listed = async () => (await call('GET', '/api/products?store=new-shop')).data.length
  const open = async () => [(await vendor('GET', 'products')).status, await page(), (await call('GET', `/api/products/${item.id}`)).status, await listed()]
  assert.deepEqual(await open(), [200, 200, 200, 1])
  assert.ok(!('trialEndsAt' in (await call('GET', '/api/stores/new-shop')).data))
  assert.ok(!('trialEndsAt' in (await call('GET', `/api/products/${item.id}`)).data.store))
  assert.equal((await call('POST', '/api/cart/items', { token: happy, body: { productId: item.id } })).status, 200)
  const waiting = async (trial) => (await call('GET', `/api/admin/stores/pending?trial=${trial}&page=1`, { token: admin })).data.items.map((s) => s.username)
  assert.deepEqual([(await waiting('yes')).includes('new-shop'), (await waiting('no')).includes('new-shop')], [true, false])

  // Then it is offline until an admin approves it. What it has stays.
  await prisma.store.update({ where: { id }, data: { trialEndsAt: new Date(Date.now() - 1000) } })
  assert.deepEqual(await open(), [403, 404, 404, 0])
  assert.match((await vendor('GET', 'products')).data.error, /trial has ended/)
  assert.equal((await call('POST', '/api/cart/items', { token: happy, body: { productId: item.id } })).status, 404)
  assert.deepEqual((await waiting('no')).sort(), ['new-shop', 'pending-gadgets'])
  // The admin's product filter agrees, also for a store that never had a trial.
  const count = async (query) => (await call('GET', `/api/admin/products?${query}`, { token: admin })).data
  for (const trialEndsAt of [new Date(Date.now() - 1000), null]) {
    await prisma.store.update({ where: { id }, data: { trialEndsAt } })
    const everything = await count('')
    assert.equal((await count('status=offline&page=1')).total, everything.filter((p) => p.published && !p.isLive).length)
    assert.equal((await count('status=live&page=1')).total, everything.filter((p) => p.isLive).length)
  }
  await call('PUT', '/api/cart', { token: happy, body: { cart: {} } })
  await prisma.store.update({ where: { id }, data: { trialEndsAt: new Date(Date.now() + 86400000) } })
  assert.deepEqual(await open(), [200, 200, 200, 1])

  // A rejection closes it at once, and applying again does not start another trial.
  const decide = (status) => call('PATCH', `/api/admin/stores/${made.data.id}/status`, { token: admin, body: { status } })
  await decide('rejected')
  assert.deepEqual(await open(), [403, 404, 404, 0])
  const again = await apply({ name: 'Better' })
  assert.deepEqual([again.data.status, again.data.trialEndsAt], ['pending', null])
  assert.deepEqual(await open(), [403, 404, 404, 0])
  await decide('approved')
  assert.equal((await call('GET', '/api/stores/new-shop')).data.name, 'Better')
  assert.deepEqual(await open(), [200, 200, 200, 1])
  await prisma.product.delete({ where: { id: item.id } })
  assert.equal((await call('GET', '/api/vendor/billing', { token: customer })).data.plan.id, 'starter')
})

const picture = (width, height, background, format = 'png') =>
  sharp({ create: { width, height, channels: 4, background } })[format]().toBuffer()
const upload = (raw, token = happy) => call('POST', '/api/uploads', { raw, token, type: 'image/png' })
const fetchImage = async (url) => {
  const res = await fetch(base + url)
  return { status: res.status, body: Buffer.from(await res.arrayBuffer()) }
}

test('uploads accept real images from signed-in users only, and store a large and a small one', async () => {
  const red = { r: 200, g: 30, b: 30, alpha: 1 }
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal((await upload(await picture(10, 10, red), null)).status, 401)
  assert.equal((await upload(Buffer.from('<svg onload=alert(1)>'))).status, 400)
  assert.equal((await upload(Buffer.concat([signature, Buffer.alloc(20)]))).status, 400, 'only looks like a PNG')
  assert.equal((await upload(Buffer.alloc(5 * 1024 * 1024))).status, 413)

  const { status, data } = await upload(await picture(3000, 2000, red, 'jpeg'), customer)
  assert.equal(status, 201)
  assert.match(data.url, /^\/uploads\/[0-9a-f-]{36}-full\.webp$/)
  assert.equal(data.thumbUrl, data.url.replace('-full', '-thumb'))
  const size = async (url) => {
    const { format, width, height } = await sharp((await fetchImage(url)).body).metadata()
    return [format, width, height]
  }
  assert.deepEqual(await size(data.url), ['webp', 1600, 1067])
  assert.deepEqual(await size(data.thumbUrl), ['webp', 400, 267])

  // Small images are not blown up, and a logo keeps its transparency.
  const logo = (await upload(await picture(120, 120, { ...red, alpha: 0 }))).data
  assert.deepEqual(await size(logo.url), ['webp', 120, 120])
  assert.equal((await sharp((await fetchImage(logo.thumbUrl)).body).stats()).isOpaque, false)

  const bad = await call('POST', '/api/vendor/products', { token: happy, body: product({ images: ['javascript:alert(1)'] }) })
  assert.equal(bad.status, 400)
})

test('replaced and deleted images are removed from disk, unless something else shows them', async () => {
  const add = async () => (await upload(await picture(20, 20, { r: 1, g: 2, b: 3, alpha: 1 }))).data
  const [one, two, three] = [await add(), await add(), await add()]
  const exists = async ({ url, thumbUrl }) => (await Promise.all([url, thumbUrl].map(fetchImage))).map((r) => r.status === 200)
  const send = (method, path, body) => call(method, `/api/vendor/${path}`, { token: happy, body })

  const color = { name: 'Red', hex: '#ff0000', images: [two.url] }
  const first = (await send('POST', 'products', product({ quantity: 0, images: [one.url], colors: [color] }))).data
  const second = (await send('POST', 'products', product({ images: [one.url] }))).data
  assert.deepEqual(first.images, [one.url])

  await send('PATCH', `products/${first.id}`, { images: [three.url], colors: [{ ...color, id: first.colors[0].id }] })
  assert.deepEqual([await exists(one), await exists(two)], [[true, true], [true, true]], 'the second product shows it')
  await send('PATCH', `products/${second.id}`, { images: [] })
  assert.deepEqual(await exists(one), [false, false])
  await send('PATCH', `products/${first.id}`, { colors: [] })
  assert.deepEqual([await exists(two), await exists(three)], [[false, false], [true, true]])
  await send('DELETE', `products/${first.id}`)
  assert.deepEqual(await exists(three), [false, false])
  await send('DELETE', `products/${second.id}`)

  const [logo, next] = [await add(), await add()]
  const before = (await send('GET', 'store')).data.logo
  assert.equal((await send('PATCH', 'store', { logo: logo.url })).data.logo, logo.url)
  await send('PATCH', 'store', { logo: next.url })
  assert.deepEqual([await exists(logo), await exists(next)], [[false, false], [true, true]])
  await send('PATCH', 'store', { logo: before })
})

const currencies = (method, body, path = '', token = admin) => call(method, `/api/admin/currencies${path}`, { token, body })
const currencyRow = (code) => prisma.currency.findUnique({ where: { code } })
const useCurrency = (code, token = happy) => call('PATCH', '/api/vendor/store', { token, body: { currency: code } })
const look = ({ code, symbol, decimalPlaces, locale }) => ({ code, symbol, decimalPlaces, locale })

test('admins manage currencies, and exactly one active default remains', async () => {
  const list = async () => (await currencies('GET')).data
  const npr = await currencyRow('NPR')
  await prisma.currency.delete({ where: { id: npr.id } })

  const body = { code: 'npr', name: 'Nepalese Rupee', symbol: 'Rs', decimalPlaces: 2, locale: 'en-IN' }
  for (const token of [happy, customer]) assert.equal((await currencies('POST', body, '', token)).status, 403)
  const made = await currencies('POST', body)
  assert.equal(made.status, 201)
  assert.deepEqual([made.data.code, made.data.isActive, made.data.isDefault, made.data.stores, made.data.orders], ['NPR', true, false, 0, 0])
  assert.equal((await currencies('POST', body)).status, 409)
  for (const bad of [{ code: 'N1R' }, { code: 'NP' }, { symbol: '' }, { decimalPlaces: 5 }, { decimalPlaces: 1.5 }, { locale: '!!' }, { isActive: 'no' }]) {
    assert.equal((await currencies('POST', { ...body, code: 'ABC', ...bad })).status, 400, JSON.stringify(bad))
  }
  assert.equal((await currencies('POST', { ...body, code: 'ABC', isActive: false, isDefault: true })).status, 409)

  const id = `/${made.data.id}`
  const eur = `/${(await currencyRow('EUR')).id}`
  const inr = `/${(await currencyRow('INR')).id}`
  const usd = `/${(await currencyRow('USD')).id}`
  assert.equal((await currencies('PATCH', { isDefault: true }, id)).data.isDefault, true)
  assert.deepEqual((await list()).filter((c) => c.isDefault).map((c) => c.code), ['NPR'])
  assert.equal((await call('GET', '/api/currencies')).data.default.code, 'NPR')
  assert.equal((await currencies('PATCH', { isActive: false }, id)).status, 409)
  assert.equal((await currencies('PATCH', { isDefault: false }, id)).status, 409)

  // USD is used by stores and orders.
  assert.equal((await currencies('PATCH', { isActive: false }, usd)).status, 409)
  assert.equal((await currencies('PATCH', { code: 'USX' }, usd)).status, 409)
  assert.equal((await currencies('PATCH', { code: 'USD', name: 'US dollars' }, usd)).status, 200)

  // Nothing uses EUR, so it can be renamed and switched off, but then not be the default.
  assert.equal((await currencies('PATCH', { code: 'EUX' }, eur)).data.code, 'EUX')
  assert.equal((await currencies('PATCH', { code: 'inr' }, eur)).status, 409)
  assert.equal((await currencies('PATCH', { code: 'EUR', isActive: false }, eur)).data.isActive, false)
  assert.equal((await currencies('PATCH', { isDefault: true }, eur)).status, 409)
  const open = (await call('GET', '/api/currencies')).data
  assert.deepEqual(open.currencies.map((c) => c.code), ['INR', 'NPR', 'USD'])
  assert.equal((await currencies('PATCH', { name: 'x' }, '/none')).status, 404)

  // Several at the same moment still leave one default.
  await Promise.all([id, inr, usd, id, inr, usd].map((path) => currencies('PATCH', { isDefault: true }, path)))
  assert.equal(await prisma.currency.count({ where: { isDefault: true, isActive: true } }), 1)
  await currencies('PATCH', { isDefault: true }, usd)
})

test('owners choose an active currency, and orders keep the one they were placed in', async () => {
  const staff = await login('staff@gocart.local', 'Staff123!')
  const today = async () => (await call('GET', '/api/vendor/earnings', { token: happy })).data
  assert.equal((await useCurrency('EUR')).status, 400, 'inactive')
  assert.equal((await useCurrency('XXX')).status, 400)
  assert.equal((await useCurrency('NPR', staff)).status, 403)

  await setCart({ [lamp.id]: 1 })
  const old = (await checkout()).data.orders[0]
  assert.equal(old.currency.code, 'USD')
  assert.ok(!('currencyCode' in old))
  const usdEarnings = await today()
  assert.equal(usdEarnings.otherCurrencyOrders, 0)

  // The shopper agreed to dollars. The same number in rupees must not go through.
  await setCart({ [lamp.id]: 1 })
  const quote = (await call('GET', '/api/cart', { token: customer })).data
  const agreed = (from) => from.stores.map((s) => ({ storeId: s.id, total: s.total, currency: s.currency.code }))
  const saved = await useCurrency('NPR')
  assert.equal(saved.data.currency.code, 'NPR')
  assert.equal((await checkout({ expectedTotals: agreed(quote) })).status, 409)
  const requote = (await call('GET', '/api/cart', { token: customer })).data
  assert.deepEqual([requote.currency.code, requote.total], ['NPR', quote.total], 'no conversion')
  assert.equal((await checkout({ expectedTotals: [] })).status, 409)
  const placed = await checkout({ expectedTotals: agreed(requote) })
  assert.equal(placed.status, 201)
  const npr = look(await currencyRow('NPR'))
  assert.deepEqual(placed.data.orders[0].currency, npr)

  // Totals only cover the current currency, and say what they leave out.
  const now = await today()
  assert.deepEqual([now.currency.code, now.total, now.otherCurrencyOrders], ['NPR', placed.data.orders[0].total, usdEarnings.orders.length])
  const dashboard = (await call('GET', '/api/vendor/dashboard', { token: happy })).data
  assert.deepEqual([dashboard.totalEarnings, dashboard.otherCurrencyOrders], [now.total, now.otherCurrencyOrders])
  const report = (await call('GET', '/api/vendor/reports', { token: happy })).data
  assert.deepEqual([report.revenue, report.currency.code], [now.total, 'NPR'])
  const platform = (await call('GET', '/api/admin/dashboard', { token: admin })).data
  const dollars = await prisma.order.aggregate({ where: { currencyCode: 'USD', status: { not: 'CANCELLED' } }, _sum: { total: true } })
  assert.deepEqual([platform.revenue, platform.otherCurrencyOrders], [dollars._sum.total.toFixed(2), 1])
  const buyer = (await call('GET', '/api/admin/customers', { token: admin })).data.find((c) => c.email === 'customer@gocart.local')
  assert.equal(buyer.otherCurrencyOrders, 1)

  // A new symbol reaches the store, not the orders.
  await currencies('PATCH', { symbol: 'NRs' }, `/${(await currencyRow('NPR')).id}`)
  const mine = (await call('GET', '/api/orders', { token: customer })).data
  assert.deepEqual(mine.find((o) => o.id === placed.data.orders[0].id).currency, npr)
  assert.deepEqual([mine.find((o) => o.id === old.id).currency.code, mine.find((o) => o.id === old.id).total], ['USD', old.total])
  assert.equal((await call('GET', `/api/products/${lamp.id}`)).data.currency.symbol, 'NRs')
  assert.equal((await call('GET', '/api/stores/happyshop')).data.currency.symbol, 'NRs')
  await currencies('PATCH', { symbol: 'Rs' }, `/${(await currencyRow('NPR')).id}`)
  for (const list of ['orders', 'products', 'offers', 'customers']) {
    const { data } = await call('GET', `/api/vendor/${list}`, { token: happy })
    assert.ok(data.length && data.every((row) => row.currency?.code), list)
  }
  for (const list of ['orders', 'products', 'offers']) {
    const { data } = await call('GET', `/api/admin/${list}`, { token: admin })
    assert.ok(data.length && data.every((row) => row.currency?.code), list)
  }
})

test('a cart with two currencies has a total per store and none combined', async () => {
  // Happy Shop now sells in NPR, Tech Bazaar in USD with a 10% offer from an earlier test.
  const cart = { [lamp.id]: 1, [headphones.id]: 1 }
  await setCart(cart)
  const quote = (await call('POST', '/api/cart/quote', { token: customer, body: { cart, couponCode: 'OFF10' } })).data
  assert.deepEqual([quote.currency, quote.total, quote.subtotal, quote.couponDiscount], [null, null, null, null])
  assert.deepEqual(
    quote.stores.map((s) => [s.username, s.currency.code, s.subtotal, s.offerDiscount, s.couponDiscount, s.total]).sort(),
    [['happyshop', 'NPR', 29, 5.8, 2.32, 20.88], ['techbazaar', 'USD', 29, 2.9, 2.61, 23.49]],
  )
  assert.equal((await checkout({ couponCode: 'OFF10', expectedTotal: 44.37 })).status, 409, 'no sum across currencies')
  const { status, data } = await checkout({
    couponCode: 'OFF10',
    expectedTotals: quote.stores.map((s) => ({ storeId: s.id, total: s.total, currency: s.currency.code })),
  })
  assert.equal(status, 201)
  assert.deepEqual(data.orders.map((o) => [o.currency.code, o.total]).sort(), [['NPR', 20.88], ['USD', 23.49]])
})

test('prices and totals follow a currency without decimals', async () => {
  const yen = await currencies('POST', { code: 'JPY', name: 'Yen', symbol: '¥', decimalPlaces: 0 })
  assert.equal(yen.status, 201)
  assert.equal((await useCurrency('JPY')).status, 200)
  assert.equal((await call('POST', '/api/vendor/products', { token: happy, body: product({ price: 0.5 }) })).status, 400)
  const { data: tea } = await call('POST', '/api/vendor/products', { token: happy, body: product({ name: 'Tea', price: 999.6, mrp: 1500 }) })
  assert.equal(tea.price, 1000)
  await call('POST', '/api/vendor/offers', { token: happy, body: offer({ productId: tea.id, value: 12.5 }) })
  const cart = { [tea.id]: 3 }
  const quote = (await call('POST', '/api/cart/quote', { body: { cart } })).data
  assert.deepEqual([quote.subtotal, quote.offerDiscount, quote.total], [3000, 375, 2625])
  await useCurrency('USD')

  // Choosing a currency and switching it off at the same moment never leaves a store on an inactive one.
  for (let i = 0; i < 5; i++) {
    const { id } = await currencyRow('INR')
    await currencies('PATCH', { isActive: true }, `/${id}`)
    const [chosen, closed] = await Promise.all([useCurrency('INR'), currencies('PATCH', { isActive: false }, `/${id}`)])
    assert.deepEqual([chosen.status, closed.status].sort(), chosen.status === 200 ? [200, 409] : [200, 400])
    assert.equal(await prisma.store.count({ where: { currency: { isActive: false } } }), 0)
    await useCurrency('USD')
  }
})

const smtpBody = {
  enabled: true,
  host: 'smtp.example.com',
  port: 587,
  secure: false,
  username: 'mailer',
  password: 'secret-pass',
  fromEmail: 'noreply@example.com',
  fromName: 'Happy Shop',
}

test('store integrations follow the plan, and a missing one can be requested', async () => {
  const catalog = async (token) => call('GET', '/api/vendor/integrations', { token })
  const item = (data, key) => data.integrations.find((row) => row.key === key)

  const staff = await login('staff@gocart.local', 'Staff123!')
  assert.equal((await catalog(staff)).status, 403)
  assert.equal((await catalog()).status, 401)

  const growth = (await catalog(happy)).data
  const starter = (await catalog(tech)).data
  assert.deepEqual(growth.integrations.map((row) => row.key), ['smtp', 'whatsapp', 'tawk', 'ga4', 'mcp', 'stripe', 'cod'])
  assert.equal(item(growth, 'smtp').allowed, true)
  assert.equal(item(growth, 'smtp').minPlan.name, 'Growth')
  assert.equal(item(growth, 'stripe').allowed, false)
  assert.equal(item(growth, 'cod').allowed, true)
  assert.equal(item(starter, 'smtp').allowed, false)
  assert.equal(item(starter, 'smtp').requestStatus, null)

  assert.equal((await call('GET', '/api/vendor/integrations/smtp', { token: tech })).status, 403)
  assert.equal((await call('PUT', '/api/vendor/integrations/smtp', { token: tech, body: smtpBody })).status, 403)

  const requested = await call('POST', '/api/vendor/integrations/smtp/request', { token: tech })
  assert.equal(requested.status, 201)
  assert.equal(item(requested.data, 'smtp').requestStatus, 'pending')
  assert.equal((await call('POST', '/api/vendor/integrations/smtp/request', { token: tech })).status, 409)
  assert.equal((await call('POST', '/api/vendor/integrations/cod/request', { token: tech })).status, 400)

  const pending = (await call('GET', '/api/admin/integrations', { token: admin })).data
  const request = pending.requests.find((row) => row.key === 'smtp' && row.store.username === 'techbazaar')
  assert.equal(request.requestStatus, 'pending')
  assert.ok(!/"passwordEnc"|"password"/.test(JSON.stringify(pending)))

  const approved = await call('PATCH', `/api/admin/integrations/${request.id}`, { token: admin, body: { action: 'approve' } })
  assert.equal(approved.status, 200)
  assert.equal(approved.data.granted, true)
  assert.equal((await catalog(tech)).data.integrations.find((row) => row.key === 'smtp').allowed, true)

  const saved = await call('PUT', '/api/vendor/integrations/smtp', { token: tech, body: smtpBody })
  assert.equal(saved.status, 200)
  assert.equal(saved.data.enabled, true)
  assert.equal(saved.data.hasPassword, true)
  assert.equal(saved.data.password, undefined)
  assert.equal(saved.data.passwordEnc, undefined)

  const declinedStore = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  await call('POST', '/api/vendor/integrations/stripe/request', { token: happy })
  const stripeRequest = (await call('GET', '/api/admin/integrations', { token: admin })).data.requests.find((row) => row.key === 'stripe')
  assert.equal((await call('PATCH', `/api/admin/integrations/${stripeRequest.id}`, { token: admin, body: { action: 'decline' } })).status, 200)
  assert.equal((await catalog(happy)).data.integrations.find((row) => row.key === 'stripe').requestStatus, 'declined')
  assert.equal((await catalog(happy)).data.integrations.find((row) => row.key === 'stripe').allowed, false)

  // Cleanup so later runs against a shared database stay isolated. Tests use their own DB.
  await prisma.storeIntegration.deleteMany({ where: { storeId: declinedStore.id } })
})

test('admins edit plans, and stores only see those on offer', async () => {
  const plans = (path = '', method = 'GET', body, token = admin) => call(method, `/api/admin/plans${path}`, { token, body })
  for (const token of [happy, customer]) assert.equal((await plans('', 'GET', undefined, token)).status, 403)
  assert.equal((await plans('', 'POST', {}, happy)).status, 403)
  const pub = async () => (await call('GET', '/api/plans')).data

  const body = { name: 'Studio', description: 'For makers', price: 9.5, maxProducts: 50, maxActiveOffers: '', maxStaff: 2, integrationKeys: ['whatsapp'], salesReports: true }
  for (const wrong of [{ name: ' ' }, { name: 'growth' }, { price: 0 }, { price: 'x' }, { maxProducts: -1 }, { maxStaff: '' }, { integrationKeys: ['cod'] }, { templateIds: ['nope'] }]) {
    assert.ok([400, 409].includes((await plans('', 'POST', { ...body, ...wrong })).status), JSON.stringify(wrong))
  }
  const created = await plans('', 'POST', body)
  assert.equal(created.status, 201)
  assert.deepEqual([created.data.id, created.data.price, created.data.maxProducts, created.data.maxActiveOffers, created.data.integrationKeys], ['studio', 9.5, 50, null, ['whatsapp']])
  // By price.
  assert.deepEqual((await pub()).map((plan) => plan.id), ['starter', 'studio', 'growth', 'business'])
  assert.deepEqual((await pub())[1].integrations.map((item) => item.name), ['WhatsApp chat', 'Cash on delivery'])
  const minPlan = async () => (await call('GET', '/api/vendor/integrations', { token: tech })).data.integrations.find((row) => row.key === 'whatsapp').minPlan.name
  assert.equal(await minPlan(), 'Studio')

  // One plan stands out.
  await plans('/studio', 'PATCH', { isFeatured: true })
  assert.deepEqual((await pub()).filter((plan) => plan.isFeatured).map((plan) => plan.id), ['studio'])
  await plans('/growth', 'PATCH', { isFeatured: true })

  // Starter stays free, on offer and there.
  assert.equal((await plans('/starter', 'PATCH', { price: 5 })).status, 400)
  assert.equal((await plans('/starter', 'PATCH', { isActive: false })).status, 400)
  assert.equal((await plans('/starter', 'DELETE')).status, 400)

  // A request keeps the plan. Hidden, it cannot be asked for, but a store on it still sees it.
  const ask = () => call('POST', '/api/vendor/billing/plan', { token: tech, body: { planId: 'studio' } })
  assert.equal((await ask()).status, 200)
  assert.equal((await plans('/studio', 'DELETE')).status, 409)
  await call('DELETE', '/api/vendor/billing/request', { token: tech })
  assert.equal((await plans('/studio', 'PATCH', { isActive: false })).status, 200)
  assert.equal((await pub()).some((plan) => plan.id === 'studio'), false)
  assert.equal((await ask()).status, 404)
  assert.equal(await minPlan(), 'Growth')
  const store = await prisma.store.findUnique({ where: { username: 'techbazaar' } })
  const before = await prisma.subscription.findUnique({ where: { storeId: store.id } })
  const billing = async () => (await call('GET', '/api/vendor/billing', { token: tech })).data
  assert.equal((await billing()).plans.some((plan) => plan.id === 'studio'), false)
  await prisma.subscription.update({ where: { storeId: store.id }, data: { planId: 'studio', currentPeriodEnd: new Date(Date.now() + 1e6) } })
  assert.equal((await billing()).plans.some((plan) => plan.id === 'studio'), true)
  assert.equal((await billing()).effectivePlan.maxProducts, 50)
  // A new limit counts at once.
  await plans('/studio', 'PATCH', { maxProducts: 0 })
  assert.equal((await call('POST', '/api/vendor/products', { token: tech, body: { name: 'X', description: 'x', mrp: 2, price: 1, category: 'Headphones', images: ['https://example.com/a.png'], quantity: 1 } })).status, 403)
  await prisma.subscription.update({ where: { storeId: store.id }, data: { planId: before.planId, currentPeriodEnd: before.currentPeriodEnd } })
  assert.equal((await plans('/studio', 'DELETE')).status, 200)
  assert.deepEqual((await pub()).map((plan) => [plan.id, plan.sortOrder]), [['starter', 1], ['growth', 3], ['business', 4]])
})

test('admins switch integrations, choose their plans, and take access back', async () => {
  const save = (key, body, token = admin) => call('PUT', `/api/admin/integrations/${key}`, { token, body })
  const board = async () => (await call('GET', '/api/admin/integrations', { token: admin })).data
  const mine = async (token, key) => (await call('GET', '/api/vendor/integrations', { token })).data.integrations.find((row) => row.key === key)
  const inPlans = async (key) => (await call('GET', '/api/plans')).data.filter((plan) => plan.integrations.some((item) => item.key === key)).map((plan) => plan.id)
  const settings = (body) => call('PUT', '/api/vendor/integrations/whatsapp/settings', { token: happy, body })
  const chat = async () => (await call('GET', '/api/stores/happyshop')).data.chat.whatsapp

  assert.equal((await save('whatsapp', { enabled: false }, happy)).status, 403)
  assert.equal((await save('nope', { enabled: false })).status, 404)
  assert.equal((await save('cod', { enabled: false })).status, 400)
  assert.equal((await save('whatsapp', { enabled: 'no' })).status, 400)
  assert.equal((await save('whatsapp', { planIds: ['nope'] })).status, 400)
  assert.deepEqual(await inPlans('whatsapp'), ['growth', 'business'])

  await settings({ enabled: true, number: '+977 9800000000' })
  assert.ok(await chat())
  assert.equal((await board()).integrations.find((row) => row.key === 'whatsapp').stores, 1)
  assert.equal((await save('whatsapp', { enabled: false })).status, 200)
  assert.deepEqual([await chat(), await mine(happy, 'whatsapp'), await inPlans('whatsapp')], [null, undefined, []])
  assert.equal((await settings({ enabled: true, number: '+977 9800000000' })).status, 403)
  assert.equal((await call('POST', '/api/vendor/integrations/whatsapp/request', { token: tech })).status, 403)
  // What the store set up comes back.
  await save('whatsapp', { enabled: true })
  assert.equal((await chat()).number, '+977 9800000000')

  await save('whatsapp', { planIds: ['business'] })
  assert.equal(await chat(), null)
  assert.equal((await mine(happy, 'whatsapp')).minPlan.name, 'Business')

  // Given on top of the plan, and taken back.
  await call('POST', '/api/vendor/integrations/whatsapp/request', { token: happy })
  const { id } = (await board()).requests.find((row) => row.key === 'whatsapp')
  const review = (action) => call('PATCH', `/api/admin/integrations/${id}`, { token: admin, body: { action } })
  assert.equal((await review('revoke')).status, 404)
  await review('approve')
  assert.ok(await chat())
  assert.ok((await board()).grants.some((row) => row.id === id))
  assert.equal((await review('revoke')).status, 200)
  assert.deepEqual([await chat(), (await mine(happy, 'whatsapp')).requestStatus], [null, null])

  await save('whatsapp', { planIds: ['growth', 'business'] })
  await prisma.storeIntegration.deleteMany({ where: { id } })
})

test('WhatsApp and tawk.to show on the store page while they are on and the plan has them', async () => {
  const save = (key, body, token = happy) => call('PUT', `/api/vendor/integrations/${key}/settings`, { token, body })
  const chat = async () => (await call('GET', '/api/stores/happyshop')).data.chat
  assert.deepEqual(await chat(), { whatsapp: null, tawk: null })
  assert.equal((await save('whatsapp', { enabled: true, number: '+977 9800000000' }, tech)).status, 403, 'not in Starter')
  assert.equal((await save('smtp', { enabled: true })).status, 404)
  assert.equal((await save('whatsapp', { enabled: true })).status, 400)
  assert.equal((await save('whatsapp', { enabled: true, number: '9800000000' })).status, 400, 'no country code')
  assert.equal((await save('whatsapp', { enabled: true, number: '+977 9800000000', message: 'Hello' })).status, 200)
  assert.equal((await save('tawk', { enabled: true, code: '<script src="https://evil.example/x.js"></script>' })).status, 400)
  const ids = '64b7f0a1cc26a871b0290000/1h5abcde0'
  const embed = `<script>s1.src='https://embed.tawk.to/${ids}';</script>`
  assert.equal((await save('tawk', { enabled: true, code: embed })).data.code, `https://tawk.to/chat/${ids}`)
  assert.deepEqual(await chat(), {
    whatsapp: { number: '+977 9800000000', message: 'Hello' },
    tawk: { propertyId: ids.split('/')[0], widgetId: ids.split('/')[1] },
  })
  const { integrations } = (await call('GET', '/api/vendor/integrations', { token: happy })).data
  assert.deepEqual(integrations.filter((row) => row.enabled).map((row) => row.key), ['whatsapp', 'tawk', 'cod'])

  await save('tawk', { enabled: false, code: embed })
  assert.equal((await chat()).tawk, null)
  const { id } = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  const { currentPeriodEnd } = await prisma.subscription.findUnique({ where: { storeId: id } })
  await prisma.subscription.update({ where: { storeId: id }, data: { currentPeriodEnd: new Date(0) } })
  assert.equal((await chat()).whatsapp, null, 'the plan ended')
  await prisma.subscription.update({ where: { storeId: id }, data: { currentPeriodEnd } })
  assert.equal((await chat()).whatsapp.message, 'Hello')
  await prisma.storeIntegration.deleteMany({ where: { storeId: id } })
})

test('each store keeps its own SMTP settings and a lapsed plan loses SMTP unless it was granted', async () => {
  const techCatalog = (await call('GET', '/api/vendor/integrations', { token: tech })).data
  if (!techCatalog.integrations.find((row) => row.key === 'smtp').allowed) {
    await call('POST', '/api/vendor/integrations/smtp/request', { token: tech })
    const request = (await call('GET', '/api/admin/integrations', { token: admin })).data.requests.find((row) => row.key === 'smtp' && row.store.username === 'techbazaar')
    await call('PATCH', `/api/admin/integrations/${request.id}`, { token: admin, body: { action: 'approve' } })
  }
  const saved = await call('PUT', '/api/vendor/integrations/smtp', { token: happy, body: smtpBody })
  assert.equal(saved.status, 200)
  await call('PUT', '/api/vendor/integrations/smtp', { token: tech, body: smtpBody })
  const happySmtp = (await call('GET', '/api/vendor/integrations/smtp', { token: happy })).data
  const techSmtp = (await call('GET', '/api/vendor/integrations/smtp', { token: tech })).data
  assert.equal(happySmtp.host, 'smtp.example.com')
  assert.equal(techSmtp.fromName, 'Happy Shop')
  assert.equal(happySmtp.hasPassword, true)
  assert.equal((await call('GET', '/api/vendor/integrations/smtp', { token: tech })).data.passwordEnc, undefined)

  await call('PUT', '/api/vendor/integrations/smtp', {
    token: happy,
    body: { ...smtpBody, fromName: 'Other shop', password: '' },
  })
  assert.equal((await call('GET', '/api/vendor/integrations/smtp', { token: happy })).data.fromName, 'Other shop')
  assert.equal((await call('GET', '/api/vendor/integrations/smtp', { token: tech })).data.fromName, 'Happy Shop')
  assert.equal((await prisma.storeSmtp.findUnique({ where: { storeId: (await prisma.store.findUnique({ where: { username: 'happyshop' } })).id } })).passwordEnc.length > 0, true)

  const store = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  const previous = await prisma.subscription.findUnique({ where: { storeId: store.id } })
  await prisma.subscription.update({
    where: { storeId: store.id },
    data: { currentPeriodEnd: new Date(Date.now() - 1000) },
  })
  assert.equal((await call('GET', '/api/vendor/integrations/smtp', { token: happy })).status, 403)
  const catalog = (await call('GET', '/api/vendor/integrations', { token: happy })).data
  assert.equal(catalog.integrations.find((row) => row.key === 'smtp').allowed, false)

  await prisma.subscription.update({
    where: { storeId: store.id },
    data: { currentPeriodEnd: previous.currentPeriodEnd },
  })
  assert.equal((await call('GET', '/api/vendor/integrations/smtp', { token: happy })).status, 200)
})

test('the storefront offer banner is public, and only an admin can change its text and page', async () => {
  const shown = await call('GET', '/api/banner')
  assert.equal(shown.status, 200)
  assert.equal(shown.data.enabled, true)
  assert.equal(shown.data.text, 'Get 20% OFF on Your First Order!')
  assert.equal(shown.data.href, '/shop')

  assert.equal((await call('PUT', '/api/admin/banner', { token: happy, body: { text: 'Sale', href: '/cart' } })).status, 403)
  assert.equal((await call('PUT', '/api/admin/banner', { body: { text: 'Sale', href: '/cart' } })).status, 401)

  const saved = await call('PUT', '/api/admin/banner', {
    token: admin,
    body: { enabled: true, text: ' Free shipping this week ', href: '/cart' },
  })
  assert.equal(saved.status, 200)
  assert.deepEqual(
    { enabled: saved.data.enabled, text: saved.data.text, href: saved.data.href },
    { enabled: true, text: 'Free shipping this week', href: '/cart' },
  )
  assert.equal((await call('GET', '/api/banner')).data.text, 'Free shipping this week')
  assert.equal((await call('GET', '/api/banner')).data.href, '/cart')

  assert.equal((await call('PUT', '/api/admin/banner', { token: admin, body: { enabled: true, text: 'Sale', href: 'https://evil.example' } })).status, 400)
  assert.equal((await call('PUT', '/api/admin/banner', { token: admin, body: { enabled: true, text: 'Sale', href: '//evil.example' } })).status, 400)
  assert.equal((await call('PUT', '/api/admin/banner', { token: admin, body: { enabled: true, text: '', href: '/shop' } })).status, 400)

  const hidden = await call('PUT', '/api/admin/banner', {
    token: admin,
    body: { enabled: false, text: 'Get 20% OFF on Your First Order!', href: '/shop' },
  })
  assert.equal(hidden.data.enabled, false)
  assert.equal((await call('GET', '/api/banner')).data.enabled, false)

  await call('PUT', '/api/admin/banner', {
    token: admin,
    body: { enabled: true, text: 'Get 20% OFF on Your First Order!', href: '/shop' },
  })
})

test('admins fill in the contact details, and the homepage newsletter keeps each address once', async () => {
  const save = (body, token = admin) => call('PUT', '/api/admin/contact', { token, body })
  assert.equal((await save({ email: 'a@example.com' }, happy)).status, 403)
  assert.equal((await save({ email: 'nope' })).status, 400)
  assert.equal((await save({ facebook: 'javascript:alert(1)' })).status, 400)
  assert.equal((await save({ email: 'help@example.com', phone: '+977 9800000000', facebook: 'https://facebook.com/x' })).status, 200)
  const shown = (await call('GET', '/api/contact')).data
  assert.deepEqual([shown.email, shown.phone, shown.address, shown.facebook], ['help@example.com', '+977 9800000000', '', 'https://facebook.com/x'])
  await save({})
  assert.equal((await call('GET', '/api/contact')).data.email, '')

  const join = (email) => call('POST', '/api/newsletter', { body: { email } })
  assert.equal((await join('x')).status, 400)
  await join('reader@example.com')
  assert.equal((await join('Reader@Example.com')).status, 201)
  assert.equal((await call('GET', '/api/admin/newsletter', { token: happy })).status, 403)
  assert.equal((await call('GET', '/api/admin/newsletter', { token: admin })).data.filter((row) => row.email === 'reader@example.com').length, 1)
  await prisma.newsletterSubscriber.deleteMany()
})

test('the sitemap lists only what shoppers can open', async () => {
  await prisma.product.update({ where: { id: headphones.id }, data: { published: false } })
  const { stores, products } = (await call('GET', '/api/sitemap')).data
  const names = stores.map((store) => store.username)
  assert.ok(names.includes('happyshop') && !names.includes('pending-gadgets'))
  assert.ok(products.some(({ id }) => id === lamp.id) && !products.some(({ id }) => id === headphones.id))
  await prisma.product.update({ where: { id: headphones.id }, data: { published: true } })
})

test('colors and sizes: each option has its own images and stock, and quantity is the sum', async () => {
  const save = (method, path, body, token = happy) => call(method, `/api/vendor/${path}`, { token, body })
  const red = { name: 'Red', hex: '#FF0000', images: ['/uploads/red-1.png', '/uploads/red-2.png'] }
  const blue = { name: 'Blue', hex: '#0000ff', images: ['/uploads/blue-1.png'] }
  const shirt = (over = {}) => save('POST', 'products', product({ name: 'Shirt', category: 'Clothing', quantity: undefined, ...over }))

  assert.deepEqual((await call('GET', '/api/categories')).data.find((c) => c.name === 'Clothing').sizes, ['XS', 'S', 'M', 'L', 'XL', 'XXL'])
  assert.equal((await shirt({ sizes: ['42'] })).status, 400, 'a shoe size')
  assert.equal((await shirt({ category: 'Others', sizes: ['M'] })).status, 400, 'a category without sizes')
  assert.equal((await shirt({ colors: [{ ...red, hex: 'red' }] })).status, 400)
  assert.equal((await shirt({ colors: [red, { ...blue, name: 'RED' }] })).status, 400)
  assert.equal((await shirt({ colors: [{ ...red, images: ['javascript:alert(1)'] }] })).status, 400)
  assert.equal((await shirt({ sizes: ['M'], stock: [{ size: 'L', quantity: 1 }] })).status, 409)

  const { status, data: made } = await shirt({
    colors: [red, blue], sizes: ['L', 'M'], details: { brand: ' Yeti ', material: 'Cotton', weight: '', other: 'x' },
    stock: [{ color: 'Red', size: 'M', quantity: 2 }, { color: 'red', size: 'L', quantity: 1 }, { color: 'Blue', size: 'M', quantity: 4 }],
  })
  assert.equal(status, 201)
  assert.deepEqual([made.quantity, made.sizes, made.variants.length], [7, ['M', 'L'], 4])
  assert.deepEqual(made.details, { brand: 'Yeti', material: 'Cotton' })
  assert.deepEqual(made.images, ['/uploads/red-1.png'], 'borrows a color image for lists')

  const shown = (await call('GET', `/api/products/${made.id}`)).data
  assert.deepEqual(shown.colors.map((c) => [c.name, c.images.length]), [['Red', 2], ['Blue', 1]])
  assert.deepEqual([shown.details.brand, shown.variants.length, shown.quantity], ['Yeti', 4, 7])

  // Cart and checkout keep the choice.
  const pick = (from, color, size) => from.variants.find((v) => v.size === size && v.colorId === from.colors.find((c) => c.name === color).id)
  const [redM, blueM, blueL] = [pick(made, 'Red', 'M'), pick(made, 'Blue', 'M'), pick(made, 'Blue', 'L')]
  const quote = async (cart) => (await call('POST', '/api/cart/quote', { body: { cart } })).data
  const issue = async (key, n = 1) => (await quote({ [key]: n })).items[0].issue
  assert.equal(await issue(made.id), 'choose_options')
  assert.equal(await issue(`${made.id}:gone`), 'unavailable')
  assert.equal(await issue(`${made.id}:${blueL.id}`), 'out_of_stock')
  assert.equal(await issue(`${made.id}:${redM.id}`, 3), 'insufficient_stock')
  assert.deepEqual((await quote({ [`${made.id}:${redM.id}:x`]: 1 })).items, [])
  const cart = { [`${made.id}:${redM.id}`]: 2, [`${made.id}:${blueM.id}`]: 1, [lamp.id]: 1 }
  await prisma.product.update({ where: { id: lamp.id }, data: { quantity: 5 } })
  const both = await quote(cart)
  assert.deepEqual(both.cart, cart)
  assert.ok(both.canCheckout)
  const line = both.items.find((i) => i.key === `${made.id}:${redM.id}`)
  assert.deepEqual([line.id, line.variant.color, line.variant.size, line.variant.image, line.availableQuantity], [made.id, 'Red', 'M', '/uploads/red-1.png', 2])

  await setCart({ [made.id]: 1 })
  assert.match((await checkout()).data.error, /Choose a color or size/)
  const add = (body) => call('POST', '/api/cart/items', { token: customer, body: { productId: made.id, ...body } })
  await setCart({})
  assert.equal((await add({})).status, 400)
  assert.equal((await add({ variantId: redM.id, quantity: 3 })).status, 409)
  assert.equal((await add({ variantId: redM.id })).data.items[0].variant.size, 'M')

  await setCart(cart)
  const placed = await checkout({ expectedTotal: both.total })
  assert.equal(placed.status, 201)
  const [order] = placed.data.orders
  const chosen = order.orderItems.filter((i) => i.productId === made.id).map((i) => [i.color, i.size, i.quantity, i.image])
  assert.deepEqual(chosen.sort(), [['Blue', 'M', 1, '/uploads/blue-1.png'], ['Red', 'M', 2, '/uploads/red-1.png']])
  assert.equal(order.orderItems.find((i) => i.productId === lamp.id).color, null)

  const detail = async () => (await call('GET', `/api/vendor/inventory/${made.id}`, { token: happy })).data
  const consistent = async () => {
    const { product: now, movements } = await detail()
    if (now.variants.length) assert.equal(now.variants.reduce((n, v) => n + v.quantity, 0), now.quantity)
    let running = 0
    for (const m of [...movements].reverse()) assert.equal((running += m.change), m.quantityAfter)
    assert.equal(running, now.quantity)
    return now
  }
  assert.equal((await consistent()).quantity, 4)
  const { sales } = await detail()
  assert.deepEqual(sales.map((s) => s.variant).sort(), ['Blue / M', 'Red / M'])

  // Stock is adjusted per option. The plain count is refused.
  assert.equal((await save('PATCH', `inventory/${made.id}`, { adjust: 1 })).status, 400)
  assert.equal((await save('PATCH', `inventory/${made.id}`, { stock: [{ color: 'Red', size: 'M', adjust: -1 }] })).status, 409)
  assert.equal((await save('PATCH', `inventory/${made.id}`, { stock: [{ color: 'Red', size: 'M', adjust: 3 }] })).data.quantity, 7)
  assert.equal((await save('PATCH', `inventory/${made.id}`, { stock: [] }, tech)).status, 404)

  // Rename one color, remove the other: its variants and stock go, the renamed one's stay.
  const colors = [{ ...red, id: pick(made, 'Red', 'M').colorId, name: 'Crimson' }]
  const edited = (await save('PATCH', `products/${made.id}`, { colors })).data
  assert.deepEqual([edited.colors.map((c) => c.name), edited.quantity, edited.variants.length], [['Crimson'], 4, 2])
  assert.ok(edited.variants.some((v) => v.id === redM.id))
  await consistent()

  // Cancelling puts the kept option back, and leaves out the one that no longer exists.
  assert.equal((await call('PATCH', `/api/orders/${order.id}/cancel`, { token: customer })).status, 200)
  assert.equal((await consistent()).variants.find((v) => v.id === redM.id).quantity, 5)

  // Another category without those sizes needs new sizes.
  assert.equal((await save('PATCH', `products/${made.id}`, { category: 'Shoes' })).status, 400)
  const plain = (await save('PATCH', `products/${made.id}`, { category: 'Shoes', colors: [], sizes: [] })).data
  assert.deepEqual([plain.variants, plain.quantity], [[], 6])
  await consistent()
})

test('the last unit of a size is sold once, and options need the stock permission', async () => {
  const shoe = (await call('POST', '/api/vendor/products', {
    token: happy, body: product({ name: 'Shoe', category: 'Shoes', quantity: undefined, sizes: ['41', '42'], stock: [{ size: '41', quantity: 1 }, { size: '42', quantity: 9 }] }),
  })).data
  const key = `${shoe.id}:${shoe.variants.find((v) => v.size === '41').id}`
  const owner = await prisma.user.findUnique({ where: { email: 'happyshop@gocart.local' } })
  const other = await prisma.address.findFirst({ where: { userId: owner.id } })
  await setCart({ [key]: 1 })
  await setCart({ [key]: 1 }, happy)
  const race = await Promise.all([checkout(), checkout({ addressId: other.id }, happy)])
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409])
  assert.match(race.find((r) => r.status === 409).data.error, /Shoe \(41\) is out of stock/)
  assert.equal(await stock(shoe.id), 9)
  await setCart({}, happy)
  await setCart({})

  const staff = await login('staff@gocart.local', 'Staff123!')
  const { id } = await prisma.staffMember.findFirst({ where: { email: 'staff@gocart.local' } })
  const patch = (body) => call('PATCH', `/api/vendor/products/${shoe.id}`, { token: staff, body })
  await prisma.staffMember.update({ where: { id }, data: { permissions: ['products.read', 'products.write'] } })
  assert.equal((await patch({ sizes: ['41', '42', '43'] })).status, 200, 'an empty size moves no stock')
  assert.equal((await patch({ sizes: ['41'] })).status, 403)
  assert.equal((await patch({ stock: [{ size: '42', adjust: 1 }] })).status, 403)
  assert.equal(await stock(shoe.id), 9)
  await prisma.staffMember.update({ where: { id }, data: { permissions: ROLE_PERMISSIONS.ORDERS } })
})

test('staff can be invited without a role preset', async () => {
  const store = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  const invite = (body) => call('POST', '/api/vendor/staff', { token: happy, body: { email: 'custom@gocart.local', ...body } })
  assert.equal((await invite({})).status, 400, 'no role and no permissions')
  const { status, data } = await invite({ role: '', permissions: ['orders.write'] })
  assert.deepEqual([status, data.role, data.permissions, data.emailSent], [201, null, ['orders.read', 'orders.write'], false])
  const edit = async (body) => (await call('PATCH', `/api/vendor/staff/${data.id}`, { token: happy, body })).data
  assert.deepEqual([(await edit({ permissions: ['reviews.read'] })).role, (await edit({ role: 'SUPPORT' })).role], [null, 'SUPPORT'])
  assert.equal((await edit({ role: null, permissions: ['reviews.read'] })).role, null)
  await prisma.staffMember.deleteMany({ where: { storeId: store.id, email: 'custom@gocart.local' } })
})

test('analytics count real visits once a day, and hide sales from staff', async () => {
  const store = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  const get = async (token = happy, path = 'analytics') => (await call('GET', `/api/vendor/${path}`, { token })).data
  const visit = (visitorId, page, token) => call('POST', '/api/visits', { token, body: { visitorId, ...page } })
  const [ann, bob] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']

  const empty = await get()
  assert.deepEqual([empty.visitors, empty.productViews, empty.conversion, empty.trackedSince], [0, 0, null, null])
  assert.equal(empty.series.length, 30)

  assert.equal((await visit('ann', { storeId: store.id })).status, 400)
  assert.equal((await visit(ann, { storeId: 'none' })).status, 404)
  await Promise.all([1, 2, 3].map(() => visit(ann, { storeId: store.id })))
  await visit(ann, { productId: lamp.id })
  await visit(bob, { productId: lamp.id }, customer)
  await visit(bob, { productId: headphones.id }) // Tech Bazaar
  await visit('33333333-3333-4333-8333-333333333333', { storeId: store.id }, happy) // the owner
  const seen = await get()
  assert.deepEqual([seen.visitors, seen.productVisitors, seen.productViews], [2, 2, 2])
  assert.equal(seen.series.at(-1).visitors, 2)
  const placed = await prisma.order.count({ where: { storeId: store.id, status: { not: 'CANCELLED' } } })
  assert.deepEqual([seen.orders, seen.series.reduce((n, d) => n + d.orders, 0)], [placed, placed])
  assert.equal((await get(happy, 'dashboard')).traffic.visitors, 2)
  assert.equal((await get(happy, 'analytics?days=7')).series.length, 7)

  // Best sellers come with advanced reports, daily orders with sales reports.
  const subscription = await prisma.subscription.findUnique({ where: { storeId: store.id } })
  const plan = (planId) => prisma.subscription.update({ where: { storeId: store.id }, data: { planId } })
  assert.equal(seen.topProducts, null)
  await plan('business')
  const { topProducts } = await get()
  assert.ok(topProducts.length && topProducts[0].units >= topProducts.at(-1).units && topProducts[0].sales > 0)
  const staff = await login('staff@gocart.local', 'Staff123!')
  const limited = await get(staff)
  assert.deepEqual([limited.visitors, limited.topProducts[0].sales, limited.series.at(-1).sales], [2, null, null])
  await plan('starter')
  const starter = await get()
  assert.deepEqual([starter.visitors, starter.series.at(-1).orders, starter.topProducts], [2, null, null])
  await plan(subscription.planId)
})

test('a customer opens with their orders from this store only', async () => {
  const { id } = await prisma.user.findUnique({ where: { email: 'customer@gocart.local' } })
  const open = (token, who = id) => call('GET', `/api/vendor/customers/${who}`, { token })
  const { data } = await open(happy)
  const own = await prisma.order.findMany({ where: { userId: id, store: { username: 'happyshop' } }, select: { id: true } })
  assert.ok(data.contact.phone && data.recentOrders.length <= 5)
  assert.ok(data.recentOrders.every((order) => own.some((o) => o.id === order.id) && order.currency.code))
  const techOnly = await prisma.user.findUnique({ where: { email: 'techonly@gocart.local' } })
  assert.equal((await open(happy, techOnly.id)).status, 404)
  const techOrder = await prisma.order.findFirst({ where: { store: { username: 'techbazaar' } } })
  assert.equal((await call('GET', `/api/vendor/orders/${techOrder.id}`, { token: happy })).status, 404)
  const { data: order } = await call('GET', `/api/vendor/orders/${own[0].id}`, { token: happy })
  assert.ok(order.id === own[0].id && order.total >= 0 && order.address)
})

test('periods: presets, custom dates, and the days they are compared with', () => {
  const on = (query, today) => {
    const { label, days, previous } = parsePeriod(query, 'week', new Date(`${today}T00:00:00Z`))
    return [label.from, label.to, days, previous.label.from, previous.label.to]
  }
  // 2026-12-23 is a Wednesday.
  assert.deepEqual(on({}, '2026-12-23'), ['2026-12-21', '2026-12-23', 3, '2026-12-14', '2026-12-16'])
  assert.deepEqual(on({ range: 'week' }, '2026-12-27'), ['2026-12-21', '2026-12-27', 7, '2026-12-14', '2026-12-20'])
  assert.deepEqual(on({ range: 'week' }, '2026-12-28'), ['2026-12-28', '2026-12-28', 1, '2026-12-21', '2026-12-21'])
  assert.deepEqual(on({ range: '7d' }, '2026-12-23'), ['2026-12-17', '2026-12-23', 7, '2026-12-10', '2026-12-16'])
  assert.deepEqual(on({ range: 'month' }, '2026-03-31'), ['2026-03-01', '2026-03-31', 31, '2026-02-01', '2026-02-28'])
  assert.deepEqual(on({ range: 'month' }, '2027-01-05'), ['2027-01-01', '2027-01-05', 5, '2026-12-01', '2026-12-05'])
  assert.deepEqual(on({ from: '2026-02-27', to: '2026-03-01' }, '2026-12-23'), ['2026-02-27', '2026-03-01', 3, '2026-02-24', '2026-02-26'])
  assert.equal(on({ from: '2024-01-01', to: '2024-12-31' }, '2026-12-23')[2], 366)
  for (const query of [
    { from: '2026-03-02', to: '2026-03-01' }, { from: '2024-01-01', to: '2025-01-01' }, { from: '2026-03-01' }, { to: '2026-03-01' },
    { from: '2026-02-30', to: '2026-03-01' }, { from: 'x', to: 'y' }, { range: 'year' }, { range: 'toString' }, { days: '367' }, { days: '0' },
  ]) assert.throws(() => on(query, '2026-12-23'), { status: 400 }, JSON.stringify(query))
})

test('dashboards, reports, analytics and earnings follow the chosen dates', async () => {
  const store = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  const { id: userId } = await prisma.user.findUnique({ where: { email: 'customer@gocart.local' } })
  const place = (createdAt, total, over = {}) => prisma.order.create({
    data: {
      ...usdOrder, userId, addressId, storeId: store.id, paymentMethod: 'COD', total, subtotal: total, createdAt: new Date(createdAt),
      orderItems: { create: { productId: lamp.id, quantity: 1, price: total } }, ...over,
    },
  })
  const made = await Promise.all([
    place('2025-03-03T00:00:00Z', 10), place('2025-03-05T23:59:59.999Z', 20.5), // the first and last moment
    place('2025-03-04T12:00:00Z', 99, { status: 'CANCELLED' }),
    place('2025-03-04T12:00:00Z', 70, { currencyCode: 'EUR' }),
    place('2025-03-06T00:00:00Z', 40), place('2025-03-01T08:00:00Z', 5), // just after, and the period before
  ])
  await prisma.storeVisit.createMany({
    data: ['2025-03-02', '2025-03-04', '2025-03-06'].map((day) => ({ storeId: store.id, visitorId: `v-${day}`, day: new Date(day) })),
  })
  const subscription = await prisma.subscription.findUnique({ where: { storeId: store.id } })
  const plan = (planId) => prisma.subscription.update({ where: { storeId: store.id }, data: { planId } })
  const get = async (path, token = happy, query = '?from=2025-03-03&to=2025-03-05') => (await call('GET', `/api/${path}${query}`, { token })).data
  const staff = await login('staff@gocart.local', 'Staff123!')
  await plan('business')

  const expected = {
    from: '2025-03-03', to: '2025-03-05', sales: 3, revenue: 30.5, otherCurrencyOrders: 1,
    previous: { from: '2025-02-28', to: '2025-03-02', sales: 1, revenue: 5 },
  }
  const days = [['2025-03-03', 1, 10], ['2025-03-04', 1, 0], ['2025-03-05', 1, 20.5]]
  const rows = (series) => series.map(({ date, orders, sales }) => [date, orders, sales])

  const dashboard = await get('vendor/dashboard')
  assert.deepEqual([dashboard.period, dashboard.traffic.visitors], [expected, 1])
  assert.equal(dashboard.totalOrders, await prisma.order.count({ where: { storeId: store.id } }), 'totals stay all-time')
  const platform = await get('admin/dashboard', admin)
  assert.deepEqual([platform.period, rows(platform.series)], [expected, days])
  assert.equal(platform.orders, await prisma.order.count())
  const report = await get('vendor/reports')
  assert.deepEqual([report.revenue, report.days, rows(report.series), report.topProducts[0].units], [30.5, 3, days, 2])
  const analytics = await get('vendor/analytics')
  assert.deepEqual([analytics.visitors, analytics.orders, analytics.topProducts[0].units, rows(analytics.series)], [1, 3, 3, days])
  const earnings = await get('vendor/earnings')
  assert.deepEqual([earnings.total, earnings.orders.length], [30.5, 3])
  assert.ok((await get('vendor/earnings', happy, '')).orders.length > 3, 'everything without dates')

  const seen = (await get('vendor/dashboard', staff)).period
  assert.deepEqual([seen.sales, seen.revenue, seen.previous.revenue], [3, null, null])
  await plan('starter')
  const starter = await get('vendor/dashboard')
  assert.deepEqual([starter.period, starter.traffic.visitors], [null, 1])

  for (const path of ['vendor/dashboard', 'vendor/analytics', 'vendor/earnings', 'admin/dashboard']) {
    const token = path.startsWith('admin') ? admin : happy
    assert.equal((await call('GET', `/api/${path}?from=2025-03-05&to=2025-03-03`, { token })).status, 400, path)
  }
  await plan(subscription.planId)
  await prisma.storeVisit.deleteMany({ where: { visitorId: { startsWith: 'v-' } } })
  await prisma.order.deleteMany({ where: { id: { in: made.map(({ id }) => id) } } })
})

const hero = (props = {}) => ({ id: 'hero', type: 'hero', props: { heading: 'Hello', ...props } })
const templatesApi = (method, path = '', body) => call(method, `/api/admin/templates${path}`, { token: admin, body })
const site = (method, path = '', body, token = happy) => call(method, `/api/vendor/site${path}`, { token, body })
const publicPage = async (slug = 'happyshop') => (await call('GET', `/api/stores/${slug}`)).data.site?.page ?? null
const heroOf = (page) => page.sections.find((section) => section.type === 'hero').props

test('admins design templates: unknown sections, fields and images are refused', async () => {
  for (const token of [happy, customer]) assert.equal((await call('POST', '/api/admin/templates', { token, body: {} })).status, 403)
  const make = (sections, more) => templatesApi('POST', '', { name: 'Test page', page: { sections }, ...more })
  for (const sections of [
    [{ id: 'a', type: 'script', props: {} }], [{ id: 'a', type: 'toString', props: {} }], [hero(), hero()], 'x',
    [{ id: 'a', type: 'header' }, { id: 'b', type: 'header' }], [hero({ image: 'javascript:alert(1)' })],
    [hero({ style: 'huge' })], [hero({ heading: 'x'.repeat(121) })], [hero({ heading: { a: 1 } })],
  ]) assert.equal((await make(sections)).status, 400, JSON.stringify(sections).slice(0, 80))
  assert.equal((await make([hero()], { planIds: ['gold'] })).status, 400)

  const { status, data } = await make([hero({ extra: '<b>' })], { planIds: ['growth'] })
  assert.deepEqual([status, data.slug, data.isPublished, data.planIds, data.stores], [201, 'test-page', false, ['growth'], 0])
  assert.deepEqual(data.draft.sections[0].props, { image: '', heading: 'Hello', text: '', button: '', style: 'cover' })
  assert.equal((await make([hero()])).data.slug, 'test-page-2')

  // Vendors and the pricing page see it once it is published.
  const names = async () => (await call('GET', '/api/plans')).data.map((plan) => plan.templates.map((t) => t.name).join())
  assert.deepEqual(await names(), ['Studio', 'Playful,Loom,Stride,Blocks,Notch,Bloom,Market,Drop,Shelf,Frame,Story,Arena,Orbit,Volt,Diya,Haven,Bazaar,Studio', 'Playful,Loom,Stride,Blocks,Notch,Bloom,Market,Drop,Shelf,Frame,Story,Arena,Orbit,Volt,Diya,Haven,Bazaar,Studio'])
  assert.equal((await site('PUT', '/template', { templateId: data.id })).status, 403)
  assert.equal((await templatesApi('POST', `/${data.id}/publish`)).data.isPublished, true)
  assert.equal((await templatesApi('POST', `/${data.id}/publish`)).status, 409)
  assert.deepEqual(await names(), ['Studio', 'Playful,Loom,Stride,Blocks,Notch,Bloom,Market,Drop,Shelf,Frame,Story,Arena,Orbit,Volt,Diya,Haven,Bazaar,Studio,Test page', 'Playful,Loom,Stride,Blocks,Notch,Bloom,Market,Drop,Shelf,Frame,Story,Arena,Orbit,Volt,Diya,Haven,Bazaar,Studio'])
  assert.deepEqual((await templatesApi('PATCH', `/${data.id}`, { planIds: ['starter'] })).data.planIds, ['starter'])
  assert.deepEqual((await call('GET', '/api/vendor/billing', { token: happy })).data.plans[0].templates.map((t) => t.name), ['Studio', 'Test page'])

  const { templates } = (await templatesApi('GET')).data
  for (const { id } of templates.filter((t) => t.name === 'Test page')) assert.equal((await templatesApi('DELETE', `/${id}`)).status, 200)
})

test('a store page: plan gating, hidden drafts, publish log and revert', async () => {
  const other = async (name, planIds) => {
    const { data } = await templatesApi('POST', '', { name, page: { sections: [{ id: 'header', type: 'header' }] }, planIds })
    await templatesApi('POST', `/${data.id}/publish`)
    return data.id
  }
  const [plain, large] = [await other('Plain', ['starter', 'growth']), await other('Large', ['business'])]
  const template = (await templatesApi('POST', '', { name: 'Landing', page: { sections: [hero(), { id: 'products', type: 'products' }] }, planIds: ['growth'] })).data
  await templatesApi('POST', `/${template.id}/publish`)
  const start = (await site('GET')).data
  assert.deepEqual([start.name, start.draft, start.live, start.versions, start.publishAsk], ['Template', null, null, [], null])
  assert.equal((await site('PUT', '/name', { name: 'Summer look' })).data.name, 'Summer look')
  assert.equal((await site('PUT', '/name', { name: '' })).status, 400)
  assert.deepEqual(start.templates.map((t) => [t.name, t.allowed]), [...['Playful', 'Loom', 'Stride', 'Blocks', 'Notch', 'Bloom', 'Market', 'Drop', 'Shelf', 'Frame', 'Story', 'Arena', 'Orbit', 'Volt', 'Diya', 'Haven', 'Bazaar', 'Studio'].map((name) => [name, true]), ['Plain', true], ['Large', false], ['Landing', true]])
  assert.deepEqual(start.templates.find((t) => t.name === 'Large').plans.map((p) => p.name), ['Business'])
  assert.equal(await publicPage(), null)

  assert.equal((await site('PUT', '/template', { templateId: large })).status, 403)
  assert.equal((await site('PUT', '/template', { templateId: 'playful' }, tech)).status, 403, 'Starter')
  assert.equal((await site('PUT', '/template', { templateId: 'none' })).status, 403)
  assert.equal((await site('POST', '/publish')).status, 409, 'nothing chosen')
  assert.equal((await site('PUT', '/template', { templateId: template.id })).data.draft.changed, true)

  // Only text and images.
  const save = (fields, templateId = template.id) => site('PUT', '/draft', { templateId, content: { hero: fields } })
  for (const fields of [{ style: 'split' }, { nope: 'x' }, { image: '/etc/passwd' }, { heading: '<script>x</script>' }, 'x']) assert.equal((await save(fields)).status, 400, JSON.stringify(fields))
  assert.equal((await save({ heading: 'x' }, plain)).status, 409, 'another template')
  const image = async (blue) => (await upload(await picture(40, 20, { r: 0, g: 0, b: blue, alpha: 1 }))).data.url
  const [one, two] = [await image(10), await image(200)]
  assert.deepEqual((await save({ heading: 'First', image: one, text: '' })).data.draft.content, { hero: { heading: 'First', image: one } })
  assert.equal(await publicPage(), null, 'a draft is not public')

  const first = await site('POST', '/publish', { note: 'Opening' })
  assert.deepEqual([first.data.live.number, first.data.draft.changed], [1, false])
  assert.equal((await site('POST', '/publish')).status, 409, 'nothing new')
  assert.deepEqual([heroOf(await publicPage()).heading, heroOf(await publicPage()).image], ['First', one])

  await save({ heading: 'Second', image: two })
  assert.equal(heroOf(await publicPage()).heading, 'First')
  assert.equal((await fetchImage(one)).status, 200, 'version 1 still shows it')
  await site('POST', '/publish')
  assert.equal(heroOf(await publicPage()).heading, 'Second')

  // Back to version 1. The log grows, and the draft follows because it held nothing new.
  const back = (await site('POST', '/versions/1/revert')).data
  assert.deepEqual(back.versions.map((v) => [v.number, v.revertedFrom, v.canRevert, v.note]), [[3, 1, false, ''], [2, null, true, ''], [1, null, true, 'Opening']])
  assert.ok(back.versions.every((v) => v.templateName === 'Summer look' && v.publishedBy === 'Happy Shop Owner'))
  assert.deepEqual([heroOf(await publicPage()).heading, back.draft.content.hero.heading, back.draft.changed], ['First', 'First', false])
  assert.equal((await site('POST', '/versions/3/revert')).status, 409)
  assert.equal((await site('POST', '/versions/9/revert')).status, 404)
  assert.equal((await site('GET', '/versions/1', undefined, tech)).status, 404, 'another store')

  const down = await site('POST', '/unpublish')
  assert.equal(down.status, 200)
  assert.equal(down.data.live, null)
  assert.equal(await publicPage(), null)
  assert.equal(down.data.versions.length, 3)
  assert.ok(down.data.versions.every((v) => !v.live && v.canRevert))
  const again = await site('POST', '/versions/2/revert')
  assert.equal(again.data.live.number, 4)
  assert.equal(heroOf(await publicPage()).heading, 'Second')
  assert.equal((await site('POST', '/unpublish')).status, 200)
  assert.equal((await site('POST', '/versions/2/revert')).status, 200)
  assert.equal(heroOf(await publicPage()).heading, 'Second')
  await save({ heading: 'Unpublished' })
  assert.equal((await site('POST', '/versions/2/revert')).data.draft.content.hero.heading, 'Unpublished', 'kept')
  assert.equal(heroOf((await site('GET', '/versions/1')).data.page).heading, 'First')

  // A new template version waits for the vendor, and keeps what they wrote.
  await templatesApi('PATCH', `/${template.id}`, { page: { sections: [{ id: 'header', type: 'header' }, hero({ text: 'New intro' })] } })
  assert.equal((await site('GET')).data.draft.updateAvailable, false, 'only a draft of the admin')
  await templatesApi('POST', `/${template.id}/publish`)
  assert.equal((await site('GET')).data.draft.updateAvailable, true)
  assert.equal((await publicPage()).sections.length, 2)
  assert.equal((await publicPage()).sections[1].type, 'products')
  const { draft } = (await site('POST', '/draft/update')).data
  assert.deepEqual([draft.updateAvailable, draft.page.sections[0].type, draft.content.hero.heading], [false, 'header', 'Unpublished'])

  // Switching keeps the work, and losing the plan or the template keeps the live page.
  await site('PUT', '/template', { templateId: plain })
  assert.equal((await site('PUT', '/template', { templateId: template.id })).data.draft.content.hero.heading, 'Unpublished')
  assert.equal((await templatesApi('DELETE', `/${template.id}`)).status, 409)
  await templatesApi('POST', `/${template.id}/unpublish`)
  const lost = (await site('GET')).data
  assert.deepEqual([lost.live.allowed, lost.draft.allowed, lost.templates.at(-1).available], [false, false, false])
  assert.equal(heroOf(await publicPage()).heading, 'Second')
  assert.equal((await site('POST', '/publish')).status, 403)
  assert.equal((await site('POST', '/versions/1/revert')).status, 200, 'the same template as the live one')

  await templatesApi('POST', `/${template.id}/publish`)
  const store = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  const lapse = (days) => prisma.subscription.update({ where: { storeId: store.id }, data: { currentPeriodEnd: new Date(Date.now() + days * DAY) } })
  await site('PUT', '/template', { templateId: plain })
  await site('POST', '/publish')
  await lapse(-1)
  assert.equal((await site('POST', '/versions/1/revert')).status, 403, 'live is Plain now')
  assert.equal((await publicPage()).sections[0].type, 'header')
  await lapse(30)

  // Two publishes at once make one version each, or one of them has nothing to publish.
  await site('PUT', '/draft', { templateId: plain, content: { header: { tagline: 'Hi' } } })
  const both = await Promise.all([site('POST', '/publish'), site('POST', '/publish')])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409])

  await prisma.store.update({ where: { id: store.id }, data: { templateId: null, siteLiveNumber: null } })
  await prisma.storeSitePublishAsk.deleteMany({ where: { storeId: store.id } })
  await prisma.storeSiteVersion.deleteMany({ where: { storeId: store.id } })
  await prisma.storeSiteDraft.deleteMany({ where: { storeId: store.id } })
  for (const id of [template.id, plain, large]) assert.equal((await templatesApi('DELETE', `/${id}`)).status, 200)
})

test('the Playful template: its own sections, links, and newsletter sign-ups', async () => {
  const make = (page) => templatesApi('POST', '', { name: 'Themed', page })
  const footer = (props) => ({ theme: 'playful', sections: [{ id: 'end', type: 'play-footer', props }] })
  assert.equal((await make({ theme: 'neon', sections: [] })).status, 400)
  assert.equal((await make({ theme: 'playful', sections: [hero()] })).status, 400, 'a standard section')
  assert.equal((await make({ sections: footer({}).sections })).status, 400, 'no theme')
  for (const instagram of ['javascript:alert(1)', 'http://instagram.com/a', 'instagram']) assert.equal((await make(footer({ instagram }))).status, 400, instagram)
  const made = await make(footer({ instagram: 'https://instagram.com/a' }))
  assert.deepEqual([made.status, made.data.draft.theme], [201, 'playful'])
  assert.equal((await templatesApi('DELETE', `/${made.data.id}`)).status, 200)

  assert.equal((await site('PUT', '/template', { templateId: 'playful' }, tech)).status, 403, 'Starter')
  assert.equal((await site('PUT', '/template', { templateId: 'playful' })).status, 200)
  // Publishing needs favorites, and they must be this store's own.
  const products = async (slug) => (await call('GET', `/api/stores/${slug}`)).data.products.map((product) => product.id)
  const [own, others] = [await products('happyshop'), await products('techbazaar')]
  const pick = (ids) => site('PUT', '/draft', { templateId: 'playful', content: { 'play-hero': { heading: 'Light *up*' }, 'play-products': { products: ids } } })
  for (const bad of ['x', [{ a: 1 }], ['../x'], Array.from({ length: 9 }, (_, n) => `p${n}`)]) assert.equal((await pick(bad)).status, 400, JSON.stringify(bad))
  assert.deepEqual((await pick([])).data.draft.content, { 'play-hero': { heading: 'Light *up*' } })
  assert.equal((await site('POST', '/publish')).status, 400, 'none')
  await pick([others[0]])
  assert.equal((await site('POST', '/publish')).status, 400, 'of another store')
  assert.deepEqual((await pick([own[1], own[0], own[1]])).data.draft.content['play-products'].products, [own[1], own[0]])
  assert.equal((await site('POST', '/publish')).status, 200)
  const page = await publicPage()
  assert.deepEqual([page.theme, page.sections.find((s) => s.type === 'play-hero').props.heading], ['playful', 'Light *up*'])
  assert.deepEqual(page.sections.find((s) => s.type === 'play-products').props.products, [own[1], own[0]])

  const subscribe = (email, slug = 'happyshop') => call('POST', `/api/stores/${slug}/subscribe`, { body: { email } })
  assert.equal((await subscribe('nope')).status, 400)
  assert.equal((await subscribe('a@example.com', 'no-store')).status, 404)
  assert.equal((await subscribe('Fan@Example.com')).status, 201)
  assert.equal((await subscribe('fan@example.com')).status, 201, 'twice')
  assert.deepEqual((await site('GET', '/subscribers')).data.map((row) => row.email), ['fan@example.com'])
  assert.deepEqual((await site('GET', '/subscribers', undefined, tech)).data, [], 'another store')

  const store = await prisma.store.update({ where: { username: 'happyshop' }, data: { templateId: null, siteLiveNumber: null } })
  await prisma.storeSitePublishAsk.deleteMany({ where: { storeId: store.id } })
  for (const table of ['storeSiteVersion', 'storeSiteDraft', 'storeSubscriber']) await prisma[table].deleteMany({ where: { storeId: store.id } })
})

test('the Loom template: vendors choose the color, and it needs favorites like Playful', async () => {
  const mixed = { theme: 'loom', sections: [{ id: 'a', type: 'play-nav' }] }
  assert.equal((await templatesApi('POST', '', { name: 'Mixed', page: mixed })).status, 400, 'a section of another theme')
  assert.equal((await site('PUT', '/template', { templateId: 'loom' }, tech)).status, 403, 'Starter')
  const chosen = await site('PUT', '/template', { templateId: 'loom' })
  assert.deepEqual([chosen.status, chosen.data.draft.page.theme, chosen.data.draft.page.sections[0].props.color], [200, 'loom', 'pine'])

  const save = (color, products = []) => site('PUT', '/draft', { templateId: 'loom', content: { 'loom-nav': { color }, 'loom-products': { products } } })
  assert.equal((await save('neon')).status, 400)
  assert.deepEqual((await save('pine')).data.draft.content, {}, 'the same as the template')
  assert.deepEqual((await save('plum')).data.draft.content, { 'loom-nav': { color: 'plum' } })
  assert.equal((await site('POST', '/publish')).status, 400, 'no favorites')
  assert.equal((await save('plum', [lamp.id])).status, 200)
  assert.equal((await site('POST', '/publish')).status, 200)
  const page = await publicPage()
  assert.deepEqual([page.theme, page.sections[0].props.color], ['loom', 'plum'])

  const store = await prisma.store.update({ where: { username: 'happyshop' }, data: { templateId: null, siteLiveNumber: null } })
  await prisma.storeSitePublishAsk.deleteMany({ where: { storeId: store.id } })
  for (const table of ['storeSiteVersion', 'storeSiteDraft']) await prisma[table].deleteMany({ where: { storeId: store.id } })
})

test('the templates of shop-blocks: complete without favorites, with their own sections only', async () => {
  const before = await prisma.template.count()
  for (const id of Object.keys(SHOP_THEMES)) {
    const mixed = { theme: id, sections: [{ id: 'a', type: 'loom-nav' }] }
    assert.equal((await templatesApi('POST', '', { name: 'Mixed', page: mixed })).status, 400, 'a section of another theme')
    assert.equal((await site('PUT', '/template', { templateId: id }, tech)).status, 403, 'Starter')
    const chosen = await site('PUT', '/template', { templateId: id })
    assert.deepEqual([chosen.status, chosen.data.draft.page.theme], [200, id])
    const save = (section, fields) => site('PUT', '/draft', { templateId: id, content: { [`${id}-${section}`]: fields } })
    assert.equal((await save('hero', { heading: 'x'.repeat(61) })).status, 400, id)
    assert.equal((await save('hero', { heading: 'Made *here*' })).status, 200, id)
    // Without a product of its own the page shows the best ones.
    assert.equal((await site('POST', '/publish')).status, 200, id)
    const page = await publicPage()
    assert.deepEqual([page.theme, page.sections[0].type, page.sections.find((s) => s.type === `${id}-hero`).props.heading], [id, `${id}-nav`, 'Made *here*'])
    assert.ok(page.sections.at(-1).type === `${id}-footer`)
  }
  assert.equal(await prisma.template.count(), before)
  const store = await prisma.store.update({ where: { username: 'happyshop' }, data: { templateId: null, siteLiveNumber: null } })
  await prisma.storeSitePublishAsk.deleteMany({ where: { storeId: store.id } })
  for (const table of ['storeSiteVersion', 'storeSiteDraft']) await prisma[table].deleteMany({ where: { storeId: store.id } })
})
