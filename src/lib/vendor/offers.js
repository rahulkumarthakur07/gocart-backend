// A store's offers. See products.js for ctx.
import { AppError } from '../http.js'
import { byOfferStatus, byOfferType, has } from '../lists.js'
import { assertCanActivateOffer, withStoreLock } from '../plans.js'
import { isOfferLive } from '../pricing.js'
import { prisma } from '../prisma.js'
import { bool, date, integer, money, text } from '../validate.js'

const offerInclude = { product: { select: { id: true, name: true, price: true } } }
const serializeOffer = (offer, currency) => ({ ...offer, currency, isLive: isOfferLive(offer) })

async function parseOffer(store, body, existing) {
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
    data.value = money(body.value, 'Discount', fixed ? store.currency.decimalPlaces : 2)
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
      where: { id: merged.productId, storeId: store.id },
    })
    if (!product) throw new AppError(404, 'Product not found')
    if (merged.type === 'FIXED' && merged.value >= product.price) {
      throw new AppError(400, 'The discount must be less than the product price')
    }
  }
  return { data, merged }
}

export function offerList({ store }) {
  return {
    model: 'offer',
    args: { include: offerInclude },
    where: { storeId: store.id },
    search: (q) => [{ name: has(q) }, { product: { name: has(q) } }],
    filters: { status: byOfferStatus, type: byOfferType, scope: (value) => ({ store: { productId: null }, product: { productId: { not: null } } })[value] },
    sorts: {
      created: (dir) => ({ createdAt: dir }),
      name: (dir) => ({ name: dir }),
      ends: (dir) => ({ endsAt: dir }),
      used: (dir) => ({ usedCount: dir }),
    },
    sort: ['created', 'desc'],
    map: (offers) => offers.map((offer) => serializeOffer(offer, store.currency)),
  }
}

export async function findOffer({ store }, id) {
  const offer = await prisma.offer.findFirst({ where: { id: String(id), storeId: store.id } })
  if (!offer) throw new AppError(404, 'Offer not found')
  return offer
}

export async function createOffer({ store }, body) {
  const { data } = await parseOffer(store, body)
  if (data.endsAt <= new Date()) throw new AppError(400, 'End date must be in the future')
  const offer = await withStoreLock(store.id, async (tx) => {
    if (data.isActive !== false) await assertCanActivateOffer(store.id, tx)
    return tx.offer.create({
      data: { ...data, storeId: store.id },
      include: offerInclude,
    })
  })
  return serializeOffer(offer, store.currency)
}

export async function updateOffer({ store }, id, body) {
  await findOffer({ store }, id)
  const updated = await withStoreLock(store.id, async (tx) => {
    const existing = await tx.offer.findUniqueOrThrow({ where: { id: String(id) } })
    const { data, merged } = await parseOffer(store, body, existing)
    // Turning an offer on, or extending one that ended, takes a slot. Editing one that
    // already holds a slot does not.
    const now = new Date()
    const heldSlot = existing.isActive && existing.endsAt > now
    if (!heldSlot && merged.isActive && merged.endsAt > now) {
      await assertCanActivateOffer(store.id, tx, existing.id)
    }
    return tx.offer.update({ where: { id: existing.id }, data, include: offerInclude })
  })
  return serializeOffer(updated, store.currency)
}
