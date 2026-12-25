// A counter sale. The store picks the products, takes the payment, and the order is
// already delivered. Stock comes off the same way as a shopper checkout.
import { randomUUID } from 'node:crypto'
import { hashPassword } from './auth.js'
import { currencySelect, currencySnapshot, fromMinor, serializeOrder, toMinor } from './currency.js'
import { AppError } from './http.js'
import { orderInclude } from './orders.js'
import { loadLiveOffers, offerSnapshot, priceProduct } from './pricing.js'
import { prisma } from './prisma.js'
import { email, integer, optionalText, text } from './validate.js'
import { cartKey, lockProduct, optionLabel, optionsInclude, resolveOption } from './variants.js'

const TX_OPTIONS = { maxWait: 10_000, timeout: 20_000 }
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

function lineName(product, variant) {
  const label = variant && optionLabel(variant.color, variant.size)
  return label ? `${product.name} (${label})` : product.name
}

function shortage(product, option, quantity) {
  if (option.problem === 'choose_options') return `Choose a color or size for ${product.name}`
  if (option.problem) return `An option of ${product.name} is no longer available`
  if (option.available >= quantity) return null
  return option.available > 0
    ? `Only ${option.available} of ${lineName(product, option.variant)} left in stock`
    : `${lineName(product, option.variant)} is out of stock`
}

function readItems(items) {
  if (!Array.isArray(items) || !items.length) throw new AppError(400, 'Add at least one product')
  if (items.length > 50) throw new AppError(400, 'A sale can have 50 products at most')
  const merged = new Map()
  for (const item of items) {
    const productId = text(item?.productId, 'Product', 40)
    const variantId = item?.variantId == null || item.variantId === '' ? null : text(String(item.variantId), 'Option', 40)
    const quantity = integer(item?.quantity, 'Quantity', { min: 1, max: 1000 })
    const key = cartKey(productId, variantId)
    const next = (merged.get(key)?.quantity || 0) + quantity
    if (next > 1000) throw new AppError(400, 'Quantity must be a whole number between 1 and 1000')
    merged.set(key, { key, productId, variantId, quantity: next })
  }
  return [...merged.values()]
}

// Products the counter can show. Sold-out ones stay in the list so the till can hide or show them.
export async function listPosProducts(store) {
  const [products, offers] = await Promise.all([
    prisma.product.findMany({
      where: { storeId: store.id },
      include: optionsInclude,
      orderBy: { name: 'asc' },
    }),
    loadLiveOffers([store.id]),
  ])
  const places = store.currency.decimalPlaces
  return products.map((product) => {
    const priced = priceProduct({ ...product, store }, offers)
    return {
      id: product.id,
      name: product.name,
      sku: product.sku,
      category: product.category,
      images: product.images,
      quantity: product.quantity,
      price: fromMinor(priced.saleMinor, places),
      basePrice: fromMinor(priced.baseMinor, places),
      currency: store.currency,
      colors: product.colors,
      sizes: product.sizes,
      variants: product.variants,
    }
  })
}

async function buyerFor(tx, { name, phone, customerEmail }) {
  if (customerEmail) {
    const existing = await tx.user.findUnique({ where: { email: customerEmail } })
    if (existing && existing.role !== 'CUSTOMER') {
      throw new AppError(400, 'Use a customer email, or leave email empty')
    }
    if (existing) return existing
    return tx.user.create({
      data: {
        name,
        email: customerEmail,
        password: await hashPassword(randomUUID()),
        role: 'CUSTOMER',
        // They did not make this account, so they can still register with the address.
        isGuest: true,
      },
    })
  }
  return tx.user.create({
    data: {
      name,
      email: `walkin.${randomUUID()}@pos.yetiwize.local`,
      password: await hashPassword(randomUUID()),
      role: 'CUSTOMER',
    },
  })
}

function deliveryMinor(store, valueMinor) {
  const places = store.currency.decimalPlaces
  if (store.freeDeliveryFrom != null && valueMinor >= toMinor(store.freeDeliveryFrom, places)) return 0
  return toMinor(store.deliveryFee || 0, places)
}

function readPlace(body) {
  return {
    street: text(body.street, 'Street', 200),
    city: text(body.city, 'City', 80),
    state: text(body.state, 'State', 80),
    zip: text(String(body.zip ?? ''), 'Zip', 20),
    country: text(body.country, 'Country', 80),
  }
}

const samePlace = (place) => [place.street, place.city, place.state, place.zip, place.country].join('\n').toLowerCase()

// Earlier delivery addresses for this phone at this store. Counter sales marked In store are left out.
export async function listPosLocations(storeId, phone) {
  const buyerPhone = text(phone, 'Phone', 30)
  const orders = await prisma.order.findMany({
    where: { storeId, address: { phone: buyerPhone }, NOT: { address: { city: 'In store' } } },
    select: { address: { select: { street: true, city: true, state: true, zip: true, country: true } } },
    orderBy: { createdAt: 'desc' },
    take: 30,
  })
  const seen = new Set()
  const locations = []
  for (const { address } of orders) {
    const key = samePlace(address)
    if (seen.has(key)) continue
    seen.add(key)
    locations.push(address)
  }
  return locations
}

