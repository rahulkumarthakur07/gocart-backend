import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { call, login, prisma, stop } from './setup.js'
import { priceLines, priceProduct } from '../src/lib/pricing.js'

let admin, happy, tech, customer, addressId
let lamp, headphones

const DAY = 86_400_000
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString()
const product = (over = {}) => ({
  name: 'Test item', description: 'A test item', category: 'Others', mrp: 20, price: 10, quantity: 5, ...over,
})
const offer = (over = {}) => ({ name: 'Sale', type: 'PERCENT', value: 10, endsAt: inDays(5), ...over })
const setCart = (cart, token = customer) => call('PUT', '/api/cart', { token, body: { cart } })
const checkout = (body = {}, token = customer) =>
  call('POST', '/api/orders', { token, body: { addressId, paymentMethod: 'COD', ...body } })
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
  const item = { id: 'p', storeId: 's', price: 29 }
  const live = { storeId: 's', productId: null, isActive: true, startsAt: new Date(0), endsAt: new Date(Date.now() + DAY), maxUses: null, usedCount: 0 }
  const percent = { ...live, id: 'a', type: 'PERCENT', value: 20 }
  const fixed = { ...live, id: 'b', type: 'FIXED', value: 7 }
  assert.equal(priceProduct(item, [percent, fixed]).saleCents, 2200)
  assert.equal(priceProduct(item, [{ ...fixed, value: 50 }]).saleCents, 2900)
  assert.equal(priceProduct(item, [{ ...fixed, storeId: 'other' }]).saleCents, 2900)
  assert.equal(priceProduct(item, [{ ...fixed, maxUses: 1, usedCount: 1 }]).saleCents, 2900)
  assert.equal(priceProduct(item, [{ ...fixed, endsAt: new Date(0) }]).saleCents, 2900)
  assert.equal(priceLines([{ product: item, quantity: 2 }], [fixed], { discount: 10 }).totalCents, 3960)
  assert.equal(priceLines([{ product: item, quantity: 2 }], [fixed], { discount: 500 }).totalCents, 0)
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

test('vendors cannot reach another store', async () => {
  const techStore = await prisma.store.findUnique({ where: { username: 'techbazaar' } })
  const techOffer = await prisma.offer.findFirst({ where: { storeId: techStore.id } })
  const techOrder = await prisma.order.findFirst({ where: { storeId: techStore.id } })
  const attempts = [
    ['PATCH', `/api/vendor/products/${headphones.id}`, { price: 1 }],
    ['PATCH', `/api/vendor/inventory/${headphones.id}`, { quantity: 0 }],
    ['DELETE', `/api/vendor/products/${headphones.id}`],
    ['PATCH', `/api/vendor/offers/${techOffer.id}`, { value: 90 }],
    ['DELETE', `/api/vendor/offers/${techOffer.id}`],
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

test('admin routes need an admin, and the dashboard matches the database', async () => {
  for (const url of ['dashboard', 'stores', 'subscriptions', 'offers', 'coupons', 'smtp']) {
    assert.equal((await call('GET', `/api/admin/${url}`, { token: happy })).status, 403)
    assert.equal((await call('GET', `/api/admin/${url}`)).status, 401)
    assert.equal((await call('GET', `/api/admin/${url}`, { token: admin })).status, 200)
  }
  const { data } = await call('GET', '/api/admin/dashboard', { token: admin })
  const paid = await prisma.order.aggregate({ where: { status: { not: 'CANCELLED' } }, _sum: { total: true } })
  assert.equal(data.products, await prisma.product.count())
  assert.equal(data.orders, await prisma.order.count())
  assert.equal(data.revenue, paid._sum.total.toFixed(2))
})

test('store application: validate, reject, resubmit, approve', async () => {
  const body = { name: 'New', username: 'new-shop', description: 'd', email: 'n@example.com', contact: '1', address: 'a' }
  const apply = (over) => call('POST', '/api/stores', { token: customer, body: { ...body, ...over } })
  assert.equal((await apply({ username: 'bad slug' })).status, 400)
  assert.equal((await apply({ username: 'ME' })).status, 400)
  assert.equal((await apply({ username: 'happyshop' })).status, 409)
  const made = await apply({ username: 'New-Shop' })
  assert.deepEqual([made.status, made.data.username, made.data.status], [201, 'new-shop', 'pending'])
  assert.equal((await apply()).status, 409)
  assert.equal((await call('GET', '/api/vendor/products', { token: customer })).status, 403)
  const decide = (status) => call('PATCH', `/api/admin/stores/${made.data.id}/status`, { token: admin, body: { status } })
  await decide('rejected')
  assert.equal((await apply({ name: 'Better' })).data.status, 'pending')
  await decide('approved')
  assert.equal((await call('GET', '/api/stores/new-shop')).data.name, 'Better')
  assert.equal((await call('GET', '/api/vendor/billing', { token: customer })).data.plan.id, 'starter')
})

test('uploads accept real images from signed-in users only', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)])
  const send = (raw, token) => call('POST', '/api/uploads', { raw, token, type: 'image/png' })
  assert.equal((await send(png)).status, 401)
  assert.equal((await send(Buffer.from('<svg onload=alert(1)>'), customer)).status, 400)
  assert.equal((await send(Buffer.alloc(5 * 1024 * 1024), customer)).status, 413)
  const ok = await send(png, customer)
  assert.match(ok.data.url, /^\/uploads\/[\w-]+\.png$/)
  assert.equal((await call('GET', ok.data.url)).status, 200)
  const bad = await call('POST', '/api/vendor/products', { token: happy, body: product({ images: ['javascript:alert(1)'] }) })
  assert.equal(bad.status, 400)
})
