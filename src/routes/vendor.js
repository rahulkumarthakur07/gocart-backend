import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { locationOf, serializeVendorProduct } from '../lib/catalog.js'
import { currencySelect, lockActiveCurrency, orderCurrencySelect, roundMoney, serializeOrder } from '../lib/currency.js'
import { addStoreCategory, changeStoreCategory, listStoreCategories, removeStoreCategory } from '../lib/categories.js'
import { cancelOrder } from '../lib/orders.js'
import { contactEmail } from '../lib/walkin.js'
import { listPosLocations, listPosProducts, placePosSale } from '../lib/pos.js'
import { mailOrder, money as moneyText } from '../lib/order-mail.js'
import { answerReturn, RETURN_STATUSES, returnsInclude, serializeStoreReturn, storeReturnInclude } from '../lib/returns.js'
import { siteUrl } from '../lib/site-url.js'
import { isOfferLive } from '../lib/pricing.js'
import {
  assertCanActivateOffer,
  assertCanAddProduct,
  assertCanAddStaff,
  assertFeature,
  getEffectivePlan,
  getSubscription,
  getUsage,
  isLapsed,
  periodEndFrom,
  withStoreLock,
} from '../lib/plans.js'
import { sendStaffInvite, getStoreSmtpRecord, parseSmtpBody, publicSmtpSettings, sendMail } from '../lib/mail.js'
import { getChatSettings, saveChatSettings } from '../lib/chat.js'
import { encryptSecret } from '../lib/secret.js'
import {
  assertIntegrationAllowed,
  catalogForStore,
  requestIntegration,
} from '../lib/integrations.js'
import { allows, can, ownerOnly, parseStaffAccess, PERMISSIONS, ROLE_PERMISSIONS } from '../lib/staff.js'
import { compareSales, daySeries, during, hasPeriod, netTotal, parsePeriod, storeTraffic, visitorsPerDay } from '../lib/analytics.js'
import { removeUnused } from '../lib/images.js'
import { listCustomers } from '../lib/customers.js'
import { byOfferStatus, byOfferType, byPayment, byRating, byStatus, byStock, has, oneOf, sendList, yesNo } from '../lib/lists.js'
import { listPlans } from '../lib/sites.js'
import { optionLabel, optionsInclude, parseDetails, parseOptions, saveProduct } from '../lib/variants.js'
import { bool, date, email, image, imageList, integer, location, money, moneyOrZero, optionalLink, optionalText, text } from '../lib/validate.js'
import { requireVendorStore } from '../middleware/auth.js'
import { addLinkRoutes } from './vendor-links.js'
import { addMcpRoutes } from './vendor-mcp.js'
import { addSiteRoutes } from './vendor-site.js'

const router = Router()

// Every query below is scoped by req.store.id. A storeId sent by the client is never read.
// Every route also says who may use it: can(...) for staff with a permission, or ownerOnly.
router.use(...requireVendorStore)
addSiteRoutes(router)
addMcpRoutes(router)
addLinkRoutes(router)

const orderInclude = {
  orderItems: { include: { product: true } },
  address: true,
  returns: returnsInclude,
  user: { select: { id: true, name: true, email: true, image: true } },
}

const ORDER_FLOW = ['ORDER_PLACED', 'PROCESSING', 'SHIPPED', 'DELIVERED']
const CANCELLABLE = ['ORDER_PLACED', 'PROCESSING']

// Totals only count orders in the currency the store uses now. The others, from before a
// switch, are reported as otherCurrencyOrders.
const inCurrency = (req) => ({ storeId: req.store.id, status: { not: 'CANCELLED' }, currencyCode: req.store.currency.code })
const inOtherCurrency = (req) => ({ ...inCurrency(req), currencyCode: { not: req.store.currency.code } })

