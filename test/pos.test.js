import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { call, login, prisma, stop } from './setup.js'

let happy, customer, product

before(async () => {
  happy = await login('happyshop@gocart.local', 'Vendor123!')
  customer = await login('customer@gocart.local', 'Customer123!')
  product = await prisma.product.findFirstOrThrow({ where: { store: { username: 'happyshop' }, name: 'Smart home cleaner' } })
})

after(stop)

test('a shopper cannot open the counter', async () => {
  const listed = await call('GET', '/api/vendor/pos', { token: customer })
  assert.equal(listed.status, 403)
})

test('the counter sells a product, takes stock, and marks the order paid and delivered', async () => {
  const listed = await call('GET', '/api/vendor/pos', { token: happy })
  assert.equal(listed.status, 200)
  const row = listed.data.products.find((item) => item.id === product.id)
  assert.ok(row)
  const before = product.quantity

  const sold = await call('POST', '/api/vendor/pos', {
    token: happy,
    body: {
      name: 'Counter buyer',
      phone: '9800000000',
      items: [{ productId: product.id, quantity: 1 }],
      expectedTotal: row.price,
    },
  })
  assert.equal(sold.status, 201)
  assert.equal(sold.data.status, 'DELIVERED')
  assert.equal(sold.data.isPaid, true)
  assert.equal(sold.data.deliveryFee, 0)
  assert.equal(sold.data.total, row.price)
  assert.equal(sold.data.address.name, 'Counter buyer')

  const after = await prisma.product.findUniqueOrThrow({ where: { id: product.id } })
  assert.equal(after.quantity, before - 1)

  const stale = await call('POST', '/api/vendor/pos', {
    token: happy,
    body: {
      name: 'Counter buyer',
      phone: '9800000000',
      items: [{ productId: product.id, quantity: 1 }],
      expectedTotal: row.price + 1,
    },
  })
  assert.equal(stale.status, 409)
})

test('the counter can send a sale for delivery to a chosen location', async () => {
  const listed = await call('GET', '/api/vendor/pos', { token: happy })
  const row = listed.data.products.find((item) => item.id === product.id)
  const store = await prisma.store.findFirstOrThrow({ where: { username: 'happyshop' } })
  const fee = store.freeDeliveryFrom != null && row.price >= store.freeDeliveryFrom ? 0 : store.deliveryFee
  const before = (await prisma.product.findUniqueOrThrow({ where: { id: product.id } })).quantity

  const missing = await call('POST', '/api/vendor/pos', {
    token: happy,
    body: {
      name: 'Delivery buyer',
      phone: '9811111111',
      delivery: true,
      items: [{ productId: product.id, quantity: 1 }],
      expectedTotal: row.price + fee,
    },
  })
  assert.equal(missing.status, 400)

  const placed = await call('POST', '/api/vendor/pos', {
    token: happy,
    body: {
      name: 'Delivery buyer',
      phone: '9811111111',
      delivery: true,
      street: '12 Lake Road',
      city: 'Pokhara',
      state: 'Gandaki',
      zip: '33700',
      country: 'Nepal',
      items: [{ productId: product.id, quantity: 1 }],
      expectedTotal: row.price + fee,
    },
  })
  assert.equal(placed.status, 201)
  assert.equal(placed.data.status, 'ORDER_PLACED')
  assert.equal(placed.data.isPaid, false)
  assert.equal(placed.data.deliveryFee, fee)
  assert.equal(placed.data.total, row.price + fee)
  assert.equal(placed.data.address.street, '12 Lake Road')
  assert.equal(placed.data.address.city, 'Pokhara')

  const after = await prisma.product.findUniqueOrThrow({ where: { id: product.id } })
  assert.equal(after.quantity, before - 1)

  const locations = await call('GET', '/api/vendor/pos/locations?phone=9811111111', { token: happy })
  assert.equal(locations.status, 200)
  assert.ok(locations.data.some((item) => item.street === '12 Lake Road' && item.city === 'Pokhara'))

  const shopper = await call('GET', '/api/vendor/pos/locations?phone=9811111111', { token: customer })
  assert.equal(shopper.status, 403)
})
