import { parsePeriod } from '../lib/analytics.js'
import { AppError, asyncHandler } from '../lib/http.js'
import { has, loadList, oneOf } from '../lib/lists.js'
import { assertCanAddShareLink, getEffectivePlan, withStoreLock } from '../lib/plans.js'
import { prisma } from '../lib/prisma.js'
import { freeCode, linkFeatures, linkInclude, linkSeries, serializeLinks, storeLinkTotals } from '../lib/share-links.js'
import { can, ownerOnly } from '../lib/staff.js'
import { bool, optionalText, text } from '../lib/validate.js'

function parseName(value) {
  const name = text(value, 'Name', 60)
  if (name.length < 2) throw new AppError(400, 'Name must be at least 2 characters')
  return name
}

// A link only leads to a product shoppers can open in this store.
async function publishedProduct(storeId, value) {
  if (!value) throw new AppError(400, 'Choose a product')
  const product = await prisma.product.findFirst({ where: { id: String(value), storeId, published: true }, select: { id: true } })
  if (!product) throw new AppError(400, 'Choose a published product of your store')
  return product.id
}

async function findLink(req) {
  const link = await prisma.shareLink.findFirst({ where: { id: req.params.id, storeId: req.store.id }, include: linkInclude })
  if (!link) throw new AppError(404, 'Link not found')
  return link
}

async function viewOf(req) {
  const plan = await getEffectivePlan(req.store.id)
  return { plan, range: parsePeriod(req.query, '30d'), currency: req.store.currency, features: linkFeatures(plan, !req.staff) }
}

const serializeOne = async (req, link) => (await serializeLinks([link], await viewOf(req)))[0]

// Tracked links. Added to the vendor router itself, like the routes of vendor-site.js. Staff who
// may see orders can look at them; only the owner changes them.
export function addLinkRoutes(router) {
  // ?range= and the like choose the days that are counted, not which links are listed.
  router.get(
    '/links',
    can('orders.read'),
    asyncHandler(async (req, res) => {
      const storeId = req.store.id
      const { plan, ...view } = await viewOf(req)
      const summary = async () => {
        const [links, totals] = await Promise.all([prisma.shareLink.count({ where: { storeId } }), storeLinkTotals(storeId, view)])
        return {
          period: { ...view.range.label, days: view.range.days },
          currency: view.currency,
          features: view.features,
          totals: { links, ...totals },
          maxShareLinks: plan.maxShareLinks,
        }
      }
      res.json(await loadList(req.query, {
        model: 'shareLink',
        args: { include: linkInclude },
        where: { storeId },
        search: (q) => [{ name: has(q) }],
        filters: {
          kind: oneOf(['STORE', 'PRODUCT'], (kind) => ({ kind })),
          status: oneOf(['active', 'paused'], (status) => ({ isActive: status === 'active' })),
        },
        sorts: { created: (dir) => ({ createdAt: dir }), name: (dir) => ({ name: dir }) },
        sort: ['created', 'desc'],
        map: (links) => serializeLinks(links, view),
        extra: summary,
        all: async (items) => ({ items, ...(await summary()) }),
      }))
    }),
  )

  router.post(
    '/links',
    ownerOnly,
    asyncHandler(async (req, res) => {
      const storeId = req.store.id
      const kind = String(req.body.kind ?? '').toUpperCase()
      if (!['STORE', 'PRODUCT'].includes(kind)) throw new AppError(400, 'Choose a store or a product link')
      const data = {
        storeId,
        kind,
        name: parseName(req.body.name),
        note: optionalText(req.body.note, 'Note', 140),
        productId: kind === 'PRODUCT' ? await publishedProduct(storeId, req.body.productId) : null,
      }
      const link = await withStoreLock(storeId, async (tx) => {
        await assertCanAddShareLink(storeId, tx)
        return tx.shareLink.create({ data: { ...data, code: await freeCode(tx) }, include: linkInclude })
      })
      res.status(201).json(await serializeOne(req, link))
    }),
  )

  router.get(
    '/links/:id',
    can('orders.read'),
    asyncHandler(async (req, res) => {
      const link = await findLink(req)
      const { range, currency, features } = await viewOf(req)
      const view = { range, currency, features }
      const [[counted], series] = await Promise.all([serializeLinks([link], view), linkSeries(link.id, view)])
      res.json({ ...counted, period: { ...range.label, days: range.days }, currency, features, series })
    }),
  )

  // The code never changes, so a link that was shared keeps working.
  router.patch(
    '/links/:id',
    ownerOnly,
    asyncHandler(async (req, res) => {
      const link = await findLink(req)
      const { body } = req
      const data = {}
      if (body.name !== undefined) data.name = parseName(body.name)
      if (body.note !== undefined) data.note = optionalText(body.note, 'Note', 140)
      if (body.isActive !== undefined) data.isActive = bool(body.isActive, 'isActive')
      if (body.kind !== undefined && body.kind !== link.kind) throw new AppError(400, 'The type of a link cannot be changed')
      if (body.productId !== undefined && body.productId !== link.productId) {
        if (link.kind !== 'PRODUCT') throw new AppError(400, 'A store link has no product')
        data.productId = await publishedProduct(req.store.id, body.productId)
      }
      res.json(await serializeOne(req, await prisma.shareLink.update({ where: { id: link.id }, data, include: linkInclude })))
    }),
  )

  // Its clicks go with it. Orders stay, without the link.
  router.delete(
    '/links/:id',
    ownerOnly,
    asyncHandler(async (req, res) => {
      const { id } = await findLink(req)
      await prisma.shareLink.delete({ where: { id } })
      res.json({ ok: true })
    }),
  )
}