function parseProduct({ body, store }, existing) {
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

// Sizes come from the product's category. A size the product already has may stay, even if an
// admin took it off the list since. Puts the sizes in the category's order.
async function assertCategory(data, options, storeId, existing) {
  if (data.category === undefined && !options.sizes) return
  const category = await prisma.category.findUnique({
    where: { name: data.category ?? existing.category },
    include: { stores: { where: { storeId } } },
  })
  // Not one that only another store has.
  if (!category || !(category.isShared || category.stores.length || category.name === existing?.category)) throw new AppError(400, 'Choose a category from the list')

  const moved = category.name !== existing?.category
  const kept = moved ? [] : (existing?.sizes ?? [])
  const allowed = [...category.sizes, ...kept.filter((size) => !category.sizes.includes(size))]
  const sizes = options.sizes ?? existing?.sizes ?? []
  const wrong = sizes.find((size) => !allowed.includes(size))
  if (wrong) throw new AppError(400, `${category.name} has no size ${wrong}`)
  if (options.sizes) options.sizes = allowed.filter((size) => sizes.includes(size))
}

async function findOwned(model, req, label) {
  const record = await prisma[model].findFirst({
    where: { id: req.params.id, storeId: req.store.id },
  })
  if (!record) throw new AppError(404, `${label} not found`)
  return record
}

const allImages = (product) => [...product.images, ...product.colors.flatMap((color) => color.images)]
const productImages = async (id) => allImages(await prisma.product.findUniqueOrThrow({ where: { id }, include: optionsInclude }))

const inTransaction = (fn) => prisma.$transaction(fn, { maxWait: 10_000, timeout: 20_000 })

// Open to all staff, but a part they have no permission for is null. `period` holds the sales
// and revenue of the chosen dates, and needs the plan's sales reports.
router.get(
  '/dashboard',
  can(...PERMISSIONS),
  asyncHandler(async (req, res) => {
    const storeId = req.store.id
    const owner = !req.staff
    const seesProducts = allows(req, 'products.read', 'inventory.read')
    const seesOrders = allows(req, 'orders.read')
    const range = parsePeriod(req.query, 'week')
    const plan = await getEffectivePlan(storeId)
    const isLow = { storeId, quantity: { lte: prisma.product.fields.lowStockThreshold } }
    const [totalProducts, lowStock, low, totalOrders, revenue, otherCurrencyOrders, ratings, traffic, sales] = await Promise.all([
      prisma.product.count({ where: { storeId } }),
      prisma.product.count({ where: isLow }),
      prisma.product.findMany({
        where: isLow,
        select: { id: true, name: true, quantity: true, lowStockThreshold: true, published: true, images: true },
        orderBy: { quantity: 'asc' },
        take: 10,
      }),
      prisma.order.count({ where: { storeId } }),
      prisma.order.aggregate({ where: inCurrency(req), _sum: { total: true, refunded: true } }),
      prisma.order.count({ where: inOtherCurrency(req) }),
      // The newest, for a storefront from before the reviews table had pages.
      prisma.rating.findMany({
        where: { product: { storeId } },
        include: {
          user: { select: { name: true, image: true } },
          product: { select: { id: true, name: true, category: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }),
      seesOrders ? storeTraffic(storeId, range) : null,
      seesOrders && plan.salesReports ? compareSales({ storeId }, range, req.store.currency) : null,
    ])
    // Revenue is for the owner only, like every other money total.
    const hideMoney = (figures) => (owner ? figures : { ...figures, revenue: null, otherCurrencyOrders: null })

    res.json({
      totalProducts: seesProducts ? totalProducts : null,
      totalOrders: seesOrders ? totalOrders : null,
      traffic: traffic && { ...range.label, days: range.days, ...traffic },
      period: sales && { ...hideMoney(sales), previous: hideMoney(sales.previous) },
      totalEarnings: owner ? roundMoney(netTotal(revenue._sum), req.store.currency.decimalPlaces) : null,
      otherCurrencyOrders: owner ? otherCurrencyOrders : null,
      currency: req.store.currency,
      lowStock: seesProducts ? lowStock : null,
      // Naming the products is the plan's inventory alert; the count is for everyone. The
      // ones with the least stock.
      lowStockProducts: plan.inventoryAlerts && seesProducts ? low : [],
      features: {
        inventoryAlerts: plan.inventoryAlerts,
        salesReports: owner && plan.salesReports,
        advancedReports: owner && plan.advancedReports,
      },
      ratings: allows(req, 'reviews.read') ? ratings : null,
    })
  }),
)

router.get(
  '/reports',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const plan = await assertFeature(req.store.id, 'salesReports', 'Sales reports')
    const { currency } = req.store
    const range = parsePeriod(req.query, '30d')
    const placed = await prisma.order.findMany({
      where: { storeId: req.store.id, status: { not: 'CANCELLED' }, createdAt: during(range) },
      select: {
        createdAt: true,
        total: true,
        refunded: true,
        offerDiscount: true,
        couponDiscount: true,
        currencyCode: true,
        ...(plan.advancedReports
          ? { orderItems: { include: { product: { select: { name: true } } } } }
          : {}),
      },
      orderBy: { createdAt: 'asc' },
    })
    const orders = placed.filter((order) => order.currencyCode === currency.code)
    const places = req.store.currency.decimalPlaces
    const sum = (key) => roundMoney(orders.reduce((n, order) => n + order[key], 0), places)

    let topProducts = null
    if (plan.advancedReports) {
      const totals = new Map()
      for (const item of orders.flatMap((order) => order.orderItems)) {
        const row = totals.get(item.productId) || { id: item.productId, name: item.product.name, units: 0, sales: 0 }
        row.units += item.quantity
        row.sales = roundMoney(row.sales + item.price * item.quantity, places)
        totals.set(item.productId, row)
      }
      topProducts = [...totals.values()].sort((a, b) => b.sales - a.sales).slice(0, 5)
    }

    res.json({
      ...range.label,
      days: range.days,
      currency,
      otherCurrencyOrders: placed.length - orders.length,
      revenue: roundMoney(orders.reduce((n, order) => n + netTotal(order), 0), places),
      offerDiscount: sum('offerDiscount'),
      couponDiscount: sum('couponDiscount'),
      series: [...daySeries(range, placed, currency).values()].map(({ date, orders, sales }) => ({ date, orders, sales })),
      // For a storefront from before `series`.
      orders: orders.map(({ createdAt, total }) => ({ createdAt, total })),
      topProducts,
    })
  }),
)

// Visitors and orders, for everyone who may see orders. Sales figures are for the owner only.
// The daily orders and sales need the plan's sales reports, the best sellers its advanced
// reports; without them they are null.
router.get(
  '/analytics',
  can('orders.read'),
  asyncHandler(async (req, res) => {
    const range = parsePeriod(req.query, '30d')
    const storeId = req.store.id
    const { currency } = req.store
    const owner = !req.staff
    const plan = await getEffectivePlan(storeId)
    const [traffic, daily, orders] = await Promise.all([
      storeTraffic(storeId, range),
      visitorsPerDay(storeId, range),
      plan.salesReports
        ? prisma.order.findMany({
            where: { storeId, status: { not: 'CANCELLED' }, createdAt: during(range) },
            select: {
              createdAt: true,
              total: true,
              refunded: true,
              currencyCode: true,
              orderItems: {
                select: { productId: true, quantity: true, price: true, product: { select: { name: true, images: true } } },
              },
            },
          })
        : [],
    ])

    const series = daySeries(range, orders, currency)
    const products = new Map()
    let otherCurrencyOrders = 0
    for (const { day, visitors } of daily) {
      series.get(day.toISOString().slice(0, 10)).visitors = visitors
    }
    for (const order of orders) {
      const counted = order.currencyCode === currency.code
      if (!counted) otherCurrencyOrders += 1
      for (const { productId, quantity, price, product } of order.orderItems) {
        const entry = products.get(productId) || { id: productId, name: product.name, image: product.images[0] ?? null, units: 0, sales: 0 }
        entry.units += quantity
        if (counted) entry.sales = roundMoney(entry.sales + price * quantity, currency.decimalPlaces)
        products.set(productId, entry)
      }
    }
    const visible = ({ sales, ...rest }) => ({ ...rest, sales: owner ? sales : null })

    res.json({
      ...range.label,
      days: range.days,
      currency,
      features: { salesReports: plan.salesReports, advancedReports: plan.advancedReports },
      ...traffic,
      otherCurrencyOrders: owner ? otherCurrencyOrders : null,
      series: [...series.values()].map((row) =>
        plan.salesReports ? visible(row) : { date: row.date, visitors: row.visitors, orders: null, sales: null }),
      topProducts: plan.advancedReports
        ? [...products.values()].sort((a, b) => b.units - a.units || b.sales - a.sales).slice(0, 5).map(visible)
        : null,
    })
  }),
)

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

const listProducts = asyncHandler(async (req, res) => {
  const where = { storeId: req.store.id }
  // Only what a list to choose from needs.
  if (req.query.names) {
    return res.json(await prisma.product.findMany({ where, select: { id: true, name: true, published: true }, orderBy: { name: 'asc' } }))
  }
  await sendList(req, res, {
    model: 'product',
    args: { include: optionsInclude },
    where,
    search: (q) => ['name', 'category', 'description', 'sku'].map((column) => ({ [column]: has(q) })),
    filters: { stock: byStock, category: (category) => ({ category }), published: yesNo({ published: true }, { published: false }) },
    sorts: byProduct,
    sort: ['created', 'desc'],
    map: (products) => products.map((product) => serializeVendorProduct(product, req.store.currency)),
    extra: async () => ({
      categories: (await prisma.product.findMany({ where, distinct: ['category'], select: { category: true }, orderBy: { category: 'asc' } })).map((row) => row.category),
    }),
  })
})
router.get('/products', can('products.read'), listProducts)
router.get('/inventory', can('inventory.read'), listProducts)

// The counter: products still in stock, and a sale that is paid and handed over at once.
router.get(
  '/pos',
  can('orders.write'),
  asyncHandler(async (req, res) => {
    const shop = await prisma.store.findUniqueOrThrow({
      where: { id: req.store.id },
      select: { deliveryFee: true, freeDeliveryFrom: true },
    })
    res.json({ products: await listPosProducts(req.store), currency: req.store.currency, ...shop })
  }),
)
router.get(
  '/pos/locations',
  can('orders.write'),
  asyncHandler(async (req, res) => {
    res.json(await listPosLocations(req.store.id, req.query.phone))
  }),
)
router.post(
  '/pos',
  can('orders.write'),
  asyncHandler(async (req, res) => {
    const order = await placePosSale({
      storeId: req.store.id,
      items: req.body.items,
      name: req.body.name,
      phone: req.body.phone,
      customerEmail: req.body.email,
      expectedTotal: req.body.expectedTotal,
      delivery: Boolean(req.body.delivery),
      street: req.body.street,
      city: req.body.city,
      state: req.body.state,
      zip: req.body.zip,
      country: req.body.country,
    })
    res.status(201).json(order)
  }),
)

router.post(
  '/products',
  can('products.write'),
  asyncHandler(async (req, res) => {
    const { quantity, ...data } = parseProduct(req)
    const options = parseOptions(req.body)
    await assertCategory(data, options, req.store.id)
    const product = await withStoreLock(req.store.id, async (tx) => {
      await assertCanAddProduct(req.store.id, tx)
      const { id } = await tx.product.create({ data: { images: [], ...data, storeId: req.store.id } })
      return saveProduct(tx, id, { quantity }, { options })
    })
    res.status(201).json(serializeVendorProduct(product, req.store.currency))
  }),
)

router.patch(
  '/products/:id',
  can('products.write'),
  asyncHandler(async (req, res) => {
    const product = await findOwned('product', req, 'Product')
    const imagesBefore = await productImages(product.id)
    const data = parseProduct(req, product)
    const options = parseOptions(req.body)
    const mayMoveStock = allows(req, 'inventory.write')
    if (!mayMoveStock && data.lowStockThreshold !== undefined && data.lowStockThreshold !== product.lowStockThreshold) {
      throw new AppError(403, 'You do not have permission to change stock')
    }
    await assertCategory(data, options, req.store.id, product)
    // Like on the inventory route: adjust moves the count of a product without options.
    const adjust = integer(req.body.adjust ?? 0, 'Adjustment', { min: -1_000_000 })
    const updated = await inTransaction((tx) => saveProduct(tx, product.id, data, { options, adjust, mayMoveStock }))
    await removeUnused(imagesBefore, allImages(updated))
    res.json(serializeVendorProduct(updated, req.store.currency))
  }),
)

// The store's own list, and the shared ones it can also pick for a product.
router.get(
  '/categories',
  can('products.read'),
  asyncHandler(async (req, res) => {
    const [categories, shared] = await Promise.all([
      listStoreCategories(req.store.id),
      prisma.category.findMany({ where: { isShared: true }, select: { name: true, sizes: true }, orderBy: { name: 'asc' } }),
    ])
    res.json({ categories, shared: shared.filter(({ name }) => !categories.some((category) => category.name === name)) })
  }),
)

const categoryImage = (value) => (value ? image(value) : '')
const storeCategory = async (req, name) => (await listStoreCategories(req.store.id)).find((category) => category.name === name)

router.post(
  '/categories',
  can('products.write'),
  asyncHandler(async (req, res) => {
    const name = text(req.body.name, 'Category name', 60)
    const picture = categoryImage(req.body.image)
    const stored = await withStoreLock(req.store.id, (tx) => addStoreCategory(tx, req.store.id, name, picture))
    res.status(201).json(await storeCategory(req, stored))
  }),
)

router.patch(
  '/categories/:name',
  can('products.write'),
  asyncHandler(async (req, res) => {
    const { body, params } = req
    const change = {
      ...(body.name !== undefined && { name: text(body.name, 'Category name', 60) }),
      ...(body.image !== undefined && { image: categoryImage(body.image) }),
    }
    const before = await storeCategory(req, params.name)
    const stored = await withStoreLock(req.store.id, (tx) => changeStoreCategory(tx, req.store.id, params.name, change))
    const category = await storeCategory(req, stored)
    if (before?.image) await removeUnused([before.image], [category.image])
    res.json(category)
  }),
)

router.delete(
  '/categories/:name',
  can('products.write'),
  asyncHandler(async (req, res) => {
    const before = await storeCategory(req, req.params.name)
    await withStoreLock(req.store.id, (tx) => removeStoreCategory(tx, req.store.id, req.params.name))
    if (before?.image) await removeUnused([before.image])
    res.json({ ok: true })
  }),
)

const saleSelect = {
  id: true,
  quantity: true,
  price: true,
  color: true,
  size: true,
  order: { select: { id: true, createdAt: true, status: true, user: { select: { name: true } }, ...orderCurrencySelect } },
}
const serializeSale = ({ id, quantity, price, color, size, order }) => ({
  id,
  orderId: order.id,
  createdAt: order.createdAt,
  customer: order.user.name,
  variant: optionLabel(color, size),
  quantity,
  price,
  currency: serializeOrder(order).currency,
  status: order.status,
})
const movementSelect = { id: true, type: true, change: true, quantityAfter: true, variant: true, orderId: true, createdAt: true }

// One product. Low stock is on the product for every plan; lowStockAlert is the plan's
// inventory alert. unitsSold needs orders.read and is null without it.
// Its sales and stock history have pages of their own below. Without ?brief= they are all in
// the answer, for a storefront from before those pages.
router.get(
  '/inventory/:id',
  can('inventory.read'),
  asyncHandler(async (req, res) => {
    const { id } = await findOwned('product', req, 'Product')
    const seesOrders = allows(req, 'orders.read')
    const brief = Boolean(req.query.brief)
    const sold = { productId: id, order: { storeId: req.store.id } }
    const [product, plan, units, items, movements] = await Promise.all([
      prisma.product.findUniqueOrThrow({ where: { id }, include: optionsInclude }),
      getEffectivePlan(req.store.id),
      prisma.orderItem.aggregate({ where: { ...sold, order: { ...sold.order, status: { not: 'CANCELLED' } } }, _sum: { quantity: true } }),
      !brief && seesOrders ? prisma.orderItem.findMany({ where: sold, select: saleSelect, orderBy: { order: { createdAt: 'desc' } } }) : null,
      !brief ? prisma.stockMovement.findMany({ where: { productId: id }, select: movementSelect, orderBy: { id: 'desc' } }) : null,
    ])
    const serialized = serializeVendorProduct(product, req.store.currency)
    res.json({
      product: serialized,
      lowStockAlert: plan.inventoryAlerts && serialized.lowStock,
      unitsSold: seesOrders ? units._sum.quantity ?? 0 : null,
      ...(!brief && { sales: items?.map(serializeSale) ?? null, movements }),
    })
  }),
)

// Sales name customers, so they also need orders.read.
router.get(
  '/inventory/:id/sales',
  can('inventory.read'),
  can('orders.read'),
  asyncHandler(async (req, res) => {
    const { id } = await findOwned('product', req, 'Product')
    const withOrder = (key) => (dir) => ({ order: { [key]: dir } })
    const { after, before, ...query } = req.query
    const [from, until] = [after, before].map((value) => value && date(value, 'Date'))
    await sendList({ query }, res, {
      model: 'orderItem',
      args: { select: saleSelect },
      where: { productId: id, order: { storeId: req.store.id, ...((from || until) && { createdAt: { ...(from && { gte: from }), ...(until && { lt: until }) } }) } },
      search: (q) => [{ orderId: has(q) }, { color: has(q) }, { size: has(q) }, { order: { user: { name: has(q) } } }],
      filters: { status: (value) => byStatus(value) && { order: byStatus(value) } },
      sorts: { created: withOrder('createdAt'), status: withOrder('status'), customer: (dir) => ({ order: { user: { name: dir } } }), quantity: (dir) => ({ quantity: dir }), price: (dir) => ({ price: dir }) },
      sort: ['created', 'desc'],
      map: (items) => items.map(serializeSale),
    })
  }),
)

router.get(
  '/inventory/:id/movements',
  can('inventory.read'),
  asyncHandler(async (req, res) => {
    const { id } = await findOwned('product', req, 'Product')
    await sendList(req, res, {
      model: 'stockMovement',
      args: { select: movementSelect },
      where: { productId: id },
      search: (q) => [{ orderId: has(q) }, { variant: has(q) }],
      filters: { type: oneOf(['ADJUSTMENT', 'SALE', 'CANCEL_RESTOCK', 'RETURN_RESTOCK'], (type) => ({ type })) },
      dates: 'createdAt',
      // The ids follow the real order, also when two changes share a moment.
      sorts: { created: () => [], change: (dir) => ({ change: dir }) },
      sort: ['created', 'desc'],
    })
  }),
)

// Sets an exact count ({ quantity }) or moves it ({ adjust }). A product with colors or sizes
// takes the same per option: { stock: [{ color, size, adjust }] }. Prefer adjust when orders
// may be arriving at the same time.
router.patch(
  '/inventory/:id',
  can('inventory.write'),
  asyncHandler(async (req, res) => {
    const product = await findOwned('product', req, 'Product')
    const data = {}
    if (req.body.lowStockThreshold !== undefined) {
      data.lowStockThreshold = integer(req.body.lowStockThreshold, 'Low stock level')
    }
    let adjust = 0
    if (req.body.adjust !== undefined) {
      adjust = integer(req.body.adjust, 'Adjustment', { min: -1_000_000 })
    } else if (req.body.quantity !== undefined) {
      data.quantity = integer(req.body.quantity, 'Quantity')
    }
    const { stock } = parseOptions({ stock: req.body.stock })
    const updated = await inTransaction((tx) => saveProduct(tx, product.id, data, { options: { stock }, adjust }))
    res.json(serializeVendorProduct(updated, req.store.currency))
  }),
)

router.delete(
  '/products/:id',
  can('products.write'),
  asyncHandler(async (req, res) => {
    const product = await findOwned('product', req, 'Product')
    const orders = await prisma.orderItem.count({ where: { productId: product.id } })
    if (orders) {
      throw new AppError(409, 'This product has orders, so it cannot be deleted. Unpublish it instead.')
    }
    const images = await productImages(product.id)
    await prisma.product.delete({ where: { id: product.id } })
    await removeUnused(images)
    res.json({ ok: true })
  }),
)

// Staff who only ship see what goes where, not prices or the shopper's account.
function orderFor(req, order) {
  if (allows(req, 'orders.read')) {
    const shown = serializeOrder(order)
    if (shown.user) shown.user = { ...shown.user, email: contactEmail(shown.user.email) }
    if (shown.address) shown.address = { ...shown.address, email: contactEmail(shown.address.email) }
    return shown
  }
  const { id, status, createdAt, address, orderItems, courier, trackingNumber, trackingUrl } = order
  return {
    id,
    status,
    createdAt,
    address,
    courier,
    trackingNumber,
    trackingUrl,
    orderItems: orderItems.map(({ id, productId, quantity, color, size, product }) => ({ id, productId, quantity, color, size, product: { name: product.name } })),
  }
}

router.get(
  '/orders',
  can('orders.read', 'shipping.write'),
  asyncHandler(async (req, res) => {
    const where = { storeId: req.store.id }
    const seesOrders = allows(req, 'orders.read')
    const inAddress = (q) => ['name', 'street', 'city', 'state', 'zip', 'country', 'phone'].map((column) => ({ address: { [column]: has(q) } }))
    await sendList(req, res, {
      model: 'order',
      args: { include: orderInclude },
      where,
      // Shipping staff cannot search or sort by what orderFor() leaves out.
      search: (q) => [
        { id: has(q) },
        ...inAddress(q),
        { orderItems: { some: { product: { name: has(q) } } } },
        ...(seesOrders ? [{ user: { name: has(q) } }, { user: { email: has(q) } }, { contactEmail: has(q) }, { coupon: { path: ['code'], string_contains: q.toUpperCase() } }] : []),
      ],
      filters: { status: byStatus, ...(seesOrders && { payment: byPayment }) },
      dates: 'createdAt',
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        status: (dir) => ({ status: dir }),
        name: (dir) => ({ address: { name: dir } }),
        ...(seesOrders && { total: (dir) => ({ total: dir }), customer: (dir) => ({ user: { name: dir } }), payment: (dir) => ({ paymentMethod: dir }) }),
      },
      sort: ['created', 'desc'],
      map: (orders) => orders.map((order) => orderFor(req, order)),
      // How many orders have each status, whatever the filters.
      extra: async () => ({
        counts: Object.fromEntries((await prisma.order.groupBy({ by: ['status'], where, _count: true })).map((row) => [row.status, row._count])),
        ...(seesOrders && { newReturns: await prisma.orderReturn.count({ where: { status: 'REQUESTED', order: where } }) }),
      }),
    })
  }),
)

router.get(
  '/orders/:id',
  can('orders.read', 'shipping.write'),
  asyncHandler(async (req, res) => {
    const order = await prisma.order.findFirst({ where: { id: req.params.id, storeId: req.store.id }, include: orderInclude })
    if (!order) throw new AppError(404, 'Order not found')
    res.json(orderFor(req, order))
  }),
)

// Marks a cash order as paid or not. Card payments must come from the payment provider.
router.patch(
  '/orders/:id',
  can('orders.write'),
  asyncHandler(async (req, res) => {
    const isPaid = bool(req.body.isPaid, 'isPaid')
    const scope = { id: req.params.id, storeId: req.store.id }
    const { count } = await prisma.order.updateMany({
      where: { ...scope, paymentMethod: 'COD', ...(isPaid && { status: { not: 'CANCELLED' } }) },
      data: { isPaid },
    })
    const order = await prisma.order.findFirst({ where: scope, include: orderInclude })
    if (!order) throw new AppError(404, 'Order not found')
    if (!count) {
      throw new AppError(409, order.paymentMethod === 'COD' ? 'A cancelled order cannot be marked as paid' : 'Only cash orders can be marked by hand')
    }
    res.json(orderFor(req, order))
  }),
)

// What the body leaves out stays as it is; an empty value removes it.
const parseTracking = (body) => ({
  ...(body.courier !== undefined && { courier: optionalText(body.courier, 'Courier', 80) }),
  ...(body.trackingNumber !== undefined && { trackingNumber: optionalText(body.trackingNumber, 'Tracking number', 80) }),
  ...(body.trackingUrl !== undefined && { trackingUrl: optionalLink(body.trackingUrl, 'Tracking link') }),
})

router.patch(
  '/orders/:id/tracking',
  can('orders.write', 'shipping.write'),
  asyncHandler(async (req, res) => {
    const scope = { id: req.params.id, storeId: req.store.id }
    const { count } = await prisma.order.updateMany({ where: { ...scope, status: { in: ['SHIPPED', 'DELIVERED'] } }, data: parseTracking(req.body) })
    const order = await prisma.order.findFirst({ where: scope, include: orderInclude })
    if (!order) throw new AppError(404, 'Order not found')
    if (!count) throw new AppError(409, 'Only a shipped order has tracking')
    res.json(orderFor(req, order))
  }),
)

// Shipping staff can move an order forward. Cancelling needs orders.write.
router.patch(
  '/orders/:id/status',
  can('orders.write', 'shipping.write'),
  asyncHandler(async (req, res) => {
    const status = String(req.body.status || '').toUpperCase()
    const scope = { id: req.params.id, storeId: req.store.id }
    if (status === 'CANCELLED' && !allows(req, 'orders.write')) {
      throw new AppError(403, 'You do not have permission to cancel orders')
    }
    if (status === 'CANCELLED') {
      res.json(await cancelOrder(scope, CANCELLABLE))
      return mailOrder('cancelledByStore', scope.id)
    }
    if (!ORDER_FLOW.includes(status)) throw new AppError(400, 'Invalid order status')

    const order = await prisma.order.findFirst({ where: scope })
    if (!order) throw new AppError(404, 'Order not found')

    // Orders only move forward. Otherwise a shipped order could be moved back and cancelled.
    const earlier = ORDER_FLOW.slice(0, ORDER_FLOW.indexOf(status))
    const { count } = await prisma.order.updateMany({
      where: { ...scope, status: { in: earlier } },
      data: { status, ...(status === 'DELIVERED' && { deliveredAt: new Date() }), ...(['SHIPPED', 'DELIVERED'].includes(status) && parseTracking(req.body)) },
    })
    if (!count) throw new AppError(409, `This order cannot be moved to ${status.replace('_', ' ').toLowerCase()}`)
    res.json(orderFor(req, await prisma.order.findUnique({ where: { id: order.id }, include: orderInclude })))
    if (status === 'SHIPPED' || status === 'DELIVERED') mailOrder(status.toLowerCase(), order.id)
  }),
)

router.get(
  '/returns',
  can('orders.read'),
  asyncHandler(async (req, res) => {
    const where = { order: { storeId: req.store.id } }
    await sendList(req, res, {
      model: 'orderReturn',
      args: { include: storeReturnInclude },
      where,
      search: (q) => [
        { orderId: has(q) },
        { note: has(q) },
        { order: { user: { OR: [{ name: has(q) }, { email: has(q) }] } } },
        { items: { some: { orderItem: { product: { name: has(q) } } } } },
      ],
      filters: { status: oneOf(RETURN_STATUSES, (status) => ({ status })) },
      dates: 'createdAt',
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        status: (dir) => ({ status: dir }),
        customer: (dir) => ({ order: { user: { name: dir } } }),
        refund: (dir) => ({ refundAmount: { sort: dir, nulls: 'last' } }),
      },
      sort: ['created', 'desc'],
      map: (rows) => rows.map(serializeStoreReturn),
    })
  }),
)

