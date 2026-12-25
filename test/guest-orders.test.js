import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { startMailServer } from './mail-server.js'
import { startSmsServer } from './sms-server.js'
import { base, call, login, prisma, stop } from './setup.js'

const EMAIL = 'maya@example.com'
const place = { name: 'Maya Rai', phone: '+977 9800000001', street: 'Lakeside 6', city: 'Pokhara', state: 'Gandaki', zip: '33700', country: 'Nepal' }
let server, phones, happy, tech, admin, lamp, headphones, stores, vendorMails

const PHONE = '9800000001'
const sendCode = (cart, phone = PHONE, more) => call('POST', '/api/checkout/phone', { body: { phone, email: EMAIL, address: place, cart, ...more } })
const verify = (verificationId, code) => call('POST', '/api/checkout/phone/verify', { body: { verificationId, code } })
const order = (body) => call('POST', '/api/orders', { body: { email: EMAIL, address: place, paymentMethod: 'COD', ...body } })
async function confirm(cart, phone = PHONE) {
  const { status, data } = await sendCode(cart, phone)
  assert.equal(status, 201, JSON.stringify(data))
  const [{ to, code }] = phones.sms()
  assert.equal(to, phone)
  assert.equal((await verify(data.verificationId, code)).status, 200)
  return data.verificationId
}
async function buy(cart, { email = EMAIL, phone = PHONE, mails = new Set(Object.keys(cart).map((id) => id === headphones.id)).size + 1, ...body } = {}) {
  await prisma.rateLimit.deleteMany()
  const verificationId = await confirm(cart, phone)
  const { status, data } = await order({ verificationId, email, phone, cart, ...body })
  assert.equal(status, 201, JSON.stringify(data))
  return { ...data, verificationId, mails: await server.mails(mails) }
}
const keyed = async (method, path, key, body) => {
  const res = await fetch(`${base}/api/track/${path}`, { method, headers: { 'Content-Type': 'application/json', 'X-Order-Key': key ?? '' }, body: body && JSON.stringify(body) })
  return { status: res.status, headers: res.headers, data: await res.json().catch(() => null) }
}
const agreed = (quote) => quote.stores.map(({ id, total, currency }) => ({ storeId: id, total, currency: currency.code }))
const shop = (token, body) => call('PATCH', '/api/vendor/store', { token, body })
const move = (token, id, status, more) => call('PATCH', `/api/vendor/orders/${id}/status`, { token, body: { status, ...more } })
const orderAt = (purchase, username) => purchase.orders.find(({ store }) => store.username === username)

before(async () => {
  server = await startMailServer()
  phones = await startSmsServer()
  const settings = { enabled: true, host: '127.0.0.1', port: server.port, fromEmail: 'shop@example.com', username: '', passwordEnc: '' }
  await prisma.smtpSettings.upsert({ where: { id: 'default' }, create: settings, update: settings })
  ;[happy, tech, admin] = await Promise.all([login('happyshop@gocart.local', 'Vendor123!'), login('techbazaar@gocart.local', 'Vendor123!'), login('admin@gocart.local', 'Admin123!')])
  lamp = await prisma.product.findFirst({ where: { name: 'Modern table lamp' } })
  headphones = await prisma.product.findFirst({ where: { store: { username: 'techbazaar' }, published: true } })
  await prisma.product.updateMany({ where: { id: { in: [lamp.id, headphones.id] } }, data: { quantity: 100 } })
  stores = Object.fromEntries((await prisma.store.findMany({ where: { username: { in: ['happyshop', 'techbazaar'] } } })).map((store) => [store.username, store]))
  vendorMails = Object.values(stores).map(({ email }) => email)
  await shop(happy, { deliveryFee: 5, deliveryEstimate: '1–2 business days' })
  await shop(tech, { deliveryFee: 0, deliveryEstimate: 'Same-day delivery' })
})
beforeEach(() => prisma.rateLimit.deleteMany())
after(async () => {
  server.close()
  phones.close()
  await stop()
})

