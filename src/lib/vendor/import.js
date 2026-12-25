// Products and stock from a spreadsheet (CSV). The file is read the same way twice: once to show
// what it would do, and again to do it for some of its rows. ctx is the one of products.js.
import { addStoreCategory } from '../categories.js'
import { parseCsv, toCsv } from '../csv.js'
import { AppError } from '../http.js'
import { getEffectivePlan, withStoreLock } from '../plans.js'
import { prisma } from '../prisma.js'
import { integer, money } from '../validate.js'
import { DETAIL_KEYS, optionLabel, optionsInclude, parseOptions } from '../variants.js'
import { changeStock, checkCategory, createProduct, parseProduct, updateProduct } from './products.js'

const MAX_ROWS = 2000
// One request saves at most this many rows, so that it ends before a proxy gives up on it.
const MAX_AT_ONCE = 50
const EXAMPLE = /^example:/i

// The first name is what our own files say. A column can also be called by the others.
const columns = {
  products: {
    id: ['ID', 'Product ID'],
    name: ['Name', 'Product', 'Product name', 'Title'],
    description: ['Description'],
    category: ['Category'],
    mrp: ['Actual price', 'MRP', 'Regular price', 'Compare at price'],
    price: ['Offer price', 'Price', 'Sale price', 'Selling price'],
    quantity: ['Quantity', 'Stock', 'Qty'],
    sku: ['SKU'],
    lowStockThreshold: ['Low stock level'],
    published: ['Published'],
    colors: ['Colors', 'Colours'],
    sizes: ['Sizes'],
    images: ['Image links', 'Images', 'Image'],
    brand: ['Brand'],
    material: ['Material'],
    weight: ['Weight'],
    dimensions: ['Dimensions'],
    care: ['Care'],
    inTheBox: ['In the box'],
  },
  inventory: {
    id: ['ID', 'Product ID'],
    sku: ['SKU'],
    name: ['Product', 'Name', 'Product name'],
    color: ['Color', 'Colour'],
    size: ['Size'],
    inStock: ['In stock'],
    quantity: ['New quantity', 'Quantity', 'Stock', 'Qty'],
    adjust: ['Change', 'Adjustment'],
    lowStockThreshold: ['Low stock level'],
  },
}
const titles = (kind, skip = []) => Object.entries(columns[kind]).filter(([key]) => !skip.includes(key)).map(([, names]) => names[0])

const lower = (value) => String(value ?? '').trim().toLowerCase()
const plain = (value) => lower(value).replace(/[^\p{L}\p{N}]/gu, '')
const list = (value) => value.split(/[,;|\n]/).map((part) => part.trim()).filter(Boolean)
const sameList = (a, b) => JSON.stringify(a.map(lower).sort()) === JSON.stringify(b.map(lower).sort())

// "1,20,000.50" and "Rs. 1200" are fine. "1.200,50" stays as it is and is refused: it could be either.
function number(value) {
  const amount = value.replace(/^[^\d.,+-]+\.?\s*/, '')
  return /^\d{1,3}(,\d{2,3})*,\d{3}(\.\d+)?$/.test(amount) ? amount.replaceAll(',', '') : amount
}

// [{ row, cells: { name: 'Mug' } }], with the row number of the spreadsheet and only the cells that
// have something in them, and the columns nobody knows.
function readRows(kind, csv) {
  const [head, ...rows] = parseCsv(csv)
  const known = Object.entries(columns[kind])
  const keys = head.map((title) => known.find(([, names]) => names.some((name) => plain(name) === plain(title)))?.[0])
  const twice = keys.find((key, index) => key && keys.indexOf(key) !== index)
  if (twice) throw new AppError(400, `The file has two columns for ${columns[kind][twice][0]}. Remove one.`)
  if (!['id', 'sku', 'name'].some((key) => keys.includes(key))) {
    throw new AppError(400, `The first row must have the names of the columns, such as ${titles(kind).slice(0, 4).join(', ')}. Start from our file.`)
  }
  const filled = rows
    .map((cells, index) => ({ row: index + 2, cells: Object.fromEntries(keys.flatMap((key, at) => (key && cells[at] ? [[key, cells[at]]] : []))) }))
    .filter(({ cells }) => Object.keys(cells).length)
  if (!filled.length) throw new AppError(400, 'The file has no rows below the names of the columns')
  if (filled.length > MAX_ROWS) throw new AppError(400, `A file can have up to ${MAX_ROWS} rows. Split it into smaller ones.`)
  return { rows: filled, unknown: head.filter((title, index) => title && !keys[index]) }
}

