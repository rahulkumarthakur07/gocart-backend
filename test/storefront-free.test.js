// Free sections: pages a vendor, or their AI app, puts together from elements. That very different
// pages work, that they stay in their store, and that no design shows a price the shop does not have.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import sharp from 'sharp'
import { base, call, login, prisma, stop } from './setup.js'
import { BUILDER, STARTERS } from '../src/lib/site-starters.js'
import { NODES } from '../src/lib/site-nodes.js'
import { TOOLS } from '../src/lib/mcp/tools.js'

let admin, happy, tech, customer, happyId, techId

const site = (method, path = '', body, token = happy) => call(method, `/api/vendor/site${path}`, { token, body })
const shop = async (slug = 'happyshop') => (await call('GET', `/api/stores/${slug}`)).data
const publicPage = async (slug) => (await shop(slug)).site?.page ?? null
const ai = (name, storeId = happyId) => (args = {}) => TOOLS.find((tool) => tool.name === name).run({ store: { id: storeId, username: 'x' }, staff: {} }, args)

async function save(page, token = happy, content = {}) {
  const { draft } = (await site('GET', '', undefined, token)).data
  return site('PUT', '/design', { templateId: draft.templateId, updatedAt: draft.updatedAt, page, content }, token)
}
let count = 0
const n = (type, props, more = {}) => ({ id: `t-${(count += 1)}`, type, ...(props && { props }), ...more })
const free = (nodes, more = {}) => ({ id: 'free-x', type: 'free', props: { title: 'Mine', place: 'content' }, nodes, ...more })
const products = (inside = [], props = { source: 'all' }, more = {}) => n('products', props, { children: [n('product-name'), n('product-price'), ...inside], ...more })
const page = (nodes, more = {}) => ({ design: {}, sections: [free(nodes), ...(more.sections ?? [])], ...Object.fromEntries(Object.entries(more).filter(([key]) => key !== 'sections')) })

// Refused with a message for people, and nothing is stored.
async function refused(value, pattern, label) {
  const before = await prisma.storeSiteDraft.findMany({ where: { storeId: happyId } })
  // Being told to slow down would look like being refused.
  await prisma.rateLimit.deleteMany()
  const { status, data } = await save(value)
  assert.ok([400, 403].includes(status), `${label ?? pattern}: ${status}`)
  if (pattern) assert.match(data.error, pattern, label)
  assert.deepEqual(await prisma.storeSiteDraft.findMany({ where: { storeId: happyId } }), before, 'nothing was stored')
}

before(async () => {
  admin = await login('admin@gocart.local', 'Admin123!')
  happy = await login('happyshop@gocart.local', 'Vendor123!')
  tech = await login('techbazaar@gocart.local', 'Vendor123!')
  customer = await login('customer@gocart.local', 'Customer123!')
  happyId = (await prisma.store.findUnique({ where: { username: 'happyshop' } })).id
  techId = (await prisma.store.findUnique({ where: { username: 'techbazaar' } })).id
})
beforeEach(async () => {
  await prisma.rateLimit.deleteMany()
  await prisma.store.updateMany({ data: { templateId: null, siteLiveNumber: null } })
  for (const table of ['storeSitePublishAsk', 'storeSiteVersion', 'storeSiteDraft', 'storeSiteEvent', 'storeSiteControl', 'siteSettings']) await prisma[table].deleteMany()
  for (const token of [happy, tech]) assert.equal((await site('PUT', '/template', { templateId: 'studio' }, token)).status, 200)
})
after(stop)

