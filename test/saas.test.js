import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { call, login, prisma, stop } from './setup.js'
import { PERMISSIONS, ROLE_PERMISSIONS } from '../src/lib/staff.js'
import vendorRouter from '../src/routes/vendor.js'
import { hashPassword } from '../src/lib/auth.js'
import { priceLines, priceProduct } from '../src/lib/pricing.js'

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
  for (const url of ['dashboard', 'stores', 'customers', 'products', 'categories', 'currencies', 'orders', 'reviews', 'subscriptions', 'offers', 'coupons', 'smtp', 'integrations', 'banner']) {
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
  'GET /products': ['products.read'],
  'POST /products': ['products.write'],
  'PATCH /products/:id': ['products.write'],
  'DELETE /products/:id': ['products.write'],
  'GET /inventory': ['inventory.read'],
  'GET /inventory/:id': ['inventory.read'],
  'PATCH /inventory/:id': ['inventory.write'],
  'GET /orders': ['orders.read', 'shipping.write'],
  'PATCH /orders/:id/status': ['orders.write', 'shipping.write'],
  'GET /customers': ['customers.read'],
  'GET /reviews': ['reviews.read'],
  'PATCH /reviews/:id': ['reviews.reply'],
  'GET /earnings': null,
  'GET /offers': null,
  'POST /offers': null,
  'PATCH /offers/:id': null,
  'DELETE /offers/:id': null,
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
  'GET /integrations': null,
  'GET /integrations/smtp': null,
  'PUT /integrations/smtp': null,
  'POST /integrations/smtp/test': null,
  'POST /integrations/:key/request': null,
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
  assert.deepEqual(Object.keys(orders[0]).sort(), ['address', 'createdAt', 'id', 'orderItems', 'status'])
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
  assert.deepEqual(growth.integrations.map((row) => row.key), ['smtp', 'stripe', 'cod'])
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