router.patch(
  '/returns/:id',
  can('orders.write'),
  asyncHandler(async (req, res) => {
    const saved = await answerReturn(req.store.id, req.params.id, req.body)
    res.json(saved)
    const event = { APPROVED: 'returnApproved', DECLINED: 'returnDeclined', REFUNDED: 'returnRefunded' }[saved.status]
    mailOrder(event, saved.orderId, (order) => [
      ...(saved.status === 'REFUNDED' ? [`Refund: ${moneyText(saved.refundAmount, order)}`] : []),
      ...(req.body.reply ? [`Message from the store: ${saved.reply}`] : []),
    ])
  }),
)

// Everyone who has ordered from this store. The counts cover this store's orders only;
// cancelled orders are counted but add no spend.
router.get(
  '/customers',
  can('customers.read'),
  asyncHandler(async (req, res) => {
    res.json(await listCustomers(req.query, { storeId: req.store.id, currency: req.store.currency, sort: ['lastOrder', 'desc'] }))
  }),
)

// One customer's latest orders here, and the phone number they gave with the last one. Both
// come from orders, so they need orders.read and are null without it.
router.get(
  '/customers/:id',
  can('customers.read'),
  asyncHandler(async (req, res) => {
    const orders = await prisma.order.findMany({
      where: { userId: req.params.id, storeId: req.store.id },
      select: { id: true, createdAt: true, status: true, total: true, address: true, ...orderCurrencySelect },
      orderBy: { createdAt: 'desc' },
      take: 5,
    })
    if (!orders.length) throw new AppError(404, 'Customer not found')
    const seesOrders = allows(req, 'orders.read')
    const { phone, city, country } = orders[0].address
    res.json({
      contact: seesOrders ? { phone, city, country } : null,
      recentOrders: seesOrders ? orders.map(({ address, ...order }) => serializeOrder(order)) : null,
    })
  }),
)

