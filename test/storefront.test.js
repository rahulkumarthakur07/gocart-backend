// The storefront editor, from the side of somebody who wants to break out of it: another store's
// page, code in every field, CSS that leaves its box, and sheer size.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import sharp from 'sharp'
import { base, call, login, prisma, stop } from './setup.js'
import { compileCss } from '../src/lib/site-css.js'
import { contrast } from '../src/lib/site-design.js'
import { TOOLS } from '../src/lib/mcp/tools.js'

let admin, happy, tech, staff, customer, happyId, techId
const DAY = 86_400_000

const site = (method, path = '', body, token = happy) => call(method, `/api/vendor/site${path}`, { token, body })
const control = (method, path = '', body, token = admin) => call(method, `/api/admin/storefronts${path}`, { token, body })
const shop = async (slug = 'happyshop') => (await call('GET', `/api/stores/${slug}`)).data
const publicPage = async (slug) => (await shop(slug)).site?.page ?? null
const ai = (name, storeId = happyId) => (args = {}) => TOOLS.find((tool) => tool.name === name).run({ store: { id: storeId, username: 'x' }, staff: {} }, args)
const events = (storeId, kind) => prisma.storeSiteEvent.findMany({ where: { storeId, kind }, orderBy: { id: 'desc' } })

// The draft as the editor holds it, changed by `change`, and saved.
async function edit(change, token = happy) {
  const { draft } = (await site('GET', '', undefined, token)).data
  const next = { templateId: draft.templateId, page: draft.page, content: draft.content, updatedAt: draft.updatedAt }
  return site('PUT', '/design', { ...next, ...change(structuredClone(next)) }, token)
}
const design = (values, token) => edit(({ page }) => ({ page: { ...page, design: values } }), token)
const css = (source, token) => edit(({ page }) => ({ page: { ...page, css: source } }), token)
const section = (type, props = {}, more = {}) => ({ id: `${type}-x`, type, props, ...more })
const add = (item, token) => edit(({ page }) => ({ page: { ...page, sections: [...page.sections.filter(({ id }) => id !== item.id), item] } }), token)

before(async () => {
  admin = await login('admin@gocart.local', 'Admin123!')
  happy = await login('happyshop@gocart.local', 'Vendor123!')
  tech = await login('techbazaar@gocart.local', 'Vendor123!')
  staff = await login('staff@gocart.local', 'Staff123!')
  customer = await login('customer@gocart.local', 'Customer123!')
  happyId = (await prisma.store.findUnique({ where: { username: 'happyshop' } })).id
  techId = (await prisma.store.findUnique({ where: { username: 'techbazaar' } })).id
})
beforeEach(async () => {
  await prisma.rateLimit.deleteMany()
  await prisma.store.updateMany({ data: { templateId: null, siteLiveNumber: null } })
  for (const table of ['storeSitePublishAsk', 'storeSiteVersion', 'storeSiteDraft', 'storeSiteEvent', 'storeSiteControl', 'siteSettings']) await prisma[table].deleteMany()
  for (const token of [happy, tech]) assert.equal((await site('PUT', '/template', { templateId: 'studio' }, token)).status, 200, 'every plan has Studio')
})
after(stop)

test('two stores make very different pages, and one never touches the other', async () => {
  assert.equal((await design({ background: '#0b0f17', text: '#ffffff', primary: '#38bdf8', columns: 6 })).status, 200)
  assert.equal((await css('.st-card { border-radius: 0 }')).status, 200)
  assert.equal((await add(section('banner', { heading: 'Winter sale' }))).status, 200)
  assert.equal(await publicPage(), null, 'a draft is not public')
  assert.equal((await design({ font: 'lora', headerLayout: 'center' }, tech)).status, 200)
  assert.equal((await site('POST', '/publish')).status, 200)
  assert.equal((await site('POST', '/publish', undefined, tech)).status, 200)

  const [one, two] = [await publicPage(), await publicPage('techbazaar')]
  assert.deepEqual(one.design, { background: '#0b0f17', primary: '#38bdf8', text: '#ffffff', columns: 6 })
  assert.deepEqual(two.design, { font: 'lora', headerLayout: 'center' })
  assert.ok(one.styles.startsWith(`[data-canvas="${happyId}"] .st-card`))
  assert.ok(!two.styles && !JSON.stringify(two).includes('Winter sale'))
  assert.equal(one.css, undefined, 'the source stays with the owner')
})

