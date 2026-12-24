import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { base, call, login, prisma, stop } from './setup.js'
import { siteUrl } from '../src/lib/site-url.js'

const DAY = 86_400_000
const [ann, bob, cat] = ['1', '2', '3'].map((n) => `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`)

let admin, happy, tech, staff, customer, addressId, store, techStore, lamp, headphones

const links = (method, path = '', body, token = happy) => call(method, `/api/vendor/links${path}`, { token, body })
const create = async (body = {}, token = happy) => {
  const { status, data } = await links('POST', '', { kind: 'STORE', name: 'Instagram bio', ...body }, token)
  assert.equal(status, 201, JSON.stringify(data))
  return data
}
const open = (link, visitorId, token) => call('POST', `/api/share-links/${link.code}/click`, { token, body: { visitorId } })
const detail = async (link, query = '', token = happy) => (await links('GET', `/${link.id}${query}`, undefined, token)).data
const setPlan = (planId, storeId = store.id) => prisma.subscription.update({ where: { storeId }, data: { planId } })
const buy = async (cart, body = {}, token = customer) => {
  await call('PUT', '/api/cart', { token, body: { cart } })
  return call('POST', '/api/orders', { token, body: { addressId, paymentMethod: 'COD', ...body } })
}
const linkOf = async (id) => (await prisma.order.findUniqueOrThrow({ where: { id } })).shareLinkId

before(async () => {
  ;[admin, happy, tech, staff, customer] = await Promise.all([
    login('admin@gocart.local', 'Admin123!'),
    login('happyshop@gocart.local', 'Vendor123!'),
    login('techbazaar@gocart.local', 'Vendor123!'),
    login('staff@gocart.local', 'Staff123!'),
    login('customer@gocart.local', 'Customer123!'),
  ])
  addressId = (await prisma.address.findFirst()).id
  store = await prisma.store.findUnique({ where: { username: 'happyshop' } })
  techStore = await prisma.store.findUnique({ where: { username: 'techbazaar' } })
  lamp = await prisma.product.findFirst({ where: { name: 'Modern table lamp' } })
  headphones = await prisma.product.findFirst({ where: { name: 'Wireless headphones' } })
  await prisma.product.updateMany({ where: { id: { in: [lamp.id, headphones.id] } }, data: { quantity: 100 } })
})
beforeEach(() => prisma.shareLink.deleteMany())
after(stop)

test('an owner creates store and product links with a random address', async () => {
  const shop = await create({ note: ' Spring ' })
  assert.match(shop.code, /^[a-z0-9]{10}$/)
  assert.deepEqual(
    [shop.url, shop.kind, shop.product, shop.note, shop.isActive, shop.clicks, shop.people, shop.orders, shop.sales, shop.conversion, shop.lastClickedAt],
    [siteUrl(`/l/${shop.code}`), 'STORE', null, 'Spring', true, 0, 0, 0, 0, null, null],
  )
  const item = await create({ kind: 'PRODUCT', name: 'Lamp', productId: lamp.id })
  assert.deepEqual([item.product.id, item.product.name, item.destination], [lamp.id, lamp.name, `/b/happyshop/products/${lamp.id}`])
  assert.notEqual(item.code, shop.code)

  for (const wrong of [{ name: 'x' }, { name: 'x'.repeat(61) }, { name: ' ' }, { note: 'x'.repeat(141) }, { kind: 'OTHER' }, { kind: 'PRODUCT' }]) {
    assert.equal((await links('POST', '', { kind: 'STORE', name: 'Fine', ...wrong })).status, 400, JSON.stringify(wrong))
  }
})

test('a product link needs a published product of the same store, also when it changes', async () => {
  const make = (productId) => links('POST', '', { kind: 'PRODUCT', name: 'Lamp', productId })
  assert.equal((await make(headphones.id)).status, 400)
  assert.equal((await make('none')).status, 400)
  await prisma.product.update({ where: { id: lamp.id }, data: { published: false } })
  assert.equal((await make(lamp.id)).status, 400)
  await prisma.product.update({ where: { id: lamp.id }, data: { published: true } })

  const item = await create({ kind: 'PRODUCT', productId: lamp.id })
  assert.equal((await links('PATCH', `/${item.id}`, { productId: headphones.id })).status, 400)
  const other = await prisma.product.findFirst({ where: { storeId: store.id, published: true, id: { not: lamp.id } } })
  assert.equal((await links('PATCH', `/${item.id}`, { productId: other.id })).data.product.id, other.id)
  assert.equal((await links('PATCH', `/${item.id}`, { kind: 'STORE' })).status, 400)
  assert.equal((await links('PATCH', `/${(await create()).id}`, { productId: lamp.id })).status, 400)
})