test('two stores publish completely different pages, and neither touches the other', async () => {
  assert.equal((await save(STARTERS.luxury.page)).status, 200)
  assert.equal((await save(STARTERS.electro.page, tech)).status, 200)
  assert.equal(await publicPage(), null, 'a draft is not public')
  assert.equal((await site('POST', '/publish')).status, 200)
  assert.equal(await publicPage('techbazaar'), null)
  assert.equal((await site('POST', '/publish', undefined, tech)).status, 200)
  const [one, two] = [await publicPage(), await publicPage('techbazaar')]
  assert.deepEqual(one.sections, STARTERS.luxury.page.sections)
  assert.deepEqual(two.sections, STARTERS.electro.page.sections)
  assert.notDeepEqual(one.design, two.design)
  const before = await prisma.storeSiteDraft.findMany({ where: { storeId: happyId } })
  await site('PUT', '/design', { storeId: happyId, vendor_id: happyId, templateId: 'studio', updatedAt: before[0].updatedAt, page: STARTERS.blank.page, content: {} }, tech)
  await ai('update_template_section', techId)({ sectionId: STARTERS.electro.page.sections[0].id, nodes: [n('text', { text: 'Only here' })] })
  assert.deepEqual(await prisma.storeSiteDraft.findMany({ where: { storeId: happyId } }), before)
  await assert.rejects(ai('update_template_section', techId)({ sectionId: STARTERS.luxury.page.sections[0].id, nodes: [] }), { status: 404 })
})

test('every ready page can be saved and published as it is, by a new store too', async () => {
  for (const [id, starter] of Object.entries(STARTERS)) {
    assert.equal((await save(starter.page)).status, 200, id)
    const { status, data } = await site('GET', '/check')
    assert.deepEqual([status, data.ready ?? data.problems?.every(({ level }) => level !== 'error')], [200, true], id)
    assert.equal((await site('POST', '/publish')).status, 200, id)
    const shown = JSON.stringify(starter.page)
    assert.ok(!/[$€₹]\s*\d/.test(shown.replaceAll(/"\$[a-z-]+"/g, '')), `${id} has no made up price`)
  }
})

test('versions: a free page can be rolled back to', async () => {
  await save(STARTERS.minimal.page)
  await site('POST', '/publish')
  await save(STARTERS.market.page)
  await site('POST', '/publish')
  assert.equal((await site('POST', '/versions/1/revert')).status, 200)
  assert.deepEqual((await publicPage()).sections, STARTERS.minimal.page.sections)
})

test('what is stored is what was sent, on every screen', async () => {
  const box = n('box', { tag: 'aside', overlay: '#00000080', overlayOpacity: 40 }, {
    style: { layout: 'grid', columns: 6, gap: 20, background: '$sand', width: '50%', position: 'free', top: '-20px', layer: 3, motion: 'up' },
    tablet: { columns: 3 }, mobile: { layout: 'stack', hide: 'yes' }, hover: { scale: 110 },
    children: [n('heading', { text: 'Hello *you*', level: 'h1' }, { style: { size: 90, font: 'playfair', color: '#112233cc' } }), n('button', { text: 'Insta', action: 'url', url: 'https://www.instagram.com/happyshop' })],
  })
  const wanted = page([box, products()], { tokens: { sand: '#eeddcc' } })
  const { data } = await save(wanted)
  assert.deepEqual(data.draft.page.tokens, { sand: '#eeddcc' })
  assert.deepEqual(data.draft.page.sections[0].nodes, wanted.sections[0].nodes)
})

