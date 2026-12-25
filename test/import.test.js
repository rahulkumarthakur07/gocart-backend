import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { parseCsv, toCsv } from '../src/lib/csv.js'
import { call, login, prisma, stop } from './setup.js'

let token, other, store
const file = async (kind, query = '') => parseCsv((await call('GET', `/api/vendor/import/${kind}${query}`, { token })).data.csv)
const preview = async (kind, rows, as = token) => call('POST', `/api/vendor/import/${kind}/preview`, { token: as, body: { csv: typeof rows === 'string' ? rows : toCsv(rows) } })
const run = async (kind, rows, wanted) => {
  const csv = typeof rows === 'string' ? rows : toCsv(rows)
  const { status, data } = await call('POST', `/api/vendor/import/${kind}`, { token, body: { csv, rows: wanted ?? parseCsv(csv).slice(1).map((_, index) => index + 2) } })
  assert.equal(status, 200, JSON.stringify(data))
  return data.results
}
const get = (name) => prisma.product.findFirst({ where: { storeId: store.id, name }, include: { colors: true, variants: true, movements: { orderBy: { id: 'asc' } } } })
const HEAD = ['Name', 'Description', 'Category', 'MRP', 'Price', 'Quantity', 'SKU']

before(async () => {
  token = await login('happyshop@gocart.local', 'Vendor123!')
  other = await login('techbazaar@gocart.local', 'Vendor123!')
  store = await prisma.store.findUnique({ where: { username: 'happyshop' } })
})
after(stop)

test('files of every kind of spreadsheet are read', () => {
  assert.deepEqual(parseCsv('\uFEFFa;b\r\n"x;1\n""2""";3\r\n'), [['a', 'b'], ['x;1\n"2"', '3'], ['']])
  assert.deepEqual(parseCsv('a\tb\nनेपाल\t5" pipe'), [['a', 'b'], ['नेपाल', '5" pipe']])
  assert.deepEqual(parseCsv(toCsv([['=1+1', '-5', "it's"]])), [['=1+1', '-5', "it's"]])
  assert.ok(toCsv([['=1+1']]).includes("'=1+1"))
  assert.throws(() => parseCsv('a,"b'), /never closed/)
})

test('products are shown first, and saved only after that', async () => {
  const before = await prisma.product.count({ where: { storeId: store.id } })
  const rows = [
    [...HEAD, 'Published', 'Brand', 'Image links', 'Shelf'],
    ['Bulk mug', 'A mug, "large"', 'kitchenware bulk', '1,200', 'Rs. 990.50', '12', 'BM-1', 'no', 'Yeti', 'https://example.com/a,b.jpg https://example.com/c.jpg', 'x'],
    ['Bulk bowl', 'A bowl', 'Kitchenware Bulk', '', '500', '', '', '', '', '', ''],
    ['', 'No name', 'Kitchenware bulk', '5', '5', '1', ''],
    ['Bad price', 'x', 'Kitchenware bulk', '1.200,50', '5', '1', ''],
    ['Higher', 'x', 'Kitchenware bulk', '5', '6', '1', ''],
    ['Bulk mug 2', 'x', 'Kitchenware bulk', '5', '5', '1', 'bm-1'],
    ['Example: x', '', '', '', '', '', ''],
  ]
  const { status, data } = await preview('products', rows)
  assert.equal(status, 200, JSON.stringify(data))
  assert.deepEqual(data.rows.map(({ action }) => action), ['create', 'create', 'skip', 'skip', 'skip', 'skip', 'same'])
  assert.match(data.rows[2].problem, /Name is required/)
  assert.match(data.rows[3].problem, /Actual price must be/)
  assert.match(data.rows[4].problem, /cannot be higher/)
  assert.match(data.rows[5].problem, /twice/)
  assert.deepEqual([data.rows[2].row, data.unknown], [4, ['Shelf']])
  assert.equal(data.newCategories.length, 1)
  assert.equal(await prisma.product.count({ where: { storeId: store.id } }), before)

  const results = await run('products', rows)
  assert.deepEqual(results.map(({ action }) => action), data.rows.map(({ action }) => action))
  const mug = await get('Bulk mug')
  assert.deepEqual([mug.mrp, mug.price, mug.quantity, mug.sku, mug.published, mug.details.brand], [1200, 990.5, 12, 'BM-1', false, 'Yeti'])
  assert.deepEqual(mug.images, ['https://example.com/a,b.jpg', 'https://example.com/c.jpg'])
  assert.equal(mug.movements.length, 1)
  const bowl = await get('Bulk bowl')
  assert.deepEqual([bowl.mrp, bowl.price, bowl.quantity, bowl.category], [500, 500, 0, mug.category])
  // The same file again makes nothing twice, and leaves the stock alone.
  await prisma.product.update({ where: { id: mug.id }, data: { quantity: 3 } })
  const again = await run('products', rows)
  assert.deepEqual(again.slice(0, 2).map(({ action }) => action), ['same', 'skip'])
  assert.equal((await get('Bulk mug')).quantity, 3)
  assert.equal(await prisma.product.count({ where: { storeId: store.id } }), before + 2)
})

