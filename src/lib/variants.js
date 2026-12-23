// Colors and sizes. A product without them keeps its stock in Product.quantity. A product
// with them has one ProductVariant per combination, and Product.quantity is their sum.
// Everything that changes stock locks the product row first, so the two always agree.
import { AppError } from './http.js'
import { imageList, integer, text } from './validate.js'

export const optionsInclude = {
  colors: { select: { id: true, name: true, hex: true, images: true }, orderBy: [{ position: 'asc' }, { id: 'asc' }] },
  variants: { select: { id: true, colorId: true, size: true, quantity: true } },
}

export const DETAIL_KEYS = ['brand', 'material', 'weight', 'dimensions', 'care', 'inTheBox']

const MAX_COLORS = 12
const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase()
const labelOf = (color, size) => [color, size].filter(Boolean).join(' / ') || null

export const optionLabel = labelOf

// A cart holds "productId" or "productId:variantId".
export const cartKey = (productId, variantId) => (variantId ? `${productId}:${variantId}` : productId)
export function parseCartKey(key) {
  const [productId, variantId] = key.split(':')
  return { productId, variantId: variantId || null }
}

// What a cart line stands for right now: the chosen variant, how many are left, and a problem
// if the choice is missing or gone. The product must be loaded with optionsInclude.
export function resolveOption(product, variantId) {
  if (!variantId) {
    return product.variants.length
      ? { variant: null, available: 0, problem: 'choose_options' }
      : { variant: null, available: product.quantity, problem: null }
  }
  const found = product.variants.find((variant) => variant.id === variantId)
  if (!found) return { variant: null, available: 0, problem: 'unavailable' }
  const color = product.colors.find(({ id }) => id === found.colorId)
  return {
    variant: { id: found.id, color: color?.name ?? null, size: found.size, image: color?.images[0] ?? null },
    available: found.quantity,
    problem: null,
  }
}

export function parseDetails(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppError(400, 'Details are invalid')
  const details = {}
  for (const key of DETAIL_KEYS) {
    const entry = String(value[key] ?? '').trim()
    if (entry.length > 200) throw new AppError(400, 'Each product detail must be 200 characters or fewer')
    if (entry) details[key] = entry
  }
  return details
}

function list(value, label, max) {
  if (!Array.isArray(value) || value.length > max) throw new AppError(400, `${label} must be a list of up to ${max}`)
  return value
}

function assertUnique(names, message) {
  if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) throw new AppError(400, message)
}