test('a price cannot be left out, hidden, faded, moved away or typed', async () => {
  await refused(page([n('products', { source: 'all' }, { children: [n('product-name')] })]), /name and its price/)
  await refused(page([n('products', { source: 'all' }, { children: [n('product-price')] })]), /name and its price/)
  const styled = (more) => page([n('products', { source: 'all' }, { children: [n('product-name'), n('product-price', undefined, more)] })])
  for (const style of [{ hide: 'yes' }, { opacity: 10 }, { scale: 50 }, { moveX: -200 }, { blur: 5 }, { marLeft: -300 }, { height: '0px' }, { left: '-900px', position: 'free' }]) {
    for (const look of ['style', 'tablet', 'mobile']) await refused(styled({ [look]: style }), /always has to be seen/, `${look} ${JSON.stringify(style)}`)
    // The same on a box around it.
    await refused(page([n('products', { source: 'all' }, { children: [n('product-name'), n('box', undefined, { style, children: [n('product-price')] })] })]), /always has to be seen/)
  }
  for (const look of ['hover', 'itemHover']) await refused(styled({ [look]: { opacity: 0 } }), /always has to be seen/)
  await refused(page([n('products', { source: 'all' }, { children: [n('product-name'), n('box', { show: 'on-sale' }, { children: [n('product-price')] })] })]), /always has to be seen/)
  for (const key of ['price', 'text', 'value', 'show']) await refused(styled({ props: { [key]: 'in-stock' } }), /no field called/)
  for (const text of ['$5', 'Now 5 $', 'Rs. 100', 'NPR 20', '50% off', 'In stock', 'SOLD OUT']) {
    await refused(page([products([n('text', { text })])]), /come from the shop/, text)
    await refused(page([products([n('cart-button', { text })])]), /come from the shop/, text)
  }
  // Through a component as well, by its own text or by that of one instance.
  const label = { name: 'Label', node: n('text', { text: 'Fine' }) }
  await refused(page([products([n('component', { component: 'c-one', values: { [label.node.id]: 'Only $1' } })])], { components: { 'c-one': label } }), /come from the shop/)
  await refused(page([products([n('component', { component: 'c-one' })])], { components: { 'c-one': { name: 'Label', node: n('text', { text: '$1' }) } } }), /come from the shop/)
  await refused(page([n('product-price')]), /only works inside/)
})

test('code, foreign addresses and unknown fields are refused in every element', async () => {
  const bad = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', 'javascript:alert(1)']
  for (const text of bad) {
    for (const [type, { props }] of Object.entries(NODES)) {
      const inside = NODES[type].in
      if (inside && inside !== 'product') continue
      for (const [key, field] of Object.entries(props)) {
        if (!['text', 'url', 'image', 'category', 'icon', 'section', 'component', 'choice'].includes(field.kind)) continue
        await refused(page([inside ? products([n(type, { [key]: text })]) : n(type, { [key]: text })]), null, `${type}.${key}`)
      }
    }
    for (const key of ['color', 'background', 'width', 'shadow', 'font', 'ratio', 'motion', 'shape']) await refused(page([n('text', { text: 'x' }, { style: { [key]: text } })]))
    await refused(page([n('text')], { tokens: { x: text } }))
    await refused(page([n('text')], { components: { x: { name: text, node: n('text') } } }))
  }
  for (const url of ['http://instagram.com/x', 'https://evil.example/checkout', 'https://instagram.com.evil.example', 'https://instagram.com@evil.example/', 'https://google.com/url?q=https://evil.example', '//evil.example', 'data:text/html,x', '/cart', 'https://instagram.com:8443/']) {
    await refused(page([n('button', { text: 'Go', action: 'url', url })]), null, url)
  }
  for (const image of ['https://evil.example/pixel.gif', '//evil.example/a.png', 'data:image/svg+xml,<svg>', '/api/auth/me']) {
    await refused(page([n('image', { image })]), null, image)
    await refused(page([n('box', { image }, { children: [] })]), null, image)
  }
  for (const color of ['red', 'url(//evil.example)', '#fff', '#12345g', '$nope', '$constructor', '$__proto__', 'expression(1)', '#ffffff;position:fixed']) await refused(page([n('text', { text: 'x' }, { style: { color } })]), null, color)
  for (const style of [{ position: 'fixed' }, { zIndex: 999 }, { layer: 9999 }, { css: 'x' }, { width: 'calc(1px)' }, { width: '99999px' }, { size: 1 }, { size: '16' }, { padTop: 1e9 }]) await refused(page([n('text', { text: 'x' }, { style })]), null, JSON.stringify(style))
  await refused(page([{ ...n('text'), html: '<b>' }]), /no html/)
  await refused(page([n('script')]), /Unknown element/)
  await refused(page([n('iframe', { src: 'x' })]), /Unknown element/)
  await refused(page([n('text', undefined, { children: [n('text')] })]), /cannot hold/)
})