test('no store reads, changes, publishes or rolls back the page of another', async () => {
  await css('.st-card { color: #123456 }')
  await site('POST', '/publish')
  await css('.st-card { color: #abcdef }')
  const before = await prisma.storeSiteDraft.findMany({ where: { storeId: happyId } })
  const { draft } = (await site('GET')).data

  // Naming the other store anywhere changes nothing: the store comes from the account.
  const aim = { storeId: happyId, vendorId: happyId, vendor_id: happyId, store: happyId }
  const steal = await call('GET', `/api/vendor/site?storeId=${happyId}&vendor_id=${happyId}`, { token: tech })
  assert.ok(!JSON.stringify(steal.data).includes('abcdef'))
  const mine = steal.data.draft
  await site('PUT', '/design', { ...aim, templateId: 'studio', page: { ...mine.page, design: { font: 'inter' } }, content: {}, updatedAt: mine.updatedAt }, tech)
  await site('PUT', '/design', { ...aim, templateId: 'studio', page: draft.page, content: {}, updatedAt: draft.updatedAt }, tech)
  await site('PUT', '/draft', { ...aim, templateId: 'studio', content: { hero: { heading: 'Taken over' } } }, tech)
  await site('POST', '/publish', aim, tech)
  await site('POST', '/unpublish', aim, tech)
  assert.equal((await site('GET', '/versions/2', undefined, tech)).status, 404)
  assert.equal((await site('POST', '/versions/2/revert', aim, tech)).status, 404)

  assert.deepEqual(await prisma.storeSiteDraft.findMany({ where: { storeId: happyId } }), before)
  assert.equal((await prisma.storeSiteVersion.count({ where: { storeId: happyId } })), 1)
  assert.match((await publicPage()).styles, /#123456/)
  // An AI app works in the store it was connected to.
  assert.ok(!JSON.stringify((await ai('get_template', techId)()).data).includes('abcdef'))
})

test('only the owner gets in', async () => {
  const routes = [['GET', ''], ['PUT', '/design'], ['POST', '/css'], ['GET', '/check'], ['POST', '/publish'], ['GET', '/versions/1'], ['POST', '/versions/1/revert']]
  for (const [method, path] of routes) {
    const body = method === 'GET' ? undefined : {}
    assert.equal((await site(method, path, body, null)).status, 401, `${method} ${path} signed out`)
    assert.equal((await site(method, path, body, 'not.a.token')).status, 401)
    for (const token of [staff, customer]) assert.equal((await site(method, path, body, token)).status, 403, `${method} ${path}`)
  }
  for (const [method, path] of [['GET', ''], ['PUT', '/settings'], ['GET', `/${happyId}`], ['PUT', `/${happyId}`], ['POST', `/${happyId}/versions/1/revert`]]) {
    const body = method === 'GET' ? undefined : { customCss: true, suspended: false }
    assert.equal((await control(method, path, body, null)).status, 401)
    for (const token of [happy, staff, customer]) assert.equal((await control(method, path, body, token)).status, 403, `${method} ${path}`)
  }
  assert.equal(await prisma.siteSettings.count() + await prisma.storeSiteControl.count(), 0)
})

test('pictures of another store are refused, and its files stay', async () => {
  const upload = async (token, blue) => {
    const raw = await sharp({ create: { width: 30, height: 20, channels: 3, background: { r: 0, g: 9, b: blue } } }).png().toBuffer()
    return (await call('POST', '/api/uploads', { raw, token, type: 'image/png' })).data.url
  }
  const [mine, theirs] = [await upload(happy, 10), await upload(tech, 200)]
  const show = (image, token) => edit(() => ({ content: { hero: { image } } }), token)
  assert.equal((await show(mine)).status, 200)
  for (const url of [theirs, theirs.replace('-full', '-thumb')]) {
    const taken = await show(url)
    assert.deepEqual([taken.status, /not one of your uploads/.test(taken.data.error)], [403, true])
    assert.equal((await add(section('image', { image: url }))).status, 403, 'in the page itself')
    assert.equal((await site('PUT', '/draft', { templateId: 'studio', content: { hero: { image: url } } })).status, 403, 'the older route')
  }
  await assert.rejects(ai('add_template_section')({ type: 'image', props: { image: theirs } }), /not one of your uploads/)
  assert.equal((await events(happyId, 'refused')).length, 7)

  // Replacing a picture deletes the file. The other store's is not reached that way.
  assert.equal((await show('')).status, 200)
  const file = (url) => fetch(base + url)
  assert.equal((await file(mine)).status, 404)
  const kept = await file(theirs)
  assert.equal(kept.status, 200)
  assert.match(kept.headers.get('content-security-policy'), /default-src 'none'; sandbox/)
  assert.equal(await prisma.upload.count({ where: { url: mine } }), 0)

  // The kind of a file is what is in it.
  for (const raw of ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', '<html><script>alert(1)</script></html>', 'GIF89a/*', '%PDF-1.4']) {
    assert.equal((await call('POST', '/api/uploads', { raw: Buffer.from(raw), token: happy, type: 'image/png' })).status, 400, raw)
  }
  const wide = await sharp({ create: { width: 16_000, height: 4_000, channels: 3, background: '#000' } }).png().toBuffer()
  assert.equal((await call('POST', '/api/uploads', { raw: wide, token: happy, type: 'image/png' })).status, 400, '64 million pixels')
})

const XSS = [
  '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>', '</style><script>alert(1)</script>',
  'javascript:alert(1)', 'JaVaScRiPt:alert(1)', '" onmouseover="alert(1)', '<iframe srcdoc="x">', '<a href="//evil">x</a>',
]
test('code in any field is refused by the API, whoever sends it', async () => {
  for (const bad of XSS) {
    const tries = {
      heading: () => edit(() => ({ content: { hero: { heading: bad } } })),
      'text section': () => add(section('text', { text: bad })),
      button: () => add(section('banner', { button: bad })),
      image: () => add(section('image', { image: bad })),
      link: () => add(section('social', { instagram: bad })),
      color: () => design({ background: bad }),
      font: () => design({ font: bad }),
      'section color': () => add(section('text', {}, { style: { background: bad } })),
      height: () => add(section('text', {}, { style: { height: bad } })),
      css: () => css(`.st-card { color: ${bad} }`),
      'css text': () => css(`.st-card::after { content: '${bad.replaceAll("'", '')}\\' }`),
      type: () => add({ id: 'x', type: bad, props: {} }),
      id: () => add({ id: bad, type: 'text', props: {} }),
    }
    for (const [name, run] of Object.entries(tries)) assert.equal((await run()).status, 400, `${name}: ${bad}`)
    await assert.rejects(ai('update_template_section')({ sectionId: 'hero', props: { heading: bad } }), { status: 400 })
    await assert.rejects(ai('update_template_design')({ design: { primary: bad } }), { status: 400 })
    await assert.rejects(ai('add_template_section')({ type: 'text', props: { text: bad } }), { status: 400 })
  }
  for (const url of ['data:text/html,<script>1</script>', 'data:image/svg+xml;base64,PHN2Zz4=', '/uploads/../../etc/passwd', '/uploads/x.svg', 'file:///etc/passwd', '//evil.example/x.png', 'ftp://x/y.png']) {
    assert.equal((await add(section('image', { image: url }))).status, 400, url)
  }
  // Nothing of it was saved, and admins see that somebody tried.
  const stored = JSON.stringify(await prisma.storeSiteDraft.findMany({ where: { storeId: happyId } }))
  assert.ok(!/alert|script|evil/i.test(stored))
  assert.ok((await events(happyId, 'refused')).length > XSS.length * 3)
  assert.equal((await events(techId, 'refused')).length, 0)
})

test('product descriptions stay data: the page does not hold them', async () => {
  const product = await prisma.product.findFirst({ where: { storeId: happyId, published: true } })
  await prisma.product.update({ where: { id: product.id }, data: { description: '<img src=x onerror=alert(1)>' } })
  await site('POST', '/publish')
  const { site: shown, products } = await shop()
  assert.ok(!JSON.stringify(shown).includes('onerror'))
  // It is JSON, and React writes it as text. There is no place that takes HTML.
  assert.equal(products.find(({ id }) => id === product.id).description, '<img src=x onerror=alert(1)>')
  const answer = await fetch(`${base}/api/stores/happyshop`)
  assert.match(answer.headers.get('content-type'), /application\/json/)
  assert.equal(answer.headers.get('x-content-type-options'), 'nosniff')
  await prisma.product.update({ where: { id: product.id }, data: { description: product.description } })
})

test('keys that reach into JavaScript itself, and fields that do not exist, are refused', async () => {
  const raw = (text) => call('PUT', '/api/vendor/site/design', { token: happy, raw: text })
  const { draft } = (await site('GET')).data
  const body = (page, content = '{}') => `{"templateId":"studio","updatedAt":${JSON.stringify(draft.updatedAt)},"content":${content},"page":${page}}`
  const sections = '"sections":[{"id":"a","type":"text","props":{}},{"id":"b","type":"products","props":{}}]'
  for (const text of [
    body(`{"__proto__":{"admin":true},${sections}}`), body(`{"constructor":{"prototype":{"admin":true}},${sections}}`),
    body(`{"design":{"__proto__":{"font":"inter"}},${sections}}`), body(`{"design":{"toString":"x"},${sections}}`),
    body('{"sections":[{"id":"__proto__","type":"text","props":{}}]}'), body('{"sections":[{"id":"constructor","type":"text","props":{}}]}'),
    body('{"sections":[{"id":"a","type":"__proto__","props":{}}]}'), body('{"sections":[{"id":"a","type":"constructor","props":{}}]}'),
    body('{"sections":[{"id":"a","type":"text","style":{"__proto__":{"hide":"x"}}}]}'),
    body(`{${sections}}`, '{"a":{"__proto__":{"x":1}}}'), body(`{${sections}}`, '{"a":{"constructor":"x"}}'),
  ]) assert.equal((await raw(text)).status, 400, text.slice(90, 200))
  assert.equal({}.admin, undefined)

  // The checkout, sign-in and the platform's bars are not sections, and nothing else is let in.
  for (const type of ['checkout', 'cart', 'payment', 'login', 'html', 'script', 'iframe', 'code', 'play-hero']) assert.equal((await add(section(type))).status, 400, type)
  for (const key of ['html', 'js', 'script', 'styles', 'headHtml', 'checkout', 'settings', 'control']) {
    assert.equal((await edit(({ page }) => ({ page: { ...page, [key]: 'x' } }))).status, 400, key)
  }
  // Limits are not part of what a vendor sends.
  await edit(({ page }) => ({ page, control: { customCss: false, maxSections: 999 }, maxSections: 999 }))
  assert.equal((await site('GET')).data.control.maxSections, 20)
})

test('custom CSS cannot leave its page, load anything or cover what is not its own', async () => {
  const refused = (source) => compileCss(source, 'shop').issues.length > 0
  for (const source of [
    // Loading, and with it sending out.
    '.a{background:url(https://evil.example/x)}', '.a{background:URL("//evil")}', '.a{background:url (x)}', '.a{background:u/**/rl(x)}', '@import "https://evil";', "@import url(x);",
    '@font-face{font-family:x;src:url(x)}', '.a{background:image-set("x" 1x)}', '.a{cursor:url(x),auto}', '.a{--my-x:url(x)}', '.a{list-style:url(x)}', '.a{content:attr(value)}',
    'input[value^="a"]{color:red}', '.a{src:x}', '.a{mask:url(#x)}', '.a{background:-webkit-image-set(x)}', '.a{background:src("x")}', '@namespace x "y";',
    // Escapes and hidden characters.
    '.a{background:\\75rl(x)}', '.a{b\\61 ckground:red}', '.a{color:red}\u0000', '</style><script>', '.a{color:red}/*', '.a{content:"\\"}', '.a{content:"x\n"}', '<!-- .a{} -->',
    // Out of the canvas.
    'body{display:none}', 'html .a{color:red}', ':root{--st-x:1}', ':host{color:red}', '*:has(.a){color:red}', '.a:is(body){color:red}', '.a:not(:has(b)){color:red}', '~ .a{color:red}',
    '.a{} } body{display:none} .b{', '@media (min-width:1px){.a{color:red}}} body{color:red', '.a,body{color:red}', '@layer x{.a{color:red}}', '@scope (body){.a{color:red}}', '@container (min-width:1px){.a{color:red}}',
    // Covering, catching clicks, and beating the platform's own rules.
    '.a{position:fixed}', '.a{position:STICKY}', '.a{position:var(--my-x)}', '.a{z-index:2147483647}', '.a{z-index:calc(99*99)}', '.a{pointer-events:none}', '.a{color:red !important}', '.a{all:initial}',
    '.a{--color-slate-800:white}', '.a{--st-text:white}', '.a{--tw-x:1}', '.a{-webkit-text-security:disc}', '.a{user-select:none}',
    // Old ways to run code.
    '.a{width:expression(alert(1))}', '.a{behavior:url(x)}', '.a{-moz-binding:url(x)}',
    // Rules in rules.
    '.a{.b{color:red}}', '.a{&:hover{color:red}}', '@media print{.a{color:red}}', '@supports (color:red){.a{color:red}}', '@media (min-width:1px){@media (min-width:2px){.a{color:red}}}',
  ]) assert.ok(refused(source), source)

  // Everything that comes out starts inside the canvas and leaves protected elements alone.
  const { css: made, issues } = compileCss(`.st-card, .st-card:hover .st-card-name::after, #hero > * { color: #fff }
    @media (max-width: 640px) { .st-grid + .st-panel { gap: 4px } }
    @keyframes glow { from { opacity: .4 } to { opacity: 1 } }
    .st-button { animation: glow 2s infinite; background: linear-gradient(90deg, var(--st-primary), #000); content: "} body { x: y"; }`, 'shop')
  assert.deepEqual(issues, [])
  const rules = made.replace(/"[^"]*"\]/g, '"shop"]').replace(/@keyframes[^{]+\{([^{}]*\{[^{}]*\})*\}/g, '')
  const selectors = [...rules.replace(/content:"[^"]*"/g, '').matchAll(/([^{}]+)\{(?!\[)/g)].flatMap(([, list]) => list.trim().split(/,(?=\[data-canvas)/))
  assert.equal(selectors.length, 5)
  for (const selector of selectors) {
    assert.ok(selector.startsWith('[data-canvas="shop"] '), selector)
    assert.ok(selector.includes(':not(:where([data-protected],[data-protected] *))'), selector)
  }
  assert.match(made, /@keyframes v[0-9a-f]{8}-glow/)
  assert.ok(!compileCss('.a{color:red}', '"] body, [x="').css.includes('body,'), 'the id cannot open the selector')

  assert.match((await css('.a{background:url(https://evil.example)}')).data.error, /CSS line 1: url\(\) is not allowed/)
  const checked = await site('POST', '/css', { css: '.a{color:red}\n.b{position:fixed}' })
  assert.deepEqual([checked.data.styles, checked.data.issues.map(({ line }) => line)], ['', [2]])
  assert.equal((await site('GET')).data.draft.page.css, undefined, 'checking saves nothing')
})

