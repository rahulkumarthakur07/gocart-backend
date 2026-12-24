import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { call, login, placeOrder, prisma, stop } from './setup.js'

let admin, vendor, staff, customer, ids
const as = (token) => (method, path, body) => call(method, `/api/admin${path}`, { token, body })
const users = (id, body, token = admin) => as(token)('PATCH', `/users/${id}`, body)

before(async () => {
  ;[admin, vendor, staff, customer] = await Promise.all([
    login('admin@gocart.local', 'Admin123!'), login('happyshop@gocart.local', 'Vendor123!'), login('staff@gocart.local', 'Staff123!'), login('customer@gocart.local', 'Customer123!'),
  ])
  ids = Object.fromEntries((await prisma.user.findMany()).map(({ email, id }) => [email.split('@')[0], id]))
})
after(stop)

test('the new admin routes are closed to everybody else', async () => {
  const routes = [
    ['GET', '/users'], ['PATCH', `/users/${ids.customer}`, { admin: true }], ['GET', '/orders/x'], ['POST', '/orders/x/cancel'], ['GET', '/returns'],
    ['DELETE', '/reviews/x'], ['POST', '/products/x/unpublish'], ['GET', '/newsletter'], ['DELETE', '/newsletter/x'], ['GET', '/activity'],
    ['PATCH', '/coupons/X', { discount: 100 }], ['POST', '/coupons', {}], ['DELETE', '/coupons/X'],
  ]
  for (const [method, path, body] of routes) {
    for (const [token, expected] of [[undefined, 401], [vendor, 403], [staff, 403], [customer, 403]]) {
      assert.equal((await as(token)(method, path, body)).status, expected, `${method} ${path}`)
    }
  }
  // Nor can anyone name themselves admin another way.
  await call('PATCH', '/api/auth/me', { token: customer, body: { name: 'Customer', role: 'ADMIN', isPlus: true, suspendedAt: null } })
  const me = await prisma.user.findUnique({ where: { id: ids.customer } })
  assert.deepEqual([me.role, me.isPlus], ['CUSTOMER', false])
})

test('admins find accounts and never see a password or a cart', async () => {
  const { data } = await as(admin)('GET', '/users?page=1&role=VENDOR&sort=name&dir=desc')
  assert.ok(data.total > 0 && data.items.every(({ role }) => role === 'VENDOR'))
  assert.ok(!/"(password|cart)":/.test(JSON.stringify(data)))
  assert.equal((await as(admin)('GET', '/users?page=1&role=STAFF')).data.items[0].staff.store.name.length > 0, true)
  assert.equal((await as(admin)('GET', '/users?page=1&q=customer@')).data.total, 1)
  assert.equal((await as(admin)('GET', '/users?page=1&status=suspended')).data.total, 0)
})

test('admin access is given and taken away, but nobody locks themselves out', async () => {
  assert.equal((await users(ids.admin, { admin: false })).status, 400)
  assert.equal((await users(ids.admin, { suspended: true })).status, 400)
  for (const body of [{ admin: 'true' }, { admin: 1 }, { suspended: null }]) assert.equal((await users(ids.customer, body)).status, 400)
  assert.equal((await users('nobody', { admin: true })).status, 404)

  assert.equal((await users(ids.happyshop, { admin: true })).data.role, 'ADMIN')
  assert.equal((await as(vendor)('GET', '/users')).status, 200)
  assert.equal((await call('GET', '/api/vendor/orders', { token: vendor })).status, 200, 'and still runs the store')
  assert.equal((await users(ids.happyshop, { suspended: true })).status, 409)
  // Two admins against each other: one of them wins.
  const both = await Promise.all([users(ids.happyshop, { admin: false }), users(ids.admin, { admin: false }, vendor)])
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 403])
  assert.equal(await prisma.user.count({ where: { role: 'ADMIN' } }), 1)
  await prisma.user.update({ where: { id: ids.admin }, data: { role: 'ADMIN' } })
  await prisma.user.update({ where: { id: ids.happyshop }, data: { role: 'VENDOR' } })
  assert.equal((await as(vendor)('GET', '/users')).status, 403)

  await prisma.user.update({ where: { id: ids.customer }, data: { emailVerified: false } })
  assert.equal((await users(ids.customer, { admin: true })).status, 409)
  await prisma.user.update({ where: { id: ids.customer }, data: { emailVerified: true } })
  // Approving the store of an admin leaves the admin an admin.
  const store = await prisma.store.findUnique({ where: { userId: ids.happyshop } })
  await users(ids.happyshop, { admin: true })
  await as(admin)('PATCH', `/stores/${store.id}/status`, { status: 'approved' })
  assert.equal((await prisma.user.findUnique({ where: { id: ids.happyshop } })).role, 'ADMIN')
  assert.equal((await users(ids.happyshop, { admin: false })).data.role, 'VENDOR')
})

test('a suspended account is out at once, and comes back', async () => {
  assert.equal((await users(ids.customer, { suspended: true })).status, 200)
  for (const path of ['/api/auth/me', '/api/orders', '/api/cart']) assert.equal((await call('GET', path, { token: customer })).status, 401, path)
  const again = await call('POST', '/api/auth/login', { body: { email: 'customer@gocart.local', password: 'Customer123!' } })
  assert.equal(again.status, 403)
  assert.ok(!again.data.token && /suspended/.test(again.data.error))
  // A wrong password does not tell that the account is suspended.
  assert.equal((await call('POST', '/api/auth/login', { body: { email: 'customer@gocart.local', password: 'nope' } })).status, 401)
  assert.equal((await users(ids.customer, { admin: true })).status, 409)
  await users(ids.customer, { suspended: false })
  assert.equal((await call('GET', '/api/auth/me', { token: customer })).status, 200)
})