test('keys that reach into JavaScript itself are refused', async () => {
  const send = async (json) => {
    const { draft } = (await site('GET')).data
    const response = await fetch(`${base}/api/vendor/site/design`, { method: 'PUT', headers: { Authorization: `Bearer ${happy}`, 'Content-Type': 'application/json' }, body: `{"templateId":"studio","updatedAt":"${draft.updatedAt}","content":{},"page":{"design":{},"sections":[{"id":"f","type":"free","props":{},"nodes":[${json}]}]}}` })
    return response.status
  }
  for (const json of [
    '{"id":"a","type":"__proto__"}', '{"id":"a","type":"constructor"}', '{"id":"__proto__","type":"text"}', '{"id":"constructor","type":"text"}',
    '{"id":"a","type":"text","props":{"__proto__":{"x":1}}}', '{"id":"a","type":"text","style":{"constructor":"x"}}', '{"id":"a","type":"text","style":{"__proto__":{"x":1}}}',
    '{"id":"a","type":"component","props":{"component":"__proto__"}}', '{"id":"a","type":"button","props":{"action":"toString"}}', 'null', '[]', '"x"', '{"id":"a","type":["text"],"props":[]}',
  ]) assert.equal(await send(json), 400, json)
  assert.equal({}.x, undefined)
})

test('components: used twice with other texts, never in a circle, never too many', async () => {
  const title = n('heading', { text: 'Standard' })
  const components = { 'c-card': { name: 'Card', node: n('box', undefined, { children: [title] }) } }
  const wanted = page([n('component', { component: 'c-card' }), n('component', { component: 'c-card', values: { [title.id]: 'Mine' } }), products()], { components })
  const { status, data } = await save(wanted)
  assert.equal(status, 200, data.error)
  assert.deepEqual([data.draft.page.components, data.draft.page.sections[0].nodes], [components, wanted.sections[0].nodes])
  await refused(page([n('component', { component: 'nope' })]), /no such component/)
  await refused(page([n('component', { component: 'c-card', values: { other: 'x' } })], { components }), /no text or picture/)
  await refused(page([n('component', { component: 'a' })], { components: { a: { name: 'A', node: n('box', undefined, { children: [n('component', { component: 'b' })] }) }, b: { name: 'B', node: n('box', undefined, { children: [n('component', { component: 'a' })] }) } } }), /cannot hold itself/)
  // Each one doubles the one before: small to send, endless to draw.
  const bomb = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`c${i}`, { name: `C${i}`, node: n('box', undefined, { children: i ? Array.from({ length: 4 }, () => n('component', { component: `c${i - 1}` })) : [n('text', { text: 'x' })] }) }]))
  const started = Date.now()
  await refused(page([n('component', { component: 'c8' })], { components: bomb }))
  assert.ok(Date.now() - started < 2000)
})

test('size: elements, depth, lists and movement all have an end', async () => {
  await refused(page(Array.from({ length: 301 }, () => n('divider'))), /up to 300 elements/)
  let deep = n('text', { text: 'x' })
  for (let i = 0; i < 11; i += 1) deep = n('box', undefined, { children: [deep] })
  await refused(page([deep]), /deep/)
  await refused(page([products(), products()]), /once/)
  await refused(page([products([products([], { source: 'new' })])]), /cannot be inside a list/)
  await refused(page([products(Array.from({ length: 90 }, () => n('divider')), { source: 'all', count: 48 })]), /too many elements/)
  await refused(page([products([n('icon', { icon: 'star' }, { style: { motion: 'spin' } }), n('icon', { icon: 'star' }, { style: { motion: 'spin' } })], { source: 'all', count: 48 })]), /move at once/)
  await refused(page([n('text', { text: 'x'.repeat(3001) })]), /3000/)
  const long = Array.from({ length: 30 }, () => n('text', { text: 'x'.repeat(2900) }))
  await refused(page(long))
  const twin = n('text')
  await refused(page([twin, twin]), /its own id/)
})