test('CSS that was fine once is checked again each time it is shown', async () => {
  await css('.st-card { color: red }')
  await site('POST', '/publish')
  // As if the rules were laxer when this was published.
  const version = await prisma.storeSiteVersion.findFirst({ where: { storeId: happyId } })
  await prisma.storeSiteVersion.update({ where: { id: version.id }, data: { page: { ...version.page, css: 'body{display:none}</style><script>alert(1)</script>' } } })
  const page = await publicPage()
  assert.equal(page.styles, undefined)
  assert.ok(!JSON.stringify(page).includes('alert'))
  assert.ok(page.sections.length > 3, 'the page itself stays up')
})

test('size: CSS, nesting, sections, texts, uploads and repetition all have an end', async () => {
  const began = Date.now()
  assert.equal((await css(`.a{color:red}${' '.repeat(20_000)}`)).status, 400)
  assert.equal((await css('x'.repeat(200_000))).status, 413)
  for (const source of ['('.repeat(19_000), '.a{'.repeat(4900), `.a{color:${'a '.repeat(9000)}}`, '.a'.repeat(9000), '/*'.repeat(9000), `.a{color:red}`.repeat(1400), `.a{width:${'calc('.repeat(3000)}1px`, `${'.a,'.repeat(50)}.b{color:red}`]) {
    assert.ok(compileCss(source, 'x').issues.length > 0, source.slice(0, 20))
  }
  for (const source of ['.a{animation:x 0.01s infinite}', '.a{animation:x 1ms}', '.a{filter:blur(900px)}', '.a{width:99999999px}', '.a{grid-template-columns:repeat(9999,1fr)}', '.a{--my-a:var(--my-b) var(--my-b)}',
    `@keyframes x{${Array.from({ length: 50 }, (_, n) => `${n}%{opacity:1}`).join('')}}`, '@keyframes x{from{width:1px}to{width:9px}}']) assert.ok(compileCss(source, 'x').issues.length > 0, source)

  const many = Array.from({ length: 21 }, (_, n) => ({ id: `t-${n}`, type: 'text', props: {} }))
  assert.equal((await edit(({ page }) => ({ page: { ...page, sections: many } }))).status, 400)
  assert.equal((await edit(({ page }) => ({ page: { ...page, sections: many.slice(0, 20) } }))).status, 200)
  // 20 texts of 3000 letters are more than a page may weigh.
  assert.equal((await edit(({ page }) => ({ page: { ...page, sections: many.slice(0, 20).map((item) => ({ ...item, props: { text: 'x'.repeat(3000), heading: 'x'.repeat(100) } })) } }))).status, 400)

  // As text: the test itself could not write this deep.
  const deep = `${'['.repeat(45_000)}1${']'.repeat(45_000)}`
  const { draft } = (await site('GET')).data
  for (const [page, content] of [[`{"sections":[{"id":"a","type":"text","props":{"text":${deep}}}]}`, '{}'], [`{"sections":${deep}}`, '{}'], [deep, '{}'], ['{"sections":[{"id":"a","type":"text"}]}', `{"a":{"text":${deep}}}`]]) {
    const raw = `{"templateId":"studio","updatedAt":${JSON.stringify(draft.updatedAt)},"page":${page},"content":${content}}`
    assert.equal((await call('PUT', '/api/vendor/site/design', { token: happy, raw })).status, 400, raw.slice(70, 130))
  }
  assert.equal((await add({ id: 'wide', type: 'text', props: { a: Array(9000).fill(1) } })).status, 400)
  assert.equal((await add(section('text', {}, { style: { height: 1e9 } }))).status, 400)
  assert.equal((await design({ columns: 500 })).status, 400)
  assert.ok(Date.now() - began < 8000, `${Date.now() - began} ms`)

  await prisma.rateLimit.deleteMany()
  const answers = []
  for (let n = 0; n < 42; n += 1) answers.push((await site('POST', '/publish')).status)
  assert.equal(answers.at(-1), 429)
  assert.equal((await site('POST', '/publish', undefined, tech)).status, 200, 'the other store can go on')
})