test('Plus membership opens the coupons for members', async () => {
  await as(admin)('POST', '/coupons', { code: 'members', description: 'For members', discount: 15, forMember: true, expiresAt: new Date(Date.now() + 86_400_000) })
  const use = () => call('POST', '/api/coupons/validate', { token: customer, body: { code: 'members' } })
  assert.equal((await use()).status, 400)
  await users(ids.customer, { isPlus: true })
  assert.equal((await use()).status, 200)
  await users(ids.customer, { isPlus: false })
})

test('coupons are edited in place, with the checks of a new one', async () => {
  const coupon = (code, body) => as(admin)('PATCH', `/coupons/${code}`, body)
  await as(admin)('POST', '/coupons', { code: 'edit me', description: 'Before', discount: 10, expiresAt: new Date(Date.now() + 86_400_000) })
  const { status, data } = await coupon('EDIT%20ME', { description: 'After', discount: '25', isPublic: false, code: 'OTHER' })
  assert.equal(status, 200)
  assert.deepEqual([data.code, data.description, data.discount, data.isPublic], ['EDIT ME', 'After', 25, false])
  assert.ok(!(await call('GET', '/api/coupons')).data.some(({ code }) => code === 'EDIT ME'))
  for (const bad of [{ discount: 101 }, { discount: 0 }, { discount: 'x' }, { description: ' ' }, { expiresAt: 'soon' }, { forMember: 'yes' }]) assert.equal((await coupon('EDIT%20ME', bad)).status, 400, JSON.stringify(bad))
  assert.equal((await coupon('NONE', { discount: 5 })).status, 404)
  assert.equal((await as(admin)('POST', '/coupons', { code: 'Edit Me', description: 'x', discount: 5, expiresAt: new Date() })).status, 409)
  assert.equal((await as(admin)('DELETE', '/coupons/EDIT%20ME')).status, 200)
})

test('admins open, follow and cancel any order, and moderate reviews and products', async () => {
  const lamp = await prisma.product.findFirst({ where: { name: 'Modern table lamp' } })
  const { id: addressId } = await prisma.address.findFirst({ where: { userId: ids.customer } })
  await call('PUT', '/api/cart', { token: customer, body: { cart: { [lamp.id]: 1 } } })
  const [{ id }] = (await placeOrder(customer, { addressId })).data.orders
  const { data } = await as(admin)('GET', `/orders/${id}`)
  assert.deepEqual([data.orderItems.length, data.address.id, data.store.name.length > 0], [1, addressId, true])
  assert.ok(!/password/.test(JSON.stringify(data)))

  await prisma.orderReturn.create({ data: { orderId: id, reason: 'OTHER', items: { create: [{ orderItemId: data.orderItems[0].id, quantity: 1 }] } } })
  const returns = (await as(admin)('GET', '/returns?page=1&status=REQUESTED')).data
  assert.deepEqual([returns.total, returns.items[0].order.id, returns.items[0].order.store.name], [1, id, data.store.name])

  assert.equal((await as(admin)('POST', `/orders/${id}/cancel`)).data.status, 'CANCELLED')
  assert.equal((await as(admin)('POST', `/orders/${id}/cancel`)).status, 409)
  assert.equal((await prisma.product.findUnique({ where: { id: lamp.id } })).quantity, lamp.quantity, 'back in stock')

  const review = await prisma.rating.create({ data: { rating: 1, review: 'Spam', userId: ids.customer, orderId: id, productId: lamp.id } })
  assert.equal((await as(admin)('DELETE', `/reviews/${review.id}`)).status, 200)
  assert.equal((await as(admin)('DELETE', `/reviews/${review.id}`)).status, 404)
  assert.equal((await as(admin)('POST', `/products/${lamp.id}/unpublish`)).status, 200)
  assert.ok(!(await call('GET', '/api/products')).data.some((item) => item.id === lamp.id))
  await prisma.product.update({ where: { id: lamp.id }, data: { published: true } })

  await call('POST', '/api/newsletter', { body: { email: 'reader+a@example.com' } })
  assert.equal((await as(admin)('GET', '/newsletter?page=1&q=reader')).data.total, 1)
  assert.ok(Array.isArray((await as(admin)('GET', '/newsletter')).data), 'the old answer without ?page=')
  assert.equal((await as(admin)('DELETE', `/newsletter/${encodeURIComponent('reader+a@example.com')}`)).status, 200)
})

test('the activity log says who did what, and holds no secrets', async () => {
  const { data } = await as(admin)('GET', '/activity?page=1&pageSize=100')
  const done = new Set(data.items.map(({ action }) => action))
  for (const action of ['user.admin', 'user.suspended', 'user.plus', 'store.status', 'coupon.created', 'coupon.changed', 'coupon.deleted', 'order.cancelled', 'review.deleted', 'product.unpublished', 'newsletter.removed']) assert.ok(done.has(action), action)
  assert.equal((await as(admin)('GET', '/activity?page=1&action=order.cancelled')).data.total, 1)
  assert.ok(!/password|token/i.test(JSON.stringify(data.items)))
})