test('pictures: only those of the store, and one in use is not deleted', async () => {
  const upload = async (token, blue) => {
    const raw = await sharp({ create: { width: 30, height: 20, channels: 3, background: { r: 10, g: 20, b: blue } } }).png().toBuffer()
    return (await call('POST', '/api/uploads', { raw, token, type: 'image/png' })).data.url
  }
  const [mine, other] = [await upload(happy, 40), await upload(tech, 90)]
  assert.ok(mine.startsWith('/uploads/') && other.startsWith('/uploads/'))
  const with_ = (image) => page([n('box', { image }, { children: [n('image', { image, alt: 'Shop' })] }), products()])
  const { status, data } = await save(with_(other))
  assert.deepEqual([status, /not one of your uploads/.test(data.error)], [403, true])
  const inComponent = page([n('component', { component: 'c' }), products()], { components: { c: { name: 'C', node: n('image', { image: other }) } } })
  assert.equal((await save(inComponent)).status, 403, 'nor inside a component')
  const plain = n('image')
  const byValue = page([n('component', { component: 'c', values: { [plain.id]: other } }), products()], { components: { c: { name: 'C', node: plain } } })
  assert.equal((await save(byValue)).status, 403, 'nor as the value of an instance')
  assert.equal((await save(with_(mine))).status, 200)
  await site('POST', '/publish')
  assert.ok(JSON.stringify(await publicPage()).includes(mine))
  // Out of the draft, but still in the live page.
  assert.equal((await save(page([products()]))).status, 200)
  assert.equal((await fetch(base + mine)).status, 200)
})

test('publishing stops what shoppers could not use', async () => {
  const check = async (value) => {
    assert.equal((await save(value)).status, 200)
    const { status, data } = await site('POST', '/publish')
    return status === 200 ? 'published' : data.error
  }
  assert.match(await check(page([n('search'), products([], { source: 'new' })])), /needs the list/)
  assert.match(await check(page([n('box', undefined, { style: { background: '#ffffff' }, children: [n('text', { text: 'Unseen', }, { style: { color: '#fefefe' } })] }), products()])), /cannot be read/)
  assert.match(await check(page([n('text', { text: 'No shop at all' })])), /product/i)
  assert.match(await check(page([products([], { source: 'all' }, { mobile: { hide: 'yes' } })])), /phone|product/i)
  assert.equal(await check(page([n('search'), products()])), 'published')
})

test('an admin can turn free sections off, for what is live too', async () => {
  const mixed = { ...STARTERS.blank.page, sections: [...STARTERS.blank.page.sections, { id: 'products', type: 'products', props: { heading: 'All', density: 'standard' } }] }
  mixed.sections = mixed.sections.filter(({ id }) => id !== 'blank-shop')
  assert.equal((await save(mixed)).status, 200)
  assert.equal((await site('POST', '/publish')).status, 200)
  assert.equal((await call('PUT', '/api/admin/storefronts/settings', { token: admin, body: { blockedSections: ['free'] } })).status, 200)
  assert.deepEqual((await publicPage()).sections.map(({ type }) => type), ['products'])
  await assert.rejects(ai('add_template_section')({ type: 'free', props: { title: 'x' }, nodes: [n('text', { text: 'x' })] }), { status: 403 })
})