test('two tabs, or an AI app and the editor: the older one is told', async () => {
  const { draft } = (await site('GET')).data
  const save = (heading) => site('PUT', '/design', { templateId: 'studio', page: draft.page, content: { hero: { heading } }, updatedAt: draft.updatedAt })
  assert.equal((await save('First')).status, 200)
  assert.equal((await save('Second')).status, 409)
  assert.equal((await site('GET')).data.draft.content.hero.heading, 'First')
  for (const updatedAt of [undefined, null, 'x', 0]) assert.equal((await site('PUT', '/design', { templateId: 'studio', page: draft.page, content: {}, updatedAt })).status, 409)
})

test('publishing checks the page again, and rolling back is for one store only', async () => {
  const problems = async () => (await site('GET', '/check')).data.problems.filter(({ level }) => level === 'error').map(({ message }) => message)
  const refusedWith = async (pattern) => {
    assert.match((await problems()).join(), pattern)
    const { status, data } = await site('POST', '/publish')
    assert.deepEqual([status, pattern.test(data.error)], [400, true], data.error)
  }
  await design({ text: '#fefefe' })
  await refusedWith(/cannot be read/)
  await design({})
  await edit(({ page }) => ({ page: { ...page, sections: page.sections.filter(({ type }) => !['products', 'featured'].includes(type)) } }))
  await refusedWith(/section with your products/)
  await add(section('new-arrivals', { heading: 'New' }, { style: { hide: 'mobile' } }))
  await refusedWith(/section with your products on phones/)
  assert.equal(await publicPage(), null)
  await add(section('new-arrivals', { heading: 'New' }))
  assert.equal((await site('POST', '/publish', { note: 'One' })).status, 200)

  await css('.st-card { opacity: .5 }')
  await site('POST', '/publish')
  await site('POST', '/publish', undefined, tech)
  const other = await publicPage('techbazaar')
  const back = await site('POST', '/versions/1/revert')
  assert.deepEqual([back.data.live.number, back.data.draft.page.css], [3, undefined])
  assert.equal((await publicPage()).styles, undefined)
  assert.deepEqual(await publicPage('techbazaar'), other)
  assert.deepEqual((await events(happyId, 'reverted')).map(({ detail }) => detail), ['Version 3, a copy of version 1'])
  assert.deepEqual((await events(happyId, 'published')).map(({ actor, detail }) => [actor, detail]), [['Happy Shop Owner', 'Version 2'], ['Happy Shop Owner', 'Version 1: One']])
})