const reviewSelect = {
  id: true,
  rating: true,
  review: true,
  createdAt: true,
  reply: true,
  repliedAt: true,
  user: { select: { name: true, image: true } },
  product: { select: { id: true, name: true, images: true, category: true } },
}

router.get(
  '/reviews',
  can('reviews.read'),
  asyncHandler(async (req, res) => {
    const where = { product: { storeId: req.store.id } }
    await sendList(req, res, {
      model: 'rating',
      args: { select: reviewSelect },
      where,
      search: (q) => [{ review: has(q) }, { product: { name: has(q) } }, { user: { name: has(q) } }],
      filters: { rating: byRating, reply: yesNo({ reply: { not: null } }, { reply: null }), product: (productId) => ({ productId }) },
      dates: 'createdAt',
      sorts: { created: (dir) => ({ createdAt: dir }), rating: (dir) => ({ rating: dir }), product: (dir) => ({ product: { name: dir } }), customer: (dir) => ({ user: { name: dir } }) },
      sort: ['created', 'desc'],
      extra: async () => {
        const [all, products] = await Promise.all([
          prisma.rating.aggregate({ where, _avg: { rating: true }, _count: true }),
          prisma.product.findMany({ where: { storeId: req.store.id, rating: { some: {} } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
        ])
        return { average: all._avg.rating, reviews: all._count, products }
      },
    })
  }),
)

// The reply is public. An empty one removes it.
router.patch(
  '/reviews/:id',
  can('reviews.reply'),
  asyncHandler(async (req, res) => {
    const review = await prisma.rating.findFirst({
      where: { id: req.params.id, product: { storeId: req.store.id } },
    })
    if (!review) throw new AppError(404, 'Review not found')
    const reply = req.body.reply ? text(req.body.reply, 'Reply', 1000) : null
    res.json(
      await prisma.rating.update({
        where: { id: review.id },
        data: { reply, repliedAt: reply && new Date() },
        select: reviewSelect,
      }),
    )
  }),
)

// What the store's orders are worth. It says nothing about money received: there are no
// payouts yet, and isPaid is not counted.
// Every order, or those of the chosen dates. The totals cover the same orders.
router.get(
  '/earnings',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const range = hasPeriod(req.query) ? parsePeriod(req.query) : null
    const { currency } = req.store
    const where = { storeId: req.store.id, status: { not: 'CANCELLED' }, ...(range && { createdAt: during(range) }) }
    const totals = async () => {
      const groups = await prisma.order.groupBy({ by: ['status', 'currencyCode'], where, _count: true, _sum: { total: true, refunded: true } })
      const counted = groups.filter((group) => group.currencyCode === currency.code)
      const [delivered, rest] = [true, false].map((done) => counted.filter((group) => (group.status === 'DELIVERED') === done))
      const sum = (list) => roundMoney(list.reduce((n, group) => n + netTotal(group._sum), 0), currency.decimalPlaces)
      const count = (list) => list.reduce((n, group) => n + group._count, 0)
      return {
        ...range?.label,
        currency,
        otherCurrencyOrders: count(groups) - count(counted),
        total: sum(counted),
        delivered: sum(delivered),
        inProgress: sum(rest),
        deliveredOrders: count(delivered),
      }
    }
    await sendList(req, res, {
      model: 'order',
      args: {
        select: {
          id: true,
          createdAt: true,
          status: true,
          paymentMethod: true,
          subtotal: true,
          offerDiscount: true,
          couponDiscount: true,
          deliveryFee: true,
          total: true,
          refunded: true,
          ...orderCurrencySelect,
        },
      },
      where,
      search: (q) => [{ id: has(q) }],
      filters: { status: byStatus, payment: byPayment },
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        subtotal: (dir) => ({ subtotal: dir }),
        total: (dir) => ({ total: dir }),
        status: (dir) => ({ status: dir }),
        payment: (dir) => ({ paymentMethod: dir }),
      },
      sort: ['created', 'desc'],
      map: (orders) => orders.map(serializeOrder),
      extra: async () => ({ totals: await totals() }),
      all: async (orders) => ({ ...(await totals()), orders }),
    })
  }),
)