test('a guest orders from two stores: one master order, one order per store, one mail each', async () => {
  const cart = { [lamp.id]: 2, [headphones.id]: 1 }
  const { data: quote } = await call('POST', '/api/cart/quote', { body: { cart } })
  assert.deepEqual(quote.stores.map(({ username, deliveryFee, deliveryEstimate, logo }) => [username, deliveryFee, deliveryEstimate, logo != null]).sort(), [
    ['happyshop', 5, '1–2 business days', true], ['techbazaar', 0, 'Same-day delivery', true],
  ])
  const bought = await buy(cart, { expectedTotals: agreed(quote) })
  assert.match(bought.number, /^YW-[0-9A-F]{10}$/)
  assert.deepEqual([bought.total, bought.deliveryFee, bought.storeCount], [quote.total, 5, 2])
  assert.deepEqual(bought.customer, { name: place.name, email: EMAIL, phone: place.phone, address: { street: place.street, city: place.city, state: place.state, zip: place.zip, country: place.country } })
  assert.equal(new Set([bought.number, ...bought.orders.map(({ number }) => number)]).size, 3)
  for (const text of ['userId', 'purchaseId', 'password', 'addressId', 'checkoutId']) assert.ok(!JSON.stringify(bought.orders).includes(text), text)

  // The shopper's mail has everything, and the invoice.
  const own = bought.mails.find(({ to }) => to === EMAIL)
  const [lampOrder, techOrder] = [orderAt(bought, 'happyshop'), orderAt(bought, 'techbazaar')]
  for (const text of [bought.number, lampOrder.number, techOrder.number, lamp.name, headphones.name, place.street, place.phone, '1–2 business days', 'Same-day delivery', '/b/happyshop', stores.techbazaar.contact, `/orders/${bought.number}#${bought.key}`, 'Grand total']) {
    assert.ok(own.text.includes(text), text)
    assert.ok(own.html.includes(text), `html: ${text}`)
  }
  assert.equal(own.pdf.name, `invoice-${bought.number}.pdf`)
  assert.equal(own.pdf.content.subarray(0, 5).toString(), '%PDF-')

  // A store's mail has its own part and no sign of the other one.
  for (const [name, mine, other] of [['happyshop', lampOrder, techOrder], ['techbazaar', techOrder, lampOrder]]) {
    const mail = bought.mails.find(({ to }) => to === stores[name].email)
    for (const text of [mine.number, mine.orderItems[0].product.name, place.name, EMAIL, place.phone, place.street]) assert.ok(mail.text.includes(text), text)
    for (const text of [bought.number, bought.key, other.number, other.store.name, other.orderItems[0].product.name]) assert.ok(!(mail.text + mail.html + mail.subject).includes(text), `${name} sees ${text}`)
    assert.equal(mail.pdf.name, `order-${mine.number}.pdf`)
    assert.equal(mail.replyTo, EMAIL)
  }

  // The same in the dashboards.
  const seen = (await call('GET', '/api/vendor/orders', { token: happy })).data
  assert.ok(seen.some(({ id }) => id === lampOrder.id) && !seen.some(({ id }) => id === techOrder.id))
  const raw = JSON.stringify(seen)
  assert.ok(!raw.includes(bought.number) && !raw.includes('purchaseId'))
  assert.equal((await call('GET', `/api/vendor/orders/${techOrder.id}`, { token: happy })).status, 404)
  assert.equal((await move(happy, techOrder.id, 'CONFIRMED')).status, 404)
  assert.equal((await call('GET', `/api/admin/orders/${techOrder.id}`, { token: admin })).data.purchase.number, bought.number)

  // Each store at its own pace, one page for the shopper.
  for (const status of ['CONFIRMED', 'PROCESSING', 'READY_FOR_DISPATCH', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED']) assert.equal((await move(happy, lampOrder.id, status)).status, 200, status)
  assert.equal((await move(happy, lampOrder.id, 'PROCESSING')).status, 409)
  assert.equal((await move(tech, techOrder.id, 'CONFIRMED')).status, 200)
  await server.mails(3)
  const { data } = await call('POST', '/api/track', { body: { orders: [{ number: bought.number, key: bought.key }] } })
  const now = data.orders[0]
  assert.deepEqual([orderAt(now, 'happyshop').status, orderAt(now, 'techbazaar').status], ['DELIVERED', 'CONFIRMED'])
  assert.deepEqual(orderAt(now, 'happyshop').events.map(({ status }) => status), ['ORDER_PLACED', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DISPATCH', 'SHIPPED', 'OUT_FOR_DELIVERY', 'DELIVERED'])
})

test('one store: one order, and delivery can be free', async () => {
  const bought = await buy({ [headphones.id]: 1 })
  assert.deepEqual([bought.storeCount, bought.deliveryFee, bought.orders[0].deliveryEstimate], [1, 0, 'Same-day delivery'])
  assert.deepEqual(bought.mails.map(({ to }) => to).sort(), [EMAIL, stores.techbazaar.email].sort())
  assert.match(bought.mails.find(({ to }) => to === EMAIL).text, /Delivery: Free/)
})

test('a later change of the delivery settings leaves orders alone', async () => {
  const bought = await buy({ [lamp.id]: 1 })
  await shop(happy, { deliveryFee: 9, deliveryEstimate: 'Two weeks, by boat' })
  const { data } = await keyed('GET', bought.number, bought.key)
  assert.deepEqual([data.orders[0].deliveryFee, data.orders[0].deliveryEstimate], [5, '1–2 business days'])
  const next = await buy({ [lamp.id]: 1 })
  assert.deepEqual([next.orders[0].deliveryFee, next.orders[0].deliveryEstimate], [9, 'Two weeks, by boat'])
  assert.equal((await shop(happy, { deliveryEstimate: 'x'.repeat(61) })).status, 400)
  assert.equal((await shop(happy, { deliveryFee: 5, deliveryEstimate: '' })).data.deliveryEstimate, '')
  await shop(happy, { deliveryEstimate: '1–2 business days' })
})

test('an order opens with its own key only', async () => {
  const [mine, theirs] = [await buy({ [lamp.id]: 1 }), await buy({ [lamp.id]: 1 }, { email: 'other@example.com' })]
  const list = async (orders) => (await call('POST', '/api/track', { body: { orders } })).data.orders.map(({ number }) => number)
  assert.deepEqual(await list([{ number: mine.number, key: mine.key }, { number: theirs.number, key: mine.key }, { number: theirs.number }, { number: 'YW-0000000000', key: mine.key }, null, 5, { number: { not: '' }, key: 'x' }]), [mine.number])
  assert.deepEqual(await list('x'), [])
  for (const key of ['', 'x', mine.key, `${theirs.key}x`, theirs.number]) {
    const { status, data } = await keyed('GET', theirs.number, key)
    assert.deepEqual([status, data.error], [404, 'Order not found'])
    assert.equal((await keyed('GET', `${theirs.number}/invoice`, key)).status, 404)
    assert.equal((await keyed('PATCH', `${theirs.number}/orders/${theirs.orders[0].id}/cancel`, key)).status, 404)
  }
  // The right key, with an order of somebody else.
  assert.equal((await keyed('PATCH', `${mine.number}/orders/${theirs.orders[0].id}/cancel`, mine.key)).status, 404)
  assert.equal((await keyed('POST', `${mine.number}/orders/${theirs.orders[0].id}/ratings`, mine.key, {})).status, 404)
  // The routes of accounts still need an account.
  for (const path of ['/api/orders', `/api/orders/${mine.orders[0].id}`]) assert.equal((await call('GET', path)).status, 401)

  const invoice = await fetch(`${base}/api/track/${mine.number}/invoice`, { headers: { 'X-Order-Key': mine.key } })
  assert.equal(invoice.headers.get('content-type'), 'application/pdf')
  assert.equal(invoice.headers.get('cache-control'), 'no-store')
  assert.equal(Buffer.from(await invoice.arrayBuffer()).subarray(0, 5).toString(), '%PDF-')
})

test('nothing in the request is trusted: totals, prices, delivery, stock and address', async () => {
  const cart = { [lamp.id]: 1 }
  const verificationId = await confirm(cart)
  const { data: quote } = await call('POST', '/api/cart/quote', { body: { cart } })
  assert.equal((await order({ verificationId, cart, expectedTotals: agreed(quote).map((entry) => ({ ...entry, total: 1 })) })).status, 409)
  assert.equal((await order({ verificationId, cart: { [lamp.id]: 5000 } })).status, 409)
  assert.equal((await order({ verificationId, cart: {} })).status, 400)
  assert.equal((await order({ verificationId, cart: { [lamp.id]: -3 } })).status, 400)
  assert.equal((await order({ verificationId, cart, paymentMethod: 'STRIPE' })).status, 400)
  for (const address of [undefined, null, 'x', { ...place, street: '' }, { ...place, name: ' ' }]) assert.equal((await order({ verificationId, cart, address })).status, 400, JSON.stringify(address))
  // An address of somebody's account cannot be borrowed.
  const saved = await prisma.address.findFirst({ where: { user: { email: 'customer@gocart.local' } } })
  assert.equal((await order({ verificationId, cart, address: undefined, addressId: saved.id })).status, 400)
  const { status, data } = await order({ verificationId, cart, total: 1, deliveryFee: 0, price: 1, expectedTotals: agreed(quote) })
  assert.deepEqual([status, data.total], [201, quote.total])
  await server.mails(2)
})

test('an order sent twice is one order, at once or after a reload', async () => {
  const cart = { [lamp.id]: 1, [headphones.id]: 1 }
  const verificationId = await confirm(cart)
  const count = () => prisma.purchase.count()
  const before = await count()
  const answers = await Promise.all(Array.from({ length: 6 }, () => order({ verificationId, cart })))
  assert.deepEqual(answers.map(({ status }) => status).sort(), [200, 200, 200, 200, 200, 201])
  assert.equal(new Set(answers.map(({ data }) => data.key)).size, 1)
  assert.equal(await count(), before + 1)
  await server.mails(3)
})

test('several shoppers at once: the last pieces are sold once', async () => {
  await prisma.product.update({ where: { id: lamp.id }, data: { quantity: 3 } })
  const cart = { [lamp.id]: 1 }
  const checkouts = []
  for (let n = 0; n < 5; n += 1) checkouts.push(await confirm(cart, `981000000${n}`))
  const answers = await Promise.all(checkouts.map((verificationId, n) => order({ verificationId, phone: `981000000${n}`, email: `rush${n}@example.com`, cart })))
  assert.deepEqual(answers.map(({ status }) => status).sort(), [201, 201, 201, 409, 409])
  const numbers = answers.filter(({ status }) => status === 201).flatMap(({ data }) => [data.number, data.orders[0].number])
  assert.equal(new Set(numbers).size, 6)
  assert.equal((await prisma.product.findUnique({ where: { id: lamp.id } })).quantity, 0)
  await prisma.product.update({ where: { id: lamp.id }, data: { quantity: 100 } })
  await server.mails(6)
})

test('codes of a guest: they expire, can be asked again, and the old one stops working', async () => {
  const cart = { [lamp.id]: 1 }
  const first = (await sendCode(cart)).data
  const [{ code }] = phones.sms()
  const soon = await sendCode(cart)
  assert.deepEqual([soon.status, soon.data.reason], [429, 'wait'])

  await prisma.rateLimit.deleteMany()
  const second = (await sendCode(cart)).data
  const [{ code: newCode }] = phones.sms()
  assert.equal((await verify(first.verificationId, code)).data.reason, 'code_expired')
  await prisma.checkoutVerification.update({ where: { id: second.verificationId }, data: { expiresAt: new Date(Date.now() - 1) } })
  assert.equal((await verify(second.verificationId, newCode)).data.reason, 'code_expired')
  assert.equal((await order({ verificationId: second.verificationId, cart })).data.reason, 'verify_phone')

  // Another number: the code for the one before stops working too.
  await prisma.rateLimit.deleteMany()
  const third = (await sendCode(cart)).data
  assert.equal((await sendCode(cart, '9810000009', { previousId: third.verificationId })).status, 201)
  phones.sms(2)
  assert.equal(await prisma.checkoutVerification.count({ where: { id: third.verificationId } }), 0)
})

test('a guest cancels, returns and rates from the tracking page', async () => {
  const bought = await buy({ [lamp.id]: 2 })
  const [{ id, orderItems }] = bought.orders
  const at = (path) => `${bought.number}/orders/${id}/${path}`
  const rate = { productId: lamp.id, rating: 5, review: 'Bright and quiet' }
  assert.equal((await keyed('POST', at('ratings'), bought.key, rate)).status, 400, 'not delivered')
  await move(happy, id, 'CONFIRMED')
  assert.equal((await keyed('PATCH', at('cancel'), bought.key)).status, 409, 'the store has confirmed it')
  await move(happy, id, 'DELIVERED')
  await server.mails(1)
  const rated = await keyed('POST', at('ratings'), bought.key, rate)
  assert.deepEqual([rated.status, rated.data.orders[0].ratings], [201, [{ productId: lamp.id, rating: 5 }]])
  const body = { reason: 'DAMAGED', items: [{ orderItemId: orderItems[0].id, quantity: 1 }] }
  const asked = await keyed('POST', at('returns'), bought.key, body)
  assert.equal(asked.status, 201, JSON.stringify(asked.data))
  assert.equal((await server.mails(1))[0].to, stores.happyshop.email)
  const back = await keyed('PATCH', at(`returns/${asked.data.orders[0].returns[0].id}/withdraw`), bought.key)
  assert.equal(back.data.orders[0].returns[0].status, 'WITHDRAWN')

  const other = await buy({ [lamp.id]: 1 })
  const cancelled = await keyed('PATCH', `${other.number}/orders/${other.orders[0].id}/cancel`, other.key)
  assert.deepEqual([cancelled.status, cancelled.data.orders[0].status, cancelled.data.orders[0].events.at(-1).status], [200, 'CANCELLED', 'CANCELLED'])
  await server.mails(2)
})

test('another browser gets the links by mail, and learns nothing from the answer', async () => {
  const email = 'lost@example.com'
  const bought = await buy({ [lamp.id]: 1 }, { email })
  const ask = (to) => call('POST', '/api/track/links', { body: { email: to } })
  assert.deepEqual(await ask('nobody@example.com'), await ask(email))
  const [mail] = await server.mails(1)
  assert.equal(mail.to, email)
  const [, number, key] = mail.text.match(/\/orders\/(YW-\w+)#(\S+)/)
  assert.deepEqual([number, key], [bought.number, bought.key])
  assert.equal((await keyed('GET', number, key)).status, 200)
  assert.deepEqual([(await ask(email)).status, (await ask(email)).status, (await ask(email)).status], [200, 200, 429])
  await server.mails(2)
})

test('a guest cannot sign in, can register later, and then has the orders', async () => {
  const email = 'later@example.com'
  const bought = await buy({ [lamp.id]: 1 }, { email })
  for (const password of ['', 'password', 'null']) assert.notEqual((await call('POST', '/api/auth/login', { body: { email, password } })).status, 200)
  const register = () => call('POST', '/api/auth/register', { body: { name: 'Lee', email, password: 'Later123!' } })
  assert.equal((await register()).status, 201)
  const otp = codeOf((await server.mails(1))[0])
  assert.equal((await register()).status, 409, 'an account now')
  assert.equal((await call('POST', '/api/auth/login', { body: { email, password: 'Later123!' } })).status, 403, 'not before the address is proven')
  assert.equal((await call('POST', '/api/auth/verify-otp', { body: { email, purpose: 'VERIFY_EMAIL', otp } })).status, 200)
  const token = await login(email, 'Later123!')
  const { data } = await call('GET', '/api/orders', { token })
  assert.deepEqual(data.map(({ id }) => id), [bought.orders[0].id])
})
const codeOf = (mail) => mail.text.match(/\b(\d{4,8})\b/)[1]

test('ordering with the address of a vendor changes nothing about their account', async () => {
  const email = 'happyshop@gocart.local'
  const before = await prisma.user.findUnique({ where: { email } })
  await buy({ [headphones.id]: 1 }, { email })
  const { name, password, role, isGuest } = await prisma.user.findUnique({ where: { email } })
  assert.deepEqual([name, password, role, isGuest], [before.name, before.password, 'VENDOR', false])
  await login(email, 'Vendor123!')

  await prisma.user.update({ where: { email: EMAIL }, data: { suspendedAt: new Date() } })
  await prisma.rateLimit.deleteMany()
  const cart = { [lamp.id]: 1 }
  assert.equal((await order({ verificationId: await confirm(cart), cart })).status, 403)
  await prisma.user.update({ where: { email: EMAIL }, data: { suspendedAt: null } })
})

test('a coupon for new customers works once for a guest', async () => {
  const email = 'new@example.com'
  const cart = { [headphones.id]: 1 }
  const { data: quote } = await call('POST', '/api/cart/quote', { body: { cart, couponCode: 'NEW20' } })
  assert.equal(quote.couponError, null)
  assert.ok(quote.couponDiscount > 0)
  const bought = await buy(cart, { email, phone: '9820000001', couponCode: 'NEW20' })
  assert.equal(bought.total, quote.total)
  // Neither with another number, nor with another address on the same phone.
  assert.equal((await order({ verificationId: await confirm(cart, '9820000002'), email, phone: '9820000002', cart, couponCode: 'NEW20' })).status, 400)
  await prisma.rateLimit.deleteMany()
  assert.equal((await order({ verificationId: await confirm(cart, '9820000001'), email: 'new2@example.com', phone: '9820000001', cart, couponCode: 'NEW20' })).status, 400)
})

test('a guest who writes the address of an account gets nothing of it, and changes nothing in it', async () => {
  const email = 'customer@gocart.local'
  const token = await login(email, 'Customer123!')
  await prisma.user.update({ where: { email }, data: { isPlus: true } })
  await prisma.coupon.create({ data: { code: 'PLUSONLY', description: 'x', discount: 50, forNewUser: false, forMember: true, isPublic: false, expiresAt: new Date(Date.now() + 1e9) } })
  const { data: before } = await call('GET', '/api/addresses', { token })
  const cart = { [lamp.id]: 1 }
  const verificationId = await confirm(cart)
  assert.equal((await order({ verificationId, email, cart, couponCode: 'PLUSONLY' })).status, 400, 'not the coupons of its owner')
  assert.equal((await order({ verificationId, email, cart })).status, 201)
  await server.mails(2)
  // Else the next order of the account would go to the stranger.
  assert.deepEqual((await call('GET', '/api/addresses', { token })).data, before)
  await prisma.user.update({ where: { email }, data: { isPlus: false } })
})

// Reads a stream until enough orders have come, or time is up.
async function listen(token, { since, wanted = 1, wait = 5000 } = {}) {
  const abort = new AbortController()
  const res = await fetch(`${base}/api/vendor/order-events${since ? `?since=${encodeURIComponent(since)}` : ''}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'text/event-stream' }, signal: abort.signal })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type'), /^text\/event-stream/)
  const events = []
  let ready
  const opened = new Promise((resolve) => { ready = resolve })
  const done = (async () => {
    const timer = setTimeout(() => abort.abort(), wait)
    let text = ''
    try {
      for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
        text += chunk
        const parts = text.split('\n\n')
        text = parts.pop()
        for (const part of parts) {
          const [, event, data] = part.match(/^event: (\w+)\ndata: (.*)$/)
          if (event === 'hello') ready()
          if (event === 'order') events.push(JSON.parse(data))
        }
        if (events.length >= wanted) break
      }
    } catch { /* time is up */ }
    clearTimeout(timer)
    abort.abort()
    return events
  })()
  await opened
  return done.then ? { done } : null
}

test('new orders reach the open dashboard of their store at once, and no other', async () => {
  const [mine, others] = [await listen(happy, { wanted: 2 }), await listen(tech, { wait: 4500 })]
  const one = await buy({ [lamp.id]: 3 })
  const two = await buy({ [lamp.id]: 1 })
  const events = await mine.done
  assert.deepEqual(events.map(({ id }) => id), [one.orders[0].id, two.orders[0].id])
  const { createdAt, currency, ...first } = events[0]
  assert.deepEqual(first, { id: one.orders[0].id, number: one.orders[0].number, customer: place.name, items: 3, total: one.orders[0].total })
  assert.deepEqual(await others.done, [], 'the other store hears nothing')
})

test('a dashboard that was closed gets what it missed, also without streams', async () => {
  const since = new Date().toISOString()
  const missed = await buy({ [headphones.id]: 1 })
  const { done } = await listen(tech, { since, wanted: 50, wait: 700 })
  assert.ok((await done).some(({ id }) => id === missed.orders[0].id))
  const { data } = await call('GET', `/api/vendor/order-events?since=${encodeURIComponent(since)}`, { token: tech })
  assert.ok(data.orders.some(({ id }) => id === missed.orders[0].id) && !Number.isNaN(Date.parse(data.now)))
  assert.deepEqual((await call('GET', '/api/vendor/order-events', { token: tech })).data.orders, [])
  for (const token of [undefined, 'x']) assert.equal((await call('GET', '/api/vendor/order-events', { token })).status, 401)
  assert.equal((await call('GET', '/api/vendor/order-events', { token: await login('customer@gocart.local', 'Customer123!') })).status, 403)
  // It is in the list of orders as well.
  assert.ok((await call('GET', '/api/vendor/orders', { token: tech })).data.some(({ id }) => id === missed.orders[0].id))
})

test('somebody with an account finds every order in it, and only their own', async () => {
  const customer = await login('customer@gocart.local', 'Customer123!')
  const { data: before } = await call('GET', '/api/orders/purchases', { token: customer })
  const placed = await buy({ [lamp.id]: 1 }, { email: 'customer@gocart.local' })
  const { data } = await call('GET', '/api/orders/purchases', { token: customer })
  assert.equal(data.purchases.length, before.purchases.length + 1)
  assert.equal(data.purchases[0].number, placed.number)
  assert.equal((await keyed('GET', `/${placed.number}`, data.purchases[0].key)).status, 200, 'the key opens it')
  assert.ok(data.purchases.every(({ customer: { email } }) => email === 'customer@gocart.local'))
  assert.ok(!(await call('GET', '/api/orders/purchases', { token: happy })).data.purchases.some(({ number }) => number === placed.number))
  assert.equal((await call('GET', '/api/orders/purchases')).status, 401)
})