test('AI apps design with the same tools and the same limits, and never publish', async () => {
  const guide = (await ai('get_page_guide')()).data
  assert.ok(guide.design.background && guide.sectionStyle.hide && guide.sections.some(({ type }) => type === 'banner') && guide.limits.cssBytes === 20_000)
  const { data } = await ai('update_template_design')({ design: { background: '#ffffff', primary: '#111111', columns: 6, gap: 'small' }, css: '.st-card { padding: 8px }' })
  assert.deepEqual([data.design.columns, data.css], [6, '.st-card { padding: 8px }'])
  assert.equal((await ai('update_template_design')({ design: { columns: null } })).data.design.columns, undefined)

  const banner = (await ai('add_template_section')({ type: 'banner', props: { heading: 'Christmas sale' }, position: 1 })).data
  assert.equal(banner.order[1], banner.sectionId)
  const wanted = ['header', 'hero', 'categories', banner.sectionId, 'products', 'footer']
  await ai('arrange_template_sections')({ order: wanted })
  await assert.rejects(ai('arrange_template_sections')({ order: ['hero', 'hero'] }), { status: 400 })
  await assert.rejects(ai('arrange_template_sections')({ order: ['nope'] }), { status: 404 })
  const pick = (await shop()).products[0].id
  const { sectionId } = (await ai('add_template_section')({ type: 'collection', props: { heading: 'Picks', products: [pick] } })).data
  await ai('update_template_section')({ sectionId, style: { background: '#f1f5f9', hide: 'desktop' } })
  const { draft } = (await site('GET')).data
  assert.deepEqual(draft.page.sections.map(({ id }) => id), [...wanted.slice(0, 5), sectionId, 'footer'])
  assert.deepEqual([draft.content[sectionId], draft.page.sections[5].style], [{ products: [pick] }, { hide: 'desktop', background: '#f1f5f9' }])

  // The whole page back, as get_template gave it, is no change. New text wins over what was there.
  await edit(({ content }) => ({ content: { ...content, hero: { heading: 'Typed by the owner' } } }))
  const { page } = (await ai('get_template')()).data
  await ai('update_template')({ page })
  assert.deepEqual((await ai('get_template')()).data.page, page)
  page.sections.find(({ id }) => id === 'hero').props.heading = 'Written by the app'
  await ai('update_template')({ page })
  assert.equal((await ai('get_template')()).data.page.sections.find(({ id }) => id === 'hero').props.heading, 'Written by the app')

  for (const [name, args] of [
    ['update_template_design', { css: '.a{background:url(//evil)}' }], ['update_template_design', { design: { html: 'x' } }], ['add_template_section', { type: 'checkout' }],
    ['update_template_section', { sectionId: 'hero', props: { onclick: 'x' } }], ['update_template', { page: { ...page, script: 'x' } }], ['update_template', { page: 'DROP TABLE "Store"' }],
  ]) await assert.rejects(ai(name)(args), (error) => error.status >= 400 && error.status < 500, `${name} ${JSON.stringify(args).slice(0, 50)}`)

  assert.equal((await ai('check_template')()).data.ready, true)
  assert.equal((await ai('publish_template')({})).data.waitingForOwner, true)
  assert.equal(await publicPage(), null)
  assert.equal((await site('POST', '/publish-ask', { yes: true })).status, 200)
  assert.ok((await publicPage()).sections.some(({ id }) => id === banner.sectionId))
  assert.equal((await events(happyId, 'changed'))[0].actor, 'AI assistant')
})