test('the file with the own products changes only what was edited', async () => {
  const rows = await file('products')
  assert.ok(!rows[0].includes('Quantity'))
  const untouched = (await preview('products', rows)).data.rows
  assert.deepEqual([...new Set(untouched.map(({ action }) => action))], ['same'], JSON.stringify(untouched.filter(({ action }) => action !== 'same')))
  const at = rows.findIndex((row) => row.includes('Bulk mug'))
  rows[at][rows[0].indexOf('Offer price')] = '900'
  rows[at][rows[0].indexOf('Material')] = 'Clay'
  const [result] = (await preview('products', [rows[0], rows[at]])).data.rows
  assert.deepEqual([result.action, result.text], ['update', 'New offer price, details'])
  await run('products', [rows[0], rows[at]])
  const mug = await get('Bulk mug')
  assert.deepEqual([mug.price, mug.details], [900, { brand: 'Yeti', material: 'Clay' }])
  // The products of another store cannot be reached.
  assert.match((await preview('products', [rows[0], rows[at]], other)).data.rows[0].problem, /no product with this ID/)
})

test('sizes, colors and then their stock', async () => {
  await prisma.category.create({ data: { name: 'Bulk wear', sizes: ['S', 'M', 'L'] } })
  const head = [...HEAD, 'Colors', 'Sizes']
  const bad = (await preview('products', [head, ['Shirt', 'x', 'Bulk wear', '9', '9', '5', '', 'Red #dc2626', 'M'], ['Shirt B', 'x', 'Bulk wear', '9', '9', '', '', 'Red', 'M'], ['Shirt C', 'x', 'Bulk wear', '9', '9', '', '', '', 'XXL']])).data.rows
  assert.match(bad[0].problem, /inventory page/)
  assert.match(bad[1].problem, /with its code/)
  assert.match(bad[2].problem, /no size XXL/)
  await run('products', [head, ['Shirt', 'x', 'Bulk wear', '9', '9', '', 'SH-1', 'Red #dc2626, Blue #2563eb', 'M, S']])
  const shirt = await get('Shirt')
  assert.deepEqual([shirt.sizes, shirt.variants.length], [['S', 'M'], 4])

  const stock = await file('inventory')
  const col = (title) => stock[0].indexOf(title)
  const lines = stock.filter((row) => row.includes('Shirt'))
  assert.equal(lines.length, 4)
  lines[0][col('New quantity')] = '7'
  lines[1][col('Change')] = '+3'
  lines[2][col('Change')] = '-1'
  const seen = (await preview('inventory', [stock[0], ...lines])).data.rows
  assert.deepEqual(seen.map(({ action, text }) => [action, text]), [['update', '0 → 7'], ['update', '0 → 3'], ['skip', undefined], ['same', 'Nothing changes']])
  assert.match(seen[2].problem, /below 0/)
  await run('inventory', [stock[0], ...lines])
  const after = await get('Shirt')
  assert.deepEqual([after.quantity, after.movements.map(({ change }) => change)], [10, [7, 3]])
})

test('stock by SKU or name, and what is wrong with it', async () => {
  const rows = (await preview('inventory', [
    ['SKU', 'Name', 'Size', 'Quantity', 'Change', 'Low stock level'],
    ['bm-1', '', '', '20', '', '4'], ['', 'bulk bowl', '', '', '5', ''], ['SH-1', '', '', '4', '', ''], ['SH-1', '', 'XL', '4', '', ''],
    ['nope', '', '', '1', '', ''], ['BM-1', '', '', '1', '', ''], ['', 'Bulk bowl', 'M', '1', '', ''],
  ])).data.rows
  assert.deepEqual(rows.map(({ action }) => action), ['update', 'update', 'skip', 'skip', 'skip', 'skip', 'skip'])
  assert.equal(rows[0].text, '3 → 20, low at 4')
  assert.match(rows[2].problem, /Fill in which one/)
  assert.match(rows[5].problem, /twice/)
  assert.match((await preview('inventory', [['SKU', 'New quantity', 'Change'], ['BM-1', '2', '3']])).data.rows[0].problem, /not both/)
})

test('the limit of the plan, permissions and wrong files', async () => {
  const count = await prisma.product.count({ where: { store: { username: 'techbazaar' } } })
  const { data } = await preview('products', [HEAD, ...Array.from({ length: 25 }, (_, n) => [`Tech ${n}`, 'x', 'Bulk wear', '5', '5', '1', ''])], other)
  assert.equal(data.rows.filter(({ action }) => action === 'create').length, 20 - count)
  assert.match(data.rows.at(-1).problem, /allows 20 products/)

  assert.equal((await preview('products', [HEAD, HEAD], await login('customer@gocart.local', 'Customer123!'))).status, 403)
  assert.equal((await call('GET', '/api/vendor/import/products')).status, 401)
  assert.match((await preview('products', 'one,two\n1,2')).data.error, /names of the columns/)
  assert.match((await preview('products', 'Name,Title\n1,2')).data.error, /two columns/)
  assert.match((await preview('products', 'Name')).data.error, /no rows/)
  assert.equal((await call('POST', '/api/vendor/import/products', { token, body: { csv: 'Name\nx', rows: Array(51).fill(2) } })).status, 400)
  const large = await preview('products', [HEAD, ...Array.from({ length: 1500 }, (_, n) => [`Large ${n}`, 'x'.repeat(500), 'Bulk wear', '5', '5', '1', ''])])
  assert.deepEqual([large.status, large.data.rows?.length], [200, 1500])
  const prices = (await preview('products', [['Name', 'Description', 'Category', 'Price'], ['One', 'x', 'Bulk wear', 'abc'], ['Two', 'x', 'Bulk wear', '']])).data.rows
  for (const { problem } of prices) assert.match(problem, /^Price must be/)
  const [example] = (await preview('products', await file('products', '?example=1'))).data.rows
  assert.equal(example.action, 'same')
})