test('the plan limits how many links a store has, also for parallel requests', async () => {
  const send = (n) => links('POST', '', { kind: 'STORE', name: `Link ${n}` }, tech) // Starter: 5
  const statuses = (await Promise.all([1, 2, 3, 4, 5, 6, 7].map(send))).map(({ status }) => status)
  assert.deepEqual(statuses.sort(), [201, 201, 201, 201, 201, 403, 403])

  // Over a lower limit the links keep working. New ones wait until the store is under it.
  await call('PATCH', '/api/admin/plans/starter', { token: admin, body: { maxShareLinks: 4 } })
  const { data } = await links('GET', '?page=1', undefined, tech)
  assert.deepEqual([data.total, data.maxShareLinks], [5, 4])
  assert.equal((await open(data.items[0], ann)).status, 200)
  await links('DELETE', `/${data.items[0].id}`, undefined, tech)
  assert.equal((await send(8)).status, 403)
  await links('DELETE', `/${data.items[1].id}`, undefined, tech)
  assert.equal((await send(9)).status, 201)
  await call('PATCH', '/api/admin/plans/starter', { token: admin, body: { maxShareLinks: 5 } })

  const plans = (await call('GET', '/api/plans')).data
  assert.deepEqual(plans.map((plan) => [plan.id, plan.maxShareLinks, plan.shareLinkStats]), [['starter', 5, true], ['growth', 50, true], ['business', null, true]])
})

test('opening a link counts a click and a person, and says only where to go', async () => {
  const link = await create({ kind: 'PRODUCT', productId: lamp.id })
  const { status, data } = await open(link, ann)
  assert.equal(status, 200)
  assert.deepEqual(data, { path: `/b/happyshop/products/${lamp.id}`, storeId: store.id, linkId: link.id, counted: true })
  await open(link, ann)
  await open({ code: link.code.toUpperCase() }, bob, customer)
  const seen = await detail(link)
  assert.deepEqual([seen.clicks, seen.people, seen.lifetime], [3, 2, { clicks: 3, people: 2 }])
  assert.ok(Date.now() - new Date(seen.lastClickedAt) < 60_000)
  assert.deepEqual([seen.series.length, seen.series.at(-1).clicks, seen.series.at(-1).people], [30, 3, 2])

  assert.equal((await open(link, 'ann')).status, 400)
  assert.equal((await open({ code: 'nothinghere' }, ann)).status, 404)
  assert.deepEqual(Object.keys(await prisma.shareLinkClick.findFirst()).sort(), ['createdAt', 'day', 'id', 'linkId', 'visitorId'])
})

test('a person counts once a day in a period and once overall', async () => {
  const [link, second] = [await create(), await create({ name: 'Poster' })]
  const row = (visitorId, daysAgo, linkId = link.id) => {
    const createdAt = new Date(Date.now() - daysAgo * DAY)
    return { linkId, visitorId, createdAt, day: new Date(createdAt.toISOString().slice(0, 10)) }
  }
  await prisma.shareLinkClick.createMany({ data: [row(ann, 0), row(ann, 0), row(ann, 1), row(bob, 1), row(ann, 40), row(ann, 0, second.id)] })
  const month = await detail(link)
  assert.deepEqual([month.clicks, month.people, month.lifetime], [4, 3, { clicks: 5, people: 2 }])
  assert.equal(month.series.reduce((n, day) => n + day.people, 0), 3)
  const { totals, items } = (await links('GET', '?page=1&range=30d')).data
  assert.deepEqual([totals.links, totals.clicks, totals.people, totals.lifetime], [2, 5, 3, { clicks: 6, people: 2 }])
  assert.deepEqual(items.map((item) => [item.name, item.clicks]), [['Poster', 1], ['Instagram bio', 4]])
  assert.deepEqual((await links('GET', '?page=1&q=post')).data.items.map((item) => item.name), ['Poster'])
  assert.equal((await links('GET', '?page=1&range=never')).status, 400)
})