test('admins set the limits, take a page down and bring an older one back', async () => {
  await css('.st-card { color: red }')
  await site('POST', '/publish')
  await add(section('gallery', { heading: 'Bad pictures' }))
  await site('POST', '/publish')

  // Without CSS, at once, also on pages that are live.
  const off = await control('PUT', `/${happyId}`, { customCss: false, reason: 'Misleading' })
  assert.deepEqual([off.status, off.data.control.customCss, off.data.events[0].detail], [200, false, 'Custom CSS: off. Misleading'])
  assert.equal((await publicPage()).styles, undefined)
  assert.equal((await css('.st-card { color: blue }')).status, 403)
  assert.equal((await site('POST', '/css', { css: '' })).status, 403)
  assert.equal((await css('.st-card { color: blue }', tech)).status, 200, 'the other store still can')
  await control('PUT', `/${happyId}`, { customCss: true })
  assert.match((await publicPage()).styles, /color:red/)

  // A section that is turned off is gone from every page.
  assert.equal((await control('PUT', '/settings', { blockedSections: ['gallery'], maxSections: 12, maxCssBytes: 2000 })).status, 200)
  assert.ok(!(await publicPage()).sections.some(({ type }) => type === 'gallery'))
  assert.equal((await add(section('gallery'))).status, 403)
  assert.equal((await css(`.a{color:red}/*${'x'.repeat(2000)}*/`, tech)).status, 400)
  for (const bad of [{ maxSections: 9999 }, { maxCssBytes: 1e9 }, { blockedSections: ['play-nav'] }, { blockedSections: ['nope'] }, { customCss: 'yes' }]) assert.equal((await control('PUT', '/settings', bad)).status, 400)
  await prisma.siteSettings.deleteMany()

  // Taken down: the standard page shows, and the owner cannot put it back.
  await control('PUT', `/${happyId}`, { suspended: true })
  assert.equal(await publicPage(), null)
  assert.equal((await shop()).products.length, 5, 'the store itself stays open')
  for (const answer of [await design({ font: 'inter' }), await site('POST', '/versions/1/revert')]) assert.equal(answer.status, 403)
  assert.equal((await site('POST', '/publish')).status, 409, 'nothing new, and it could not be published')
  assert.equal((await control('POST', `/${happyId}/versions/1/revert`)).data.live.number, 3)
  assert.equal(await publicPage(), null)
  await control('PUT', `/${happyId}`, { suspended: false, customization: false })
  assert.ok(!(await publicPage()).sections.some(({ type }) => type === 'gallery'), 'version 1 again')
  assert.equal((await design({ font: 'inter' })).status, 403)
  assert.equal((await site('POST', '/versions/2/revert')).status, 403, 'the bad one stays gone')
  assert.equal((await site('PUT', '/draft', { templateId: 'studio', content: { hero: { heading: 'Texts still work' } } })).status, 200)
  await assert.rejects(ai('update_template_design')({ design: { font: 'inter' } }), { status: 403 })

  const list = (await control('GET')).data
  assert.deepEqual(list.stores.map(({ slug, live }) => [slug, live]), [['happyshop', 3], ['techbazaar', null]])
  assert.equal((await control('GET', '/none')).status, 404)
  assert.equal((await control('PUT', '/none', { suspended: true })).status, 404)
})