test('an AI app builds a whole page with the same checks, and only the owner publishes it', async () => {
  const guide = (await ai('get_page_guide')()).data
  assert.ok(JSON.stringify(guide).includes('product-price') && guide.sections.some(({ type }) => type === 'free'))
  await ai('update_template_design')({ design: { background: '#101010', text: '#ffffff', primary: '#facc15' }, tokens: { mint: '#99ffcc' }, components: { tag: { name: 'Tag', node: n('text', { text: 'New' }) } } })
  const made = (await ai('add_template_section')({ type: 'free', props: { title: 'Shelf' }, nodes: [n('component', { component: 'tag' }), n('heading', { text: 'All of it' }, { style: { color: '$mint' } })] })).data
  assert.ok(made.sectionId)
  await ai('update_template_section')({ sectionId: made.sectionId, nodes: [n('component', { component: 'tag' }), n('products', { source: 'new', count: 3 }, { children: [n('product-name'), n('product-price')] })] })
  for (const nodes of [[n('text', { text: '<b>x</b>' })], [n('products', {}, { children: [n('product-name')] })], [n('image', { image: 'https://evil.example/x.png' })], [n('text', {}, { style: { color: '$nope' } })]]) {
    await assert.rejects(ai('update_template_section')({ sectionId: made.sectionId, nodes }), (error) => error.status === 400)
  }
  const { page: stored } = (await ai('get_template')()).data
  assert.deepEqual([stored.tokens, Object.keys(stored.components)], [{ mint: '#99ffcc' }, ['tag']])
  await ai('update_template')({ page: stored })
  assert.deepEqual((await ai('get_template')()).data.page, stored)
  assert.equal((await ai('publish_template')({})).data.waitingForOwner, true)
  assert.equal(await publicPage(), null)
  assert.equal((await site('POST', '/publish-ask', { yes: true })).status, 200)
  assert.ok((await publicPage()).sections.some(({ id }) => id === made.sectionId))
})

test('what the editor gets holds no secret, and shoppers get none of it', async () => {
  const { data } = await site('GET')
  assert.deepEqual(Object.keys(data.builder).sort(), Object.keys(BUILDER).sort())
  assert.ok(!/JWT_SECRET|DATABASE_URL|postgres/i.test(JSON.stringify(data)))
  await save(STARTERS.market.page)
  await site('POST', '/publish')
  assert.equal((await shop()).builder, undefined)
})

test('ordering works as before from a free page, at the price of the shop', async () => {
  await save(STARTERS.electro.page)
  await site('POST', '/publish')
  const { products: list } = await shop()
  const product = list.find(({ inStock }) => inStock)
  assert.ok(!JSON.stringify(await publicPage()).includes(product.name), 'the page holds no product data')
  await call('PUT', '/api/cart', { token: customer, body: { cart: { [product.id]: 2 } } })
  const quote = await call('POST', '/api/cart/quote', { token: customer, body: { cart: { [product.id]: 2 } } })
  const { id: addressId } = await prisma.address.findFirst()
  assert.equal((await call('POST', '/api/orders', { token: customer, body: { addressId, paymentMethod: 'COD', expectedTotal: 1 } })).status >= 400, true)
  assert.equal((await call('POST', '/api/orders', { token: customer, body: { addressId, paymentMethod: 'COD', expectedTotal: quote.data.total } })).status, 201)
})

test('pages from before stay as they are, and old sections stand next to free ones', async () => {
  const { draft } = (await site('GET')).data
  const old = structuredClone(draft.page)
  assert.equal((await save(old)).status, 200)
  await site('POST', '/publish')
  assert.deepEqual((await publicPage()).sections.map(({ id }) => id), old.sections.map(({ id }) => id))
  assert.equal((await publicPage()).tokens, undefined)
  assert.equal((await save({ ...old, sections: [...old.sections, free([n('text', { text: 'New next to old' })])] })).status, 200)
  // A theme has a look of its own.
  assert.equal((await site('PUT', '/template', { templateId: 'loom' })).status, 200)
  const loom = (await site('GET')).data.draft.page
  await refused({ ...loom, sections: [...loom.sections, free([n('text')])] })
  await refused({ ...loom, tokens: { sand: '#eeddcc' } }, /theme/)
})