test('the people of the store, bots and prefetching are sent on but not counted', async () => {
  const link = await create()
  for (const token of [happy, staff]) assert.deepEqual([(await open(link, ann, token)).data.counted], [false])
  const visit = async (headers) => (await fetch(`${base}/api/share-links/${link.code}/click`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ visitorId: ann }),
  })).json()
  for (const headers of [{ Purpose: 'prefetch' }, { 'Sec-Purpose': 'prefetch;prerender' }, { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' }, { 'User-Agent': 'facebookexternalhit/1.1' }]) {
    const data = await visit(headers)
    assert.deepEqual([data.path, data.counted], ['/b/happyshop', false], JSON.stringify(headers))
  }
  assert.equal((await detail(link)).clicks, 0)
  assert.equal((await visit({ 'User-Agent': 'Mozilla/5.0 (Linux; Android 11; CUBOT NOTE 20) Chrome/120 Mobile' })).counted, true)
  // Owners of other stores are visitors like anyone.
  assert.equal((await open(link, bob, tech)).data.counted, true)
  assert.equal((await detail(link)).clicks, 2)
})

test('a paused link, a hidden product and a closed store lead nowhere and count nothing', async () => {
  const link = await create({ kind: 'PRODUCT', productId: lamp.id })
  await open(link, ann)
  assert.equal((await links('PATCH', `/${link.id}`, { isActive: false })).data.isActive, false)
  const paused = await open(link, bob)
  assert.deepEqual([paused.status, paused.data], [404, { error: 'This link is no longer available' }])
  assert.equal((await detail(link)).clicks, 1, 'history stays')
  await links('PATCH', `/${link.id}`, { isActive: true, name: 'Renamed' })

  await prisma.product.update({ where: { id: lamp.id }, data: { published: false } })
  assert.equal((await open(link, bob)).status, 404)
  await prisma.product.update({ where: { id: lamp.id }, data: { published: true } })
  await prisma.store.update({ where: { id: store.id }, data: { isActive: false } })
  assert.equal((await open(link, bob)).status, 404)
  await prisma.store.update({ where: { id: store.id }, data: { isActive: true } })
  assert.equal((await open(link, bob)).status, 200)
  const now = await detail(link)
  assert.deepEqual([now.clicks, now.name, now.code], [2, 'Renamed', link.code])
})

test('an order belongs to the link its shopper opened last, and cancelling takes it off', async () => {
  const [first, last] = [await create({ name: 'First' }), await create({ name: 'Last' })]
  await open(first, ann)
  await open(last, ann)
  // The browser keeps only the last link of a store.
  const placed = await buy({ [lamp.id]: 1 }, { visitorId: ann, shareLinkIds: [last.id] })
  assert.equal(placed.status, 201)
  const order = placed.data.orders[0]
  assert.equal(await linkOf(order.id), last.id)
  const seen = await detail(last)
  assert.deepEqual([seen.orders, seen.sales, seen.conversion, seen.series.at(-1).orders, seen.series.at(-1).sales], [1, order.total, 100, 1, order.total])
  assert.equal((await detail(first)).orders, 0)
  const { totals } = (await links('GET', '?page=1')).data
  assert.deepEqual([totals.orders, totals.sales], [1, order.total])

  await prisma.order.update({ where: { id: order.id }, data: { refunded: 5 } })
  assert.equal((await detail(last)).sales, Number((order.total - 5).toFixed(2)))
  await call('PATCH', `/api/orders/${order.id}/cancel`, { token: customer })
  const cancelled = await detail(last)
  assert.deepEqual([cancelled.orders, cancelled.sales, cancelled.conversion], [0, 0, 0])
  assert.equal(await linkOf(order.id), last.id)

  // Deleting the link takes its clicks and leaves the order.
  assert.equal((await links('DELETE', `/${last.id}`)).status, 200)
  assert.equal(await linkOf(order.id), null)
  assert.equal(await prisma.shareLinkClick.count({ where: { linkId: last.id } }), 0)
})

test('attribution ends after 7 days, and a wrong or paused link never stops an order', async () => {
  const link = await create()
  const attributed = async (body) => {
    const { status, data } = await buy({ [lamp.id]: 1 }, body)
    assert.equal(status, 201, JSON.stringify(data))
    return linkOf(data.orders[0].id)
  }
  const clicked = (ago) => prisma.shareLinkClick.updateMany({
    where: { linkId: link.id }, data: { createdAt: new Date(Date.now() - ago), day: new Date(new Date(Date.now() - ago).toISOString().slice(0, 10)) },
  })
  const body = { visitorId: ann, shareLinkIds: [link.id] }
  assert.equal(await attributed(body), null, 'never opened')
  await open(link, ann)
  await clicked(7 * DAY - 60_000)
  assert.equal(await attributed(body), link.id)
  await clicked(7 * DAY + 60_000)
  assert.equal(await attributed(body), null)

  await open(link, ann)
  assert.equal(await attributed({ ...body, visitorId: bob }), null, 'opened by someone else')
  for (const wrong of [{ visitorId: 'x' }, { visitorId: null }, { shareLinkIds: 'x' }, { shareLinkIds: [null, 5, {}, 'none', "'\u0000"] }]) {
    assert.equal(await attributed({ ...body, ...wrong }), null, JSON.stringify(wrong))
  }
  await links('PATCH', `/${link.id}`, { isActive: false })
  assert.equal(await attributed(body), null, 'paused')
})