test('the shop works as before with a designed page: list, search, cart, checkout and stock', async () => {
  await css('.st-card { opacity: .9 }')
  await site('POST', '/publish')
  const { products, bestSellers } = await shop()
  const [product] = products
  assert.ok((await call('GET', '/api/products')).data.length >= products.length)
  assert.equal((await call('GET', `/api/products/${product.id}`)).status, 200)
  await call('PUT', '/api/cart', { token: customer, body: { cart: { [product.id]: 1 } } })
  const quote = await call('POST', '/api/cart/quote', { token: customer, body: { cart: { [product.id]: 1 } } })
  const { id: addressId } = await prisma.address.findFirst()
  const order = await call('POST', '/api/orders', { token: customer, body: { addressId, paymentMethod: 'COD', expectedTotal: quote.data.total } })
  assert.equal(order.status, 201)
  assert.ok(!bestSellers.includes(product.id) && (await shop()).bestSellers.includes(product.id))
  assert.equal((await call('GET', '/api/vendor/orders', { token: happy })).status, 200)
  // A trial or a plan that ends does not take the page down, as before.
  await prisma.subscription.update({ where: { storeId: happyId }, data: { currentPeriodEnd: new Date(Date.now() - DAY) } })
  assert.ok(await publicPage())
  await prisma.subscription.update({ where: { storeId: happyId }, data: { currentPeriodEnd: new Date(Date.now() + 30 * DAY) } })
})

test('contrast', () => {
  assert.equal(Math.round(contrast('#000000', '#ffffff')), 21)
  assert.equal(contrast('#777777', '#777777'), 1)
})