const offerInclude = { product: { select: { id: true, name: true, price: true } } }
const serializeOffer = (offer, currency) => ({ ...offer, currency, isLive: isOfferLive(offer) })

async function parseOffer(req, existing) {
  const { body } = req
  const data = {}
  const has = (field) => !existing || body[field] !== undefined
  if (has('name')) data.name = text(body.name, 'Name', 80)
  if (has('type')) {
    data.type = String(body.type || '').toUpperCase()
    if (!['PERCENT', 'FIXED'].includes(data.type)) {
      throw new AppError(400, 'Offer type must be PERCENT or FIXED')
    }
  }
  if (has('value')) {
    const fixed = (data.type ?? existing?.type) === 'FIXED'
    data.value = money(body.value, 'Discount', fixed ? req.store.currency.decimalPlaces : 2)
  }
  if (body.startsAt !== undefined) data.startsAt = date(body.startsAt, 'Start date')
  if (has('endsAt')) data.endsAt = date(body.endsAt, 'End date')
  if (body.isActive !== undefined) data.isActive = bool(body.isActive, 'isActive')
  if (body.maxUses !== undefined) {
    data.maxUses = body.maxUses === null || body.maxUses === '' ? null : integer(body.maxUses, 'Max uses', { min: 1 })
  }
  if (body.productId !== undefined) {
    data.productId = body.productId ? String(body.productId) : null
  }

  const merged = { startsAt: new Date(), productId: null, ...existing, ...data }
  if (merged.type === 'PERCENT' && merged.value >= 100) {
    throw new AppError(400, 'A percent offer must be below 100')
  }
  if (merged.endsAt <= merged.startsAt) throw new AppError(400, 'End date must be after the start date')
  if (merged.productId) {
    const product = await prisma.product.findFirst({
      where: { id: merged.productId, storeId: req.store.id },
    })
    if (!product) throw new AppError(404, 'Product not found')
    if (merged.type === 'FIXED' && merged.value >= product.price) {
      throw new AppError(400, 'The discount must be less than the product price')
    }
  }
  return { data, merged }
}