test('an order for another store is not attributed, and a mixed cart keeps a link per store', async () => {
  const [mine, theirs] = [await create(), await create({}, tech)]
  await open(mine, cat)
  const other = await buy({ [headphones.id]: 1 }, { visitorId: cat, shareLinkIds: [mine.id] })
  assert.equal(await linkOf(other.data.orders[0].id), null)

  await open(theirs, cat)
  const { data } = await buy({ [lamp.id]: 1, [headphones.id]: 1 }, { visitorId: cat, shareLinkIds: [mine.id, theirs.id] })
  const found = Object.fromEntries(await Promise.all(data.orders.map(async (order) => [order.storeId, await linkOf(order.id)])))
  assert.deepEqual(found, { [store.id]: mine.id, [techStore.id]: theirs.id })
})

test('Starter sees clicks and people, with orders, sales and conversion locked', async () => {
  const link = await create()
  await open(link, ann)
  await buy({ [lamp.id]: 1 }, { visitorId: ann, shareLinkIds: [link.id] })
  await setPlan('starter')
  const { items: [item], totals, features } = (await links('GET', '?page=1')).data
  for (const row of [item, totals]) assert.deepEqual([row.clicks, row.people, row.orders, row.sales, row.conversion], [1, 1, null, null, null])
  assert.deepEqual(features, { clicks: true, orders: false, sales: false })
  const seen = await detail(link)
  assert.deepEqual([seen.orders, seen.series.at(-1)], [null, { date: seen.period.to, clicks: 1, people: 1, orders: null, sales: null }])

  // An admin can take the click numbers out of a plan too.
  await call('PATCH', '/api/admin/plans/starter', { token: admin, body: { shareLinkStats: false } })
  const hidden = await detail(link)
  assert.deepEqual([hidden.clicks, hidden.people, hidden.lifetime, hidden.lastClickedAt, hidden.series.at(-1).clicks], [null, null, null, null, null])
  await call('PATCH', '/api/admin/plans/starter', { token: admin, body: { shareLinkStats: true } })
  await setPlan('growth')
  assert.deepEqual([(await detail(link)).orders, (await detail(link)).conversion], [1, 100])
})

test('staff with orders.read see links without sales, and change nothing', async () => {
  const link = await create()
  await open(link, ann)
  await buy({ [lamp.id]: 1 }, { visitorId: ann, shareLinkIds: [link.id] })
  const { status, data } = await links('GET', '?page=1', undefined, staff)
  assert.equal(status, 200)
  assert.deepEqual([data.items[0].clicks, data.items[0].people, data.items[0].orders, data.items[0].sales, data.totals.sales], [1, 1, 1, null, null])
  assert.ok((await detail(link, '', staff)).series.every((day) => day.sales === null))
  assert.equal((await links('POST', '', { kind: 'STORE', name: 'Mine' }, staff)).status, 403)
  assert.equal((await links('PATCH', `/${link.id}`, { isActive: false }, staff)).status, 403)
  assert.equal((await links('DELETE', `/${link.id}`, undefined, staff)).status, 403)
})

test('a store reaches only its own links', async () => {
  const link = await create()
  for (const [method, body] of [['GET'], ['PATCH', { name: 'Taken' }], ['DELETE']]) {
    assert.equal((await links(method, `/${link.id}`, body, tech)).status, 404)
  }
  assert.equal((await links('GET', '?page=1', undefined, tech)).data.total, 0)
  assert.equal((await links('GET', '', undefined, customer)).status, 403)
})

test('the visits of the store are still counted when a shopper arrives through a link', async () => {
  const visitors = async () => (await call('GET', '/api/vendor/analytics', { token: happy })).data
  const before = await visitors()
  const link = await create()
  await open(link, cat)
  assert.equal((await visitors()).visitors, before.visitors, 'a click alone is no visit')
  await call('POST', '/api/visits', { body: { visitorId: cat, storeId: store.id } })
  await call('POST', '/api/visits', { body: { visitorId: cat, productId: lamp.id } })
  const now = await visitors()
  assert.deepEqual([now.visitors, now.productViews], [before.visitors + 1, before.productViews + 1])
  assert.equal((await detail(link)).clicks, 1)
})