// colors: [{ id?, name, hex, images }], in display order. A color with a known id is kept.
// sizes: ['S', 'M']. stock: [{ color?, size?, adjust }] or [{ color?, size?, quantity }], by
// color name. What the body leaves out stays as it is.
export function parseOptions(body) {
  const options = {}
  if (body.colors !== undefined) {
    options.colors = list(body.colors, 'Colors', MAX_COLORS).map((color) => {
      const hex = String(color?.hex ?? '').toLowerCase()
      if (!/^#[0-9a-f]{6}$/.test(hex)) throw new AppError(400, 'Each color needs a color code such as #1e293b')
      return {
        id: color.id ? String(color.id) : null,
        name: text(color.name, 'Color name', 40),
        hex,
        images: imageList(color.images ?? [], 'A color'),
      }
    })
    assertUnique(options.colors.map((color) => color.name), 'Each color needs a different name')
    assertUnique(options.colors.flatMap((color) => color.id ?? []), 'A color is listed twice')
  }
  if (body.sizes !== undefined) {
    options.sizes = list(body.sizes, 'Sizes', 40).map((size) => text(size, 'Size', 20))
    assertUnique(options.sizes, 'A size is listed twice')
  }
  if (body.stock !== undefined) {
    options.stock = list(body.stock, 'Stock', MAX_COLORS * 40).map((entry) => ({
      color: entry?.color || null,
      size: entry?.size || null,
      ...(entry?.adjust !== undefined
        ? { adjust: integer(entry.adjust, 'Adjustment', { min: -1_000_000 }) }
        : { quantity: integer(entry?.quantity, 'Quantity') }),
    }))
  }
  return options
}

export async function lockProduct(tx, id) {
  await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${id} FOR UPDATE`
  const product = await tx.product.findUnique({ where: { id }, include: optionsInclude })
  if (!product) throw new AppError(404, 'Product not found')
  return product
}

async function saveColors(tx, product, colors) {
  const known = new Set(product.colors.map((color) => color.id))
  const saved = []
  for (const [position, { id, ...color }] of colors.entries()) {
    saved.push(
      known.has(id)
        ? await tx.productColor.update({ where: { id }, data: { ...color, position } })
        : await tx.productColor.create({ data: { ...color, position, productId: product.id } }),
    )
  }
  return saved
}

// Saves a product, its options and its stock, and records every stock change. The row stays
// locked in between, so a sale at the same moment cannot make a recorded change wrong.
// `data.quantity` sets the count and `adjust` moves it, for a product without options;
// `options.stock` does either for one with them.
export async function saveProduct(tx, id, data, { options = {}, adjust = 0, mayMoveStock = true, check } = {}) {
  const current = await lockProduct(tx, id)
  check?.(current)
  const { quantity: exact, ...fields } = data

  const colors = options.colors ? await saveColors(tx, current, options.colors) : current.colors
  const sizes = options.sizes ?? current.sizes
  const wanted = colors.length || sizes.length
    ? (colors.length ? colors : [null]).flatMap((color) => (sizes.length ? sizes : [null]).map((size) => ({ color, size })))
    : []
  const before = (color, size) => current.variants.find((v) => v.colorId === (color?.id ?? null) && v.size === size)

  let total = current.quantity
  const movements = []
  const move = (change, variant = null) => {
    if (!change) return
    total += change
    movements.push({ productId: id, type: 'ADJUSTMENT', change, quantityAfter: total, variant })
  }

  if (wanted.length) {
    if (adjust || (exact !== undefined && exact !== current.quantity)) {
      throw new AppError(400, 'This product has colors or sizes. Set the stock of each one instead.')
    }
    const targets = wanted.map(({ color, size }) => {
      const existing = before(color, size)
      return { color, size, existing, was: existing?.quantity ?? 0, quantity: existing?.quantity ?? 0 }
    })
    for (const entry of options.stock ?? []) {
      const target = targets.find(({ color, size }) => same(color?.name, entry.color) && same(size, entry.size))
      if (!target) throw new AppError(409, 'That color or size no longer exists. Reload the page and try again.')
      target.quantity = entry.quantity ?? target.was + entry.adjust
      if (target.quantity < 0) throw new AppError(409, 'Stock cannot go below 0')
    }

    // The first options replace the plain count; later, a removed option takes its stock along.
    if (!current.variants.length) move(-current.quantity)
    const kept = new Set(targets.map(({ existing }) => existing?.id))
    const removed = current.variants.filter((variant) => !kept.has(variant.id))
    for (const { colorId, size, quantity } of removed) {
      move(-quantity, labelOf(current.colors.find((color) => color.id === colorId)?.name, size))
    }
    await tx.productVariant.deleteMany({ where: { id: { in: removed.map((variant) => variant.id) } } })
    for (const { color, size, existing, was, quantity } of targets) {
      move(quantity - was, labelOf(color?.name, size))
      if (existing && quantity !== was) await tx.productVariant.update({ where: { id: existing.id }, data: { quantity } })
    }
    await tx.productVariant.createMany({
      data: targets
        .filter(({ existing }) => !existing)
        .map(({ color, size, quantity }) => ({ productId: id, colorId: color?.id ?? null, size, quantity })),
    })
  } else {
    if (options.stock?.length) throw new AppError(409, 'This product has no colors or sizes any more. Reload the page and try again.')
    // Without its last options a product keeps their total as its plain count.
    await tx.productVariant.deleteMany({ where: { productId: id } })
    const quantity = (exact ?? current.quantity) + adjust
    if (quantity < 0) throw new AppError(409, 'Stock cannot go below 0')
    move(quantity - current.quantity)
  }
  if (movements.length && !mayMoveStock) throw new AppError(403, 'You do not have permission to change stock')

  if (options.colors) {
    await tx.productColor.deleteMany({ where: { productId: id, id: { notIn: colors.map((color) => color.id) } } })
  }
  // Lists, carts and orders show images[0], so a product with only color images borrows one.
  const cover = colors.flatMap((color) => color.images)[0]
  if (cover && !(fields.images ?? current.images).length) fields.images = [cover]

  await tx.stockMovement.createMany({ data: movements })
  return tx.product.update({ where: { id }, data: { ...fields, sizes, quantity: total }, include: optionsInclude })
}

// Puts a cancelled or returned order item back into stock. If its color or size was removed since, there
// is nothing to put it back into, so nothing changes.
export async function restockItem(tx, item, type = 'CANCEL_RESTOCK') {
  const product = await lockProduct(tx, item.productId)
  let variant = null
  if (product.variants.length) {
    const colorName = ({ colorId }) => product.colors.find((color) => color.id === colorId)?.name
    variant =
      product.variants.find(({ id }) => id === item.variantId) ||
      product.variants.find((option) => same(colorName(option), item.color) && same(option.size, item.size))
    if (!variant) return
    await tx.productVariant.update({ where: { id: variant.id }, data: { quantity: { increment: item.quantity } } })
  }
  const { quantity } = await tx.product.update({
    where: { id: product.id },
    data: { quantity: { increment: item.quantity } },
  })
  await tx.stockMovement.create({
    data: {
      productId: product.id,
      orderId: item.orderId,
      type,
      change: item.quantity,
      quantityAfter: quantity,
      variant: variant && labelOf(item.color, item.size),
    },
  })
}