router.get(
  '/offers',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await sendList(req, res, {
      model: 'offer',
      args: { include: offerInclude },
      where: { storeId: req.store.id },
      search: (q) => [{ name: has(q) }, { product: { name: has(q) } }],
      filters: { status: byOfferStatus, type: byOfferType, scope: (value) => ({ store: { productId: null }, product: { productId: { not: null } } })[value] },
      sorts: {
        created: (dir) => ({ createdAt: dir }),
        name: (dir) => ({ name: dir }),
        ends: (dir) => ({ endsAt: dir }),
        used: (dir) => ({ usedCount: dir }),
      },
      sort: ['created', 'desc'],
      map: (offers) => offers.map((offer) => serializeOffer(offer, req.store.currency)),
    })
  }),
)

router.post(
  '/offers',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const { data } = await parseOffer(req)
    if (data.endsAt <= new Date()) throw new AppError(400, 'End date must be in the future')
    const offer = await withStoreLock(req.store.id, async (tx) => {
      if (data.isActive !== false) await assertCanActivateOffer(req.store.id, tx)
      return tx.offer.create({
        data: { ...data, storeId: req.store.id },
        include: offerInclude,
      })
    })
    res.status(201).json(serializeOffer(offer, req.store.currency))
  }),
)

router.patch(
  '/offers/:id',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await findOwned('offer', req, 'Offer')
    const updated = await withStoreLock(req.store.id, async (tx) => {
      const existing = await tx.offer.findUniqueOrThrow({ where: { id: req.params.id } })
      const { data, merged } = await parseOffer(req, existing)
      // Turning an offer on, or extending one that ended, takes a slot. Editing one that
      // already holds a slot does not.
      const now = new Date()
      const heldSlot = existing.isActive && existing.endsAt > now
      if (!heldSlot && merged.isActive && merged.endsAt > now) {
        await assertCanActivateOffer(req.store.id, tx, existing.id)
      }
      return tx.offer.update({ where: { id: existing.id }, data, include: offerInclude })
    })
    res.json(serializeOffer(updated, req.store.currency))
  }),
)