// Finds the product a row is about, by ID or SKU, or by its name when only one has it.
async function finder({ store }) {
  const products = await prisma.product.findMany({ where: { storeId: store.id }, include: optionsInclude })
  const by = (key) => {
    const groups = new Map()
    for (const product of products.filter((item) => item[key])) {
      const value = key === 'id' ? product.id : lower(product[key])
      groups.set(value, [...(groups.get(value) ?? []), product])
    }
    return groups
  }
  const [ids, skus, names] = [by('id'), by('sku'), by('name')]
  return {
    products,
    bySku: (sku) => skus.get(lower(sku))?.[0],
    byName: (name) => names.get(lower(name)) ?? [],
    find({ id, sku }) {
      if (id) {
        const found = ids.get(id)?.[0]
        if (!found) throw new AppError(400, 'You have no product with this ID. Leave the ID empty for a new product.')
        return found
      }
      return sku && skus.get(lower(sku))?.[0]
    },
  }
}

// Runs work for every row. What it throws becomes the problem of that row.
function planRows(rows, work) {
  return rows.map(({ row, cells }) => {
    const plan = { row, name: cells.name ?? cells.sku ?? cells.id ?? '' }
    try {
      if (EXAMPLE.test(plan.name)) return { ...plan, action: 'same', text: 'The example of our file' }
      return { ...plan, ...work(cells) }
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      return { ...plan, action: 'skip', problem: error.message }
    }
  })
}

function once(seen, key) {
  if (seen.has(key)) throw new AppError(400, 'This is in the file twice')
  seen.add(key)
}

function yesNo(value) {
  if (/^(yes|y|true|1)$/i.test(value)) return true
  if (/^(no|n|false|0)$/i.test(value)) return false
  throw new AppError(400, 'Published must be yes or no')
}

