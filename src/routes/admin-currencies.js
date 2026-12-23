import { Router } from 'express'
import { prisma } from '../lib/prisma.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { bool, integer, text } from '../lib/validate.js'

// Mounted by admin.js, which checks the admin role.
const router = Router()

function parseLocale(value) {
  const locale = text(value, 'Locale', 35)
  try {
    return Intl.getCanonicalLocales(locale)[0]
  } catch {
    throw new AppError(400, 'Locale must look like en-US')
  }
}

function parseCurrency(body, existing) {
  const data = {}
  const has = (field) => !existing || body[field] !== undefined
  if (has('code')) {
    data.code = text(body.code, 'Code', 3).toUpperCase()
    if (!/^[A-Z]{3}$/.test(data.code)) throw new AppError(400, 'Code must be three letters, like USD')
  }
  if (has('name')) data.name = text(body.name, 'Name', 60)
  if (has('symbol')) data.symbol = text(body.symbol, 'Symbol', 8)
  if (has('decimalPlaces')) data.decimalPlaces = integer(body.decimalPlaces ?? 2, 'Decimal places', { max: 4 })
  if (body.locale !== undefined) data.locale = parseLocale(body.locale || 'en-US')
  if (body.isActive !== undefined) data.isActive = bool(body.isActive, 'isActive')
  if (body.isDefault !== undefined) data.isDefault = bool(body.isDefault, 'isDefault')

  const merged = { isActive: true, isDefault: false, ...existing, ...data }
  if (existing?.isDefault && !merged.isDefault) {
    throw new AppError(409, 'Make another currency the default instead')
  }
  if (merged.isDefault && !merged.isActive) {
    throw new AppError(409, existing?.isDefault
      ? 'The default currency cannot be deactivated'
      : 'Activate this currency before making it the default')
  }
  return data
}

// One change at a time, so there is always exactly one default.
function changeCurrencies(fn) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE "Currency" IN SHARE ROW EXCLUSIVE MODE`
    return fn(tx)
  })
}

async function clearDefault(tx) {
  await tx.currency.updateMany({ where: { isDefault: true }, data: { isDefault: false } })
}

async function usage(client) {
  const [stores, orders] = await Promise.all([
    client.store.groupBy({ by: ['currencyId'], _count: true }),
    client.order.groupBy({ by: ['currencyCode'], _count: true }),
  ])
  const storesOf = new Map(stores.map((row) => [row.currencyId, row._count]))
  const ordersOf = new Map(orders.map((row) => [row.currencyCode, row._count]))
  return (currency) => ({
    ...currency,
    stores: storesOf.get(currency.id) || 0,
    orders: ordersOf.get(currency.code) || 0,
  })
}

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const [currencies, withUsage] = await Promise.all([
      prisma.currency.findMany({ orderBy: { code: 'asc' } }),
      usage(prisma),
    ])
    res.json(currencies.map(withUsage))
  }),
)

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const data = parseCurrency(req.body)
    const created = await changeCurrencies(async (tx) => {
      if (await tx.currency.findUnique({ where: { code: data.code } })) {
        throw new AppError(409, `${data.code} already exists`)
      }
      if (data.isDefault) await clearDefault(tx)
      return (await usage(tx))(await tx.currency.create({ data }))
    })
    res.status(201).json(created)
  }),
)

// There is no delete: a currency that is not wanted any more is deactivated.
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params
    const updated = await changeCurrencies(async (tx) => {
      // Waits for a store that is choosing this currency right now, so it is counted below.
      await tx.$queryRaw`SELECT "id" FROM "Currency" WHERE "id" = ${id} FOR UPDATE`
      const existing = await tx.currency.findUnique({ where: { id } })
      if (!existing) throw new AppError(404, 'Currency not found')
      const data = parseCurrency(req.body, existing)
      const { stores, orders } = (await usage(tx))(existing)
      const used = stores > 0 || orders > 0

      if (data.code !== undefined && data.code !== existing.code) {
        if (used) throw new AppError(409, 'The code cannot change once a store or an order uses it')
        if (await tx.currency.findUnique({ where: { code: data.code } })) {
          throw new AppError(409, `${data.code} already exists`)
        }
      }
      if (existing.isActive && data.isActive === false && used) {
        throw new AppError(409, stores
          ? 'A store uses this currency, so it cannot be deactivated'
          : 'Orders were placed in this currency, so it cannot be deactivated')
      }
      if (data.isDefault && !existing.isDefault) await clearDefault(tx)
      return (await usage(tx))(await tx.currency.update({ where: { id }, data }))
    })
    res.json(updated)
  }),
)

export default router