router.delete(
  '/offers/:id',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const offer = await findOwned('offer', req, 'Offer')
    await prisma.offer.delete({ where: { id: offer.id } })
    res.json({ ok: true })
  }),
)

async function billing(storeId) {
  const subscription = await getSubscription(storeId)
  const [effectivePlan, usage, plans] = await Promise.all([
    getEffectivePlan(storeId),
    getUsage(storeId),
    // An ended plan that is hidden cannot be asked for again.
    listPlans(isLapsed(subscription) ? undefined : subscription.planId),
  ])
  return {
    plan: subscription.plan,
    effectivePlan,
    status: subscription.status,
    lapsed: isLapsed(subscription),
    currentPeriodEnd: subscription.currentPeriodEnd,
    requestedPlan: subscription.requestedPlan,
    requestedAt: subscription.requestedAt,
    usage,
    plans,
  }
}

router.get(
  '/billing',
  ownerOnly,
  asyncHandler(async (req, res) => {
    res.json(await billing(req.store.id))
  }),
)

// A more expensive plan is only requested: an admin applies it once payment is settled.
// A cheaper plan applies at once. Stripe Checkout would replace the request step.
router.post(
  '/billing/plan',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const storeId = req.store.id
    const plan = await prisma.plan.findUnique({ where: { id: String(req.body.planId || '') } })
    if (!plan?.isActive) throw new AppError(404, 'Plan not found')

    await withStoreLock(storeId, async (tx) => {
      const subscription = await getSubscription(storeId, tx)
      const lapsed = isLapsed(subscription)
      if (subscription.planId === plan.id && !lapsed) {
        throw new AppError(400, `You are already on the ${plan.name} plan`)
      }
      const free = plan.price === 0
      const cheaper = plan.price < subscription.plan.price && !lapsed
      await tx.subscription.update({
        where: { storeId },
        data:
          free || cheaper
            ? {
                planId: plan.id,
                status: free ? 'active' : subscription.status,
                currentPeriodEnd: free ? null : subscription.currentPeriodEnd ?? periodEndFrom(),
                requestedPlanId: null,
                requestedAt: null,
              }
            : { requestedPlanId: plan.id, requestedAt: new Date() },
      })
    })
    res.json(await billing(storeId))
  }),
)

router.delete(
  '/billing/request',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await prisma.subscription.updateMany({
      where: { storeId: req.store.id },
      data: { requestedPlanId: null, requestedAt: null },
    })
    res.json(await billing(req.store.id))
  }),
)

// For the price labels on forms. Everyone who works in the store may read it.
router.get('/currency', can(...PERMISSIONS), (req, res) => {
  res.json(req.store.currency)
})

router.get('/store', ownerOnly, (req, res) => {
  res.json({ ...req.store, slug: req.store.username, location: locationOf(req.store) })
})