// items: [{ productId, variantId?, quantity }]. expectedTotal is the amount the counter showed.
// delivery: the sale is for a location, unpaid, and waits to ship.
export function placePosSale({ storeId, items, name, phone, customerEmail, expectedTotal, delivery, street, city, state, zip, country }) {
  const lines = readItems(items)
  const buyerName = text(name, 'Name', 80)
  const buyerPhone = text(phone, 'Phone', 30)
  const buyerEmail = optionalText(customerEmail, 'Email', 120)
  if (buyerEmail) email(buyerEmail)
  const place = delivery ? readPlace({ street, city, state, zip, country }) : null

  return prisma.$transaction(async (tx) => {
    const store = await tx.store.findUniqueOrThrow({
      where: { id: storeId },
      include: { currency: { select: currencySelect } },
    })
    const places = store.currency.decimalPlaces
    await tx.$queryRaw`SELECT "id" FROM "Store" WHERE "id" = ${store.id} FOR SHARE`

    const ids = [...new Set(lines.map((line) => line.productId))]
    const products = await tx.product.findMany({
      where: { id: { in: ids }, storeId: store.id },
      include: optionsInclude,
    })
    if (products.length !== ids.length) throw new AppError(404, 'Product not found')

    const offers = await loadLiveOffers([store.id], tx)
    let subtotalMinor = 0
    let offerDiscountMinor = 0
    const priced = lines.map((line) => {
      const product = products.find((row) => row.id === line.productId)
      const option = resolveOption(product, line.variantId)
      const problem = shortage(product, option, line.quantity)
      if (problem) throw new AppError(409, problem)
      const price = priceProduct({ ...product, store }, offers)
      subtotalMinor += price.baseMinor * line.quantity
      offerDiscountMinor += (price.baseMinor - price.saleMinor) * line.quantity
      return { ...line, product, option, ...price }
    })
    const goodsMinor = subtotalMinor - offerDiscountMinor
    const deliveryFeeMinor = place ? deliveryMinor(store, goodsMinor) : 0
    const totalMinor = goodsMinor + deliveryFeeMinor
    if (expectedTotal == null || toMinor(expectedTotal, places) !== totalMinor) {
      throw new AppError(409, 'Prices have changed. Review the new total and try again.')
    }

    const stockAfter = new Map()
    for (const id of [...ids].sort(byId)) {
      const now = await lockProduct(tx, id)
      let left = now.quantity
      for (const line of priced.filter((row) => row.productId === id)) {
        const option = resolveOption(now, line.variantId)
        const problem = shortage(now, option, line.quantity)
        if (problem) throw new AppError(409, problem)
        if (option.variant) {
          await tx.productVariant.update({
            where: { id: option.variant.id },
            data: { quantity: { decrement: line.quantity } },
          })
        }
        left -= line.quantity
        stockAfter.set(line.key, left)
        line.option = option
      }
      await tx.product.update({ where: { id }, data: { quantity: left } })
    }

    const used = new Map()
    for (const line of priced) if (line.offer) used.set(line.offer.id, line.offer)
    for (const offer of [...used.values()].sort((a, b) => byId(a.id, b.id))) {
      const { count } = await tx.offer.updateMany({
        where: {
          id: offer.id,
          isActive: true,
          ...(offer.maxUses == null ? {} : { usedCount: { lt: offer.maxUses } }),
        },
        data: { usedCount: { increment: 1 } },
      })
      if (!count) throw new AppError(409, `The offer "${offer.name}" has just ended. Review the sale and try again.`)
    }

    const buyer = await buyerFor(tx, { name: buyerName, phone: buyerPhone, customerEmail: buyerEmail })
    const address = await tx.address.create({
      data: {
        saved: false,
        userId: buyer.id,
        name: buyerName,
        email: buyerEmail || buyer.email,
        phone: buyerPhone,
        street: place?.street || store.address || 'In store',
        city: place?.city || 'In store',
        state: place?.state || 'In store',
        zip: place?.zip || '00000',
        country: place?.country || 'In store',
      },
    })

    const units = (minor) => fromMinor(minor, places)
    const groupOffers = new Map(priced.filter((line) => line.offer).map((line) => [line.offer.id, offerSnapshot(line.offer)]))
    const order = await tx.order.create({
      data: {
        userId: buyer.id,
        storeId: store.id,
        addressId: address.id,
        contactEmail: buyerEmail,
        paymentMethod: 'COD',
        isPaid: !place,
        status: place ? 'ORDER_PLACED' : 'DELIVERED',
        deliveredAt: place ? null : new Date(),
        ...currencySnapshot(store.currency),
        subtotal: units(subtotalMinor),
        offerDiscount: units(offerDiscountMinor),
        couponDiscount: 0,
        returnDays: store.returnDays,
        deliveryFee: units(deliveryFeeMinor),
        deliveryEstimate: place ? store.deliveryEstimate : '',
        events: { create: place ? [{ status: 'ORDER_PLACED' }] : [{ status: 'ORDER_PLACED' }, { status: 'DELIVERED' }] },
        total: units(totalMinor),
        offers: [...groupOffers.values()],
        orderItems: {
          create: priced.map((line) => ({
            productId: line.product.id,
            quantity: line.quantity,
            price: units(line.saleMinor),
            originalPrice: units(line.baseMinor),
            ...(line.offer ? { offer: offerSnapshot(line.offer) } : {}),
            ...(line.option.variant
              ? {
                  variantId: line.option.variant.id,
                  color: line.option.variant.color,
                  size: line.option.variant.size,
                  image: line.option.variant.image,
                }
              : {}),
          })),
        },
      },
      include: orderInclude,
    })

    await tx.stockMovement.createMany({
      data: order.orderItems.map((item) => ({
        productId: item.productId,
        orderId: order.id,
        type: 'SALE',
        change: -item.quantity,
        quantityAfter: stockAfter.get(cartKey(item.productId, item.variantId)),
        variant: optionLabel(item.color, item.size),
      })),
    })

    return serializeOrder(order)
  }, TX_OPTIONS)
}