// "Red #dc2626, Blue #2563eb"
const readColors = (value) => list(value).map((part) => {
  const [, name, hex] = part.match(/^(.+?)\s*\(?(#[0-9a-f]{6})\)?$/i) ?? []
  if (!name) throw new AppError(400, `Write each color with its code, such as Red #dc2626. "${part}" has none.`)
  return { name, hex, images: [] }
})

const labels = {
  name: 'name', description: 'description', category: 'category', mrp: 'actual price', price: 'offer price', sku: 'SKU',
  lowStockThreshold: 'low stock level', published: 'published', images: 'images', details: 'details',
}

async function planProducts(ctx, rows) {
  const { store } = ctx
  const { products, find, bySku, byName } = await finder(ctx)
  const plan = await getEffectivePlan(store.id)
  const wanted = [...new Set(rows.flatMap(({ cells }) => cells.category ?? []))]
  const found = await prisma.category.findMany({
    where: { OR: wanted.map((name) => ({ name: { equals: name, mode: 'insensitive' } })) },
    include: { stores: { where: { storeId: store.id } } },
  })
  const own = new Set(products.map((product) => product.category))
  const seen = new Set()
  let count = products.length

  return planRows(rows, (cells) => {
    const existing = find(cells)
    const body = {}
    for (const key of ['name', 'description', 'sku']) if (cells[key]) body[key] = cells[key]
    for (const key of ['mrp', 'price', 'lowStockThreshold']) if (cells[key]) body[key] = number(cells[key])
    if (cells.published) body.published = yesNo(cells.published)
    // A link can have a comma in it.
    if (cells.images) body.images = cells.images.split(/[\s|]+/).filter(Boolean)
    const details = Object.fromEntries(DETAIL_KEYS.filter((key) => cells[key]).map((key) => [key, cells[key]]))
    if (Object.keys(details).length) body.details = { ...existing?.details, ...details }

    const known = cells.category && found.find(({ name }) => lower(name) === lower(cells.category))
    const category = cells.category && (known ?? { name: cells.category, sizes: [] })
    const isNew = category && !(known && (known.isShared || known.stores.length || own.has(known.name)))
    if (category) body.category = category.name

    if (cells.sku && bySku(cells.sku) && bySku(cells.sku) !== existing) throw new AppError(400, 'Another product of yours has this SKU')
    once(seen, existing?.id ?? (cells.sku ? `sku ${lower(cells.sku)}` : `name ${lower(cells.name)}`))

    if (existing) {
      const colors = cells.colors && readColors(cells.colors).map(({ name }) => name)
      if ((colors && !sameList(colors, existing.colors.map(({ name }) => name))) || (cells.sizes && !sameList(list(cells.sizes), existing.sizes))) {
        throw new AppError(400, 'Change the colors and sizes on the product itself')
      }
      const data = parseProduct(body, store, existing)
      if (category) checkCategory({ ...category, isShared: true }, data, {}, existing)
      const text = (value) => JSON.stringify(value && typeof value === 'object' && !Array.isArray(value) ? DETAIL_KEYS.map((key) => value[key] ?? '') : value)
      const changed = Object.keys(data).filter((key) => text(data[key]) !== text(existing[key]))
      const base = { name: cells.name ?? existing.name, existing: existing.id }
      if (!changed.length) return { ...base, action: 'same', text: 'Nothing changes' }
      return {
        ...base,
        action: 'update',
        text: `New ${changed.map((key) => labels[key]).join(', ')}`,
        body: Object.fromEntries(changed.map((key) => [key, data[key]])),
        category: isNew && changed.includes('category') ? category.name : null,
      }
    }

    if (!cells.sku && byName(cells.name).length) throw new AppError(400, 'You already have a product with this name. To change it, start from the file with your products. To add another one, give it a SKU.')
    // One price is enough.
    const only = cells.mrp ? !cells.price && body.mrp : body.price
    if (only !== false) money(only ?? '', 'Price', store.currency.decimalPlaces)
    body.mrp ??= body.price
    body.price ??= body.mrp
    body.quantity = number(cells.quantity ?? '0')
    if (cells.colors) body.colors = readColors(cells.colors)
    if (cells.sizes) body.sizes = list(cells.sizes)
    const data = parseProduct(body, store)
    const options = parseOptions(body)
    if (data.quantity && (body.colors?.length || body.sizes?.length)) {
      throw new AppError(400, 'Leave the quantity of a product with colors or sizes empty. Afterwards set it for each one on the inventory page.')
    }
    checkCategory({ ...category, isShared: true }, data, options)
    if (plan.maxProducts != null && count >= plan.maxProducts) throw new AppError(403, `Your ${plan.name} plan allows ${plan.maxProducts} products`)
    count += 1
    return { action: 'create', text: data.category, body, category: isNew ? category.name : null }
  })
}

async function planInventory(ctx, rows) {
  const { find, byName } = await finder(ctx)
  const seen = new Set()
  return planRows(rows, (cells) => {
    let product = find(cells)
    if (!product && !cells.sku) {
      const named = byName(cells.name)
      if (named.length > 1) throw new AppError(400, 'More than one product has this name. Use its SKU or ID.')
      product = named[0]
    }
    if (!product) throw new AppError(400, cells.sku ? 'You have no product with this SKU' : 'You have no product with this name')

    const { variants, colors } = product
    let current = product.quantity
    let entry = {}
    const moves = cells.quantity !== undefined || cells.adjust !== undefined
    if (cells.color || cells.size || (variants.length && moves)) {
      if (!variants.length) throw new AppError(400, 'This product has no colors or sizes')
      const variant = variants.find(({ colorId, size }) => lower(colors.find(({ id }) => id === colorId)?.name) === lower(cells.color) && lower(size) === lower(cells.size))
      if (!variant) throw new AppError(400, cells.color || cells.size ? `This product has no ${optionLabel(cells.color, cells.size)}` : 'This product has colors or sizes. Fill in which one.')
      current = variant.quantity
      entry = { color: cells.color, size: cells.size }
    }
    const option = optionLabel(entry.color, entry.size)
    once(seen, `${product.id} ${lower(option)}`)

    if (cells.quantity !== undefined && cells.adjust !== undefined) throw new AppError(400, 'Fill in New quantity or Change, not both')
    const body = {}
    const told = []
    if (moves) {
      const move = cells.quantity !== undefined
        ? { quantity: integer(number(cells.quantity), 'New quantity') }
        : { adjust: integer(number(cells.adjust), 'Change', { min: -1_000_000 }) }
      const after = move.quantity ?? current + move.adjust
      if (after < 0) throw new AppError(400, `Stock cannot go below 0. There are ${current}.`)
      if (after !== current) {
        Object.assign(body, option ? { stock: [{ ...entry, ...move }] } : move)
        told.push(`${current} → ${after}`)
      }
    }
    if (cells.lowStockThreshold !== undefined) {
      const level = integer(number(cells.lowStockThreshold), 'Low stock level')
      if (level !== product.lowStockThreshold) {
        body.lowStockThreshold = level
        told.push(`low at ${level}`)
      }
    }
    const base = { name: [product.name, option].filter(Boolean).join(', '), existing: product.id }
    return told.length ? { ...base, action: 'update', text: told.join(', '), body } : { ...base, action: 'same', text: 'Nothing changes' }
  })
}

const plans = { products: planProducts, inventory: planInventory }

export async function previewImport(ctx, kind, csv) {
  const { rows, unknown } = readRows(kind, csv)
  const planned = await plans[kind](ctx, rows)
  return {
    rows: planned.map(({ row, name, action, text, problem }) => ({ row, name: name.slice(0, 150), action, text, problem })),
    newCategories: [...new Map(planned.flatMap(({ category }) => (category ? [[lower(category), category]] : []))).values()],
    unknown,
    atOnce: MAX_AT_ONCE,
  }
}

async function addCategory(ctx, name) {
  try {
    return await withStoreLock(ctx.store.id, (tx) => addStoreCategory(tx, ctx.store.id, name, ''))
  } catch (error) {
    // An earlier row made it.
    if (error.message !== 'You already have that category') throw error
    return (await prisma.category.findFirstOrThrow({ where: { name: { equals: name, mode: 'insensitive' } } })).name
  }
}

// Saves these rows of the file, each on its own: one that fails does not stop the others.
export async function runImport(ctx, kind, csv, wanted) {
  if (!Array.isArray(wanted) || !wanted.length || wanted.length > MAX_AT_ONCE) throw new AppError(400, `Choose up to ${MAX_AT_ONCE} rows`)
  const { rows } = readRows(kind, csv)
  const planned = (await plans[kind](ctx, rows)).filter(({ row }) => wanted.includes(row))
  const results = []
  for (const { row, name, action, body, problem, category, existing } of planned) {
    const result = { row, name: name.slice(0, 150), action }
    try {
      if (category) body.category = await addCategory(ctx, category)
      if (action === 'create') await createProduct(ctx, body)
      else if (action === 'update') await (kind === 'products' ? updateProduct : changeStock)(ctx, existing, body)
      else if (problem) result.problem = problem
    } catch (error) {
      if (error.code === 'P2002') result.problem = 'Another product of yours has this SKU'
      else if (error instanceof AppError) result.problem = error.message
      else {
        console.error('[Yetiwize import]', error)
        result.problem = 'This row could not be saved. Try it again.'
      }
    }
    results.push(result.problem ? { ...result, action: 'skip' } : result)
  }
  return { results }
}

// A file to start from: an example, or what the store has now.
export async function importFile(ctx, kind, { example } = {}) {
  if (kind === 'products' && example) {
    const row = ['Example: Cotton T-shirt', 'Soft cotton, for every day', 'Clothing', 1200, 990, 25, 'TS-001', 5, 'yes', '', '', 'https://example.com/shirt.jpg', 'Yeti', 'Cotton', '', '', '', '']
    return toCsv([titles(kind, ['id']), row])
  }
  const products = await prisma.product.findMany({ where: { storeId: ctx.store.id }, include: optionsInclude, orderBy: { name: 'asc' } })
  if (kind === 'products') {
    // No quantity: it would be old by the time the file comes back.
    return toCsv([titles(kind, ['quantity']), ...products.map((product) => [
      product.id, product.name, product.description, product.category, product.mrp, product.price, product.sku, product.lowStockThreshold,
      product.published ? 'yes' : 'no', product.colors.map(({ name, hex }) => `${name} ${hex}`).join(', '), product.sizes.join(', '),
      product.images.join(' '), ...DETAIL_KEYS.map((key) => product.details?.[key]),
    ])])
  }
  return toCsv([titles(kind), ...products.flatMap((product) => {
    const line = (color, size, quantity) => [product.id, product.sku, product.name, color, size, quantity, '', '', product.lowStockThreshold]
    if (!product.variants.length) return [line('', '', product.quantity)]
    const colors = product.colors.length ? product.colors : [null]
    return colors.flatMap((color) => (product.sizes.length ? product.sizes : [null]).flatMap((size) => {
      const variant = product.variants.find((item) => item.colorId === (color?.id ?? null) && item.size === size)
      return variant ? [line(color?.name, size, variant.quantity)] : []
    }))
  })])
}