// The username is the public URL, so it cannot be changed here. A new currency changes no
// price: 29 stays 29.
router.patch(
  '/store',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const { body } = req
    const data = {}
    if (body.name !== undefined) data.name = text(body.name, 'Name', 80)
    if (body.description !== undefined) data.description = text(body.description, 'Description', 2000)
    if (body.email !== undefined) data.email = email(body.email)
    if (body.contact !== undefined) data.contact = text(body.contact, 'Contact', 40)
    if (body.address !== undefined) data.address = text(body.address, 'Address', 300)
    if (body.location !== undefined) Object.assign(data, location(body.location))
    const places = req.store.currency.decimalPlaces
    if (body.deliveryFee !== undefined) data.deliveryFee = moneyOrZero(body.deliveryFee, 'Delivery fee', places)
    if (body.freeDeliveryFrom !== undefined) data.freeDeliveryFrom = moneyOrZero(body.freeDeliveryFrom, 'Free delivery', places) || null
    if (body.returnDays !== undefined) data.returnDays = integer(body.returnDays || 0, 'Return days', { max: 90 })
    if (body.logo !== undefined) data.logo = body.logo ? image(body.logo, 'Logo') : ''
    const store = await prisma.$transaction(async (tx) => {
      if (body.currency !== undefined) data.currencyId = await lockActiveCurrency(tx, String(body.currency))
      return tx.store.update({
        where: { id: req.store.id },
        data,
        include: { currency: { select: currencySelect } },
      })
    })
    await removeUnused([req.store.logo], [store.logo])
    res.json({ ...store, slug: store.username, location: locationOf(store) })
  }),
)

const staffSelect = {
  id: true,
  email: true,
  role: true,
  permissions: true,
  createdAt: true,
  joinedAt: true,
  user: { select: { name: true, image: true } },
}

router.get(
  '/staff',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const [members, plan] = await Promise.all([
      prisma.staffMember.findMany({
        where: { storeId: req.store.id },
        select: staffSelect,
        orderBy: { createdAt: 'asc' },
      }),
      getEffectivePlan(req.store.id),
    ])
    res.json({ members, maxStaff: plan.maxStaff, permissions: PERMISSIONS, roles: ROLE_PERMISSIONS })
  }),
)

router.post(
  '/staff',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const address = email(req.body.email).toLowerCase()
    const access = parseStaffAccess(req.body)
    if (address === req.user.email) throw new AppError(400, 'You already own this store')
    const member = await withStoreLock(req.store.id, async (tx) => {
      const where = { storeId_email: { storeId: req.store.id, email: address } }
      if (await tx.staffMember.findUnique({ where })) throw new AppError(409, 'You already invited this email address')
      await assertCanAddStaff(req.store.id, tx)
      return tx.staffMember.create({ data: { ...access, email: address, storeId: req.store.id }, select: staffSelect })
    })
    const { sent } = await sendStaffInvite(address, req.store.name, siteUrl('/staff-invite'), req.store.id)
    res.status(201).json({ ...member, emailSent: sent })
  }),
)

router.patch(
  '/staff/:id',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const member = await findOwned('staffMember', req, 'Staff member')
    const data = parseStaffAccess(req.body, member)
    res.json(await prisma.staffMember.update({ where: { id: member.id }, data, select: staffSelect }))
  }),
)

// Permissions are read on every request, so access ends at once.
router.delete(
  '/staff/:id',
  ownerOnly,
  asyncHandler(async (req, res) => {
    const member = await findOwned('staffMember', req, 'Staff member')
    await prisma.staffMember.delete({ where: { id: member.id } })
    res.json({ ok: true })
  }),
)

router.get(
  '/integrations',
  ownerOnly,
  asyncHandler(async (req, res) => {
    res.json(await catalogForStore(req.store.id))
  }),
)

router.get(
  '/integrations/smtp',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await assertIntegrationAllowed(req.store.id, 'smtp')
    const record = await getStoreSmtpRecord(req.store.id)
    res.json({
      ...publicSmtpSettings(record),
      fromName: record?.fromName || req.store.name,
    })
  }),
)

router.put(
  '/integrations/smtp',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await assertIntegrationAllowed(req.store.id, 'smtp')
    const existing = await getStoreSmtpRecord(req.store.id)
    const data = parseSmtpBody(req.body, existing, req.store.name)
    const passwordEnc = data.password ? encryptSecret(data.password) : existing?.passwordEnc || ''
    const record = await prisma.storeSmtp.upsert({
      where: { storeId: req.store.id },
      create: {
        storeId: req.store.id,
        enabled: data.enabled,
        host: data.host,
        port: data.port,
        secure: data.secure,
        username: data.username,
        passwordEnc,
        fromEmail: data.fromEmail,
        fromName: data.fromName,
      },
      update: {
        enabled: data.enabled,
        host: data.host,
        port: data.port,
        secure: data.secure,
        username: data.username,
        passwordEnc,
        fromEmail: data.fromEmail,
        fromName: data.fromName,
      },
    })
    res.json(publicSmtpSettings(record))
  }),
)

router.post(
  '/integrations/smtp/test',
  ownerOnly,
  asyncHandler(async (req, res) => {
    await assertIntegrationAllowed(req.store.id, 'smtp')
    const record = await getStoreSmtpRecord(req.store.id)
    const to = String(req.body.to || req.user.email || '').trim().toLowerCase()
    if (!to || !to.includes('@')) {
      throw new AppError(400, 'Enter a valid test email address')
    }
    await sendMail({
      to,
      subject: `${req.store.name} SMTP test`,
      text: `This is a test email from ${req.store.name}. SMTP is working.`,
      html: `<p>This is a test email from ${req.store.name}. SMTP is working.</p>`,
      settings: record,
    })
    res.json({ ok: true, to })
  }),
)

// WhatsApp and tawk.to.
router.get(
  '/integrations/:key/settings',
  ownerOnly,
  asyncHandler(async (req, res) => {
    res.json(await getChatSettings(req.store, req.params.key))
  }),
)

router.put(
  '/integrations/:key/settings',
  ownerOnly,
  asyncHandler(async (req, res) => {
    res.json(await saveChatSettings(req.store, req.params.key, req.body))
  }),
)

router.post(
  '/integrations/:key/request',
  ownerOnly,
  asyncHandler(async (req, res) => {
    res.status(201).json(await requestIntegration(req.store.id, req.params.key))
  }),
)

export default router
