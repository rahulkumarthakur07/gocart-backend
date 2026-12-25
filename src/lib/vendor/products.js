// What a store does with its products. The dashboard's routes and the AI tools (lib/mcp) both
// use these. ctx is { store, staff }, as on a request: staff limits what is allowed, and is
// not set for the owner.
import { serializeVendorProduct } from '../catalog.js'
import { AppError } from '../http.js'
import { removeUnused } from '../images.js'
import { byStock, has, yesNo } from '../lists.js'
import { assertCanAddProduct, withStoreLock } from '../plans.js'
import { prisma } from '../prisma.js'
import { allows } from '../staff.js'
import { bool, imageList, integer, money, text } from '../validate.js'
import { optionsInclude, parseDetails, parseOptions, saveProduct } from '../variants.js'

export function parseProduct(body, store, existing) {
  const places = store.currency.decimalPlaces
  const data = {}
  const has = (field) => !existing || body[field] !== undefined
  if (has('name')) data.name = text(body.name, 'Name', 150)
  if (has('description')) data.description = text(body.description, 'Description', 5000)
  if (has('category')) data.category = text(body.category, 'Category', 60)
  if (has('mrp')) data.mrp = money(body.mrp, 'Actual price', places)
  if (has('price')) data.price = money(body.price, 'Offer price', places)
  if (has('quantity')) data.quantity = integer(body.quantity ?? 0, 'Quantity')
  if (body.lowStockThreshold !== undefined) {
    data.lowStockThreshold = integer(body.lowStockThreshold, 'Low stock level')
  }
  if (body.sku !== undefined) data.sku = String(body.sku ?? '').trim().slice(0, 60) || null
  if (body.published !== undefined) data.published = bool(body.published, 'published')
  if (body.images !== undefined) data.images = imageList(body.images, 'A product')
  if (body.details !== undefined) data.details = parseDetails(body.details)
  if ((data.price ?? existing?.price) > (data.mrp ?? existing?.mrp)) {
    throw new AppError(400, 'Offer price cannot be higher than the actual price')
  }
  return data
}

async function assertCategory(data, options, storeId, existing) {
  if (data.category === undefined && !options.sizes) return
  const category = await prisma.category.findUnique({
    where: { name: data.category ?? existing.category },
    include: { stores: { where: { storeId } } },
  })
  checkCategory(category, data, options, existing)
}

// Sizes come from the product's category. A size the product already has may stay, even if an
// admin took it off the list since. Puts the sizes in the category's order.
export function checkCategory(category, data, options, existing) {
  // Not one that only another store has.
  if (!category || !(category.isShared || category.stores?.length || category.name === existing?.category)) throw new AppError(400, 'Choose a category from the list')

  const moved = category.name !== existing?.category
  const kept = moved ? [] : (existing?.sizes ?? [])
  const allowed = [...category.sizes, ...kept.filter((size) => !category.sizes.includes(size))]
  const sizes = options.sizes ?? existing?.sizes ?? []
  const wrong = sizes.find((size) => !allowed.includes(size))
  if (wrong) throw new AppError(400, `${category.name} has no size ${wrong}`)
  if (options.sizes) options.sizes = allowed.filter((size) => sizes.includes(size))
}

export async function findProduct({ store }, id) {
  const product = await prisma.product.findFirst({ where: { id: String(id), storeId: store.id } })
  if (!product) throw new AppError(404, 'Product not found')
  return product
}

const allImages = (product) => [...product.images, ...product.colors.flatMap((color) => color.images)]
export const productImages = async (id) => allImages(await prisma.product.findUniqueOrThrow({ where: { id }, include: optionsInclude }))

const inTransaction = (fn) => prisma.$transaction(fn, { maxWait: 10_000, timeout: 20_000 })

const byProduct = {
  created: (dir) => ({ createdAt: dir }),
  name: (dir) => ({ name: dir }),
  category: (dir) => ({ category: dir }),
  sku: (dir) => ({ sku: { sort: dir, nulls: 'last' } }),
  mrp: (dir) => ({ mrp: dir }),
  price: (dir) => ({ price: dir }),
  quantity: (dir) => ({ quantity: dir }),
  lowStockThreshold: (dir) => ({ lowStockThreshold: dir }),
}

// For loadList() and sendList().
export function productList({ store }) {
  const where = { storeId: store.id }
  return {
    model: 'product',
    args: { include: optionsInclude },
    where,
    search: (q) => ['name', 'category', 'description', 'sku'].map((column) => ({ [column]: has(q) })),
    filters: { stock: byStock, category: (category) => ({ category }), published: yesNo({ published: true }, { published: false }) },
    sorts: byProduct,
    sort: ['created', 'desc'],
    map: (products) => products.map((product) => serializeVendorProduct(product, store.currency)),
    extra: async () => ({
      categories: (await prisma.product.findMany({ where, distinct: ['category'], select: { category: true }, orderBy: { category: 'asc' } })).map((row) => row.category),
    }),
  }
}

export async function createProduct(ctx, body) {
  const { quantity, ...data } = parseProduct(body, ctx.store)
  const options = parseOptions(body)
  await assertCategory(data, options, ctx.store.id)
  const product = await withStoreLock(ctx.store.id, async (tx) => {
    await assertCanAddProduct(ctx.store.id, tx)
    const { id } = await tx.product.create({ data: { images: [], ...data, storeId: ctx.store.id } })
    return saveProduct(tx, id, { quantity }, { options })
  })
  return serializeVendorProduct(product, ctx.store.currency)
}

// keepFiles leaves replaced images on disk, so that the change can be undone.
export async function updateProduct(ctx, id, body, { keepFiles = false } = {}) {
  const product = await findProduct(ctx, id)
  const imagesBefore = await productImages(product.id)
  const data = parseProduct(body, ctx.store, product)
  const options = parseOptions(body)
  const mayMoveStock = allows(ctx, 'inventory.write')
  if (!mayMoveStock && data.lowStockThreshold !== undefined && data.lowStockThreshold !== product.lowStockThreshold) {
    throw new AppError(403, 'You do not have permission to change stock')
  }
  await assertCategory(data, options, ctx.store.id, product)
  // Like on the inventory route: adjust moves the count of a product without options.
  const adjust = integer(body.adjust ?? 0, 'Adjustment', { min: -1_000_000 })
  const updated = await inTransaction((tx) => saveProduct(tx, product.id, data, { options, adjust, mayMoveStock }))
  if (!keepFiles) await removeUnused(imagesBefore, allImages(updated))
  return serializeVendorProduct(updated, ctx.store.currency)
}

// check(product) runs once the row is locked, and may throw.
export async function changeStock(ctx, id, body, { check } = {}) {
  const product = await findProduct(ctx, id)
  const data = {}
  if (body.lowStockThreshold !== undefined) {
    data.lowStockThreshold = integer(body.lowStockThreshold, 'Low stock level')
  }
  let adjust = 0
  if (body.adjust !== undefined) {
    adjust = integer(body.adjust, 'Adjustment', { min: -1_000_000 })
  } else if (body.quantity !== undefined) {
    data.quantity = integer(body.quantity, 'Quantity')
  }
  const { stock } = parseOptions({ stock: body.stock })
  const updated = await inTransaction((tx) => saveProduct(tx, product.id, data, { options: { stock }, adjust, check }))
  return serializeVendorProduct(updated, ctx.store.currency)
}
