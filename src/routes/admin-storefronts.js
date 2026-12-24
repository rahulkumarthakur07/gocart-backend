import { Router } from 'express'
import { AppError, asyncHandler } from '../lib/http.js'
import { prisma } from '../lib/prisma.js'
import { BLOCKS } from '../lib/site-blocks.js'
import { saveSiteSettings, saveStoreControl, siteSettings } from '../lib/site-control.js'
import { revertTo, siteState, versionPage } from '../lib/sites.js'
import { integer } from '../lib/validate.js'

// The pages of the stores: what they may do, what they did, and taking one down. Mounted by
// admin.js, which checks the admin role.
const router = Router()

const OPEN = { customization: true, customCss: true, suspended: false, reason: '' }
const MONTH = 30 * 24 * 60 * 60 * 1000

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const [settings, stores, refused] = await Promise.all([
      siteSettings(),
      prisma.store.findMany({
        where: { OR: [{ siteDrafts: { some: {} } }, { siteVersions: { some: {} } }, { siteControl: { isNot: null } }] },
        select: {
          id: true, name: true, username: true, siteLiveNumber: true, siteTemplateName: true,
          siteControl: { select: { customization: true, customCss: true, suspended: true, reason: true } },
          siteVersions: { select: { createdAt: true }, orderBy: { number: 'desc' }, take: 1 },
        },
        orderBy: { name: 'asc' },
      }),
      prisma.storeSiteEvent.groupBy({
        by: ['storeId'],
        where: { kind: 'refused', createdAt: { gt: new Date(Date.now() - MONTH) } },
        _count: { _all: true },
      }),
    ])
    const counts = new Map(refused.map((row) => [row.storeId, row._count._all]))
    res.json({
      settings,
      sections: Object.entries(BLOCKS).filter(([, block]) => !block.always).map(([type, { label, theme }]) => ({ type, label, theme: theme ?? null })),
      stores: stores.map(({ siteControl, siteVersions, siteLiveNumber, siteTemplateName, username, ...store }) => ({
        ...store,
        slug: username,
        live: siteLiveNumber,
        templateName: siteTemplateName,
        publishedAt: siteVersions[0]?.createdAt ?? null,
        control: siteControl ?? OPEN,
        refused: counts.get(store.id) ?? 0,
      })),
    })
  }),
)

router.put(
  '/settings',
  asyncHandler(async (req, res) => {
    res.json(await saveSiteSettings(req.body))
  }),
)

const versionNumber = (req) => integer(req.params.number, 'Version', { min: 1, max: 2 ** 31 - 1 })

async function detail(storeId) {
  const store = await prisma.store.findUnique({
    where: { id: storeId },
    select: { id: true, name: true, username: true, siteControl: { select: { customization: true, customCss: true, suspended: true, reason: true } } },
  })
  if (!store) throw new AppError(404, 'Store not found')
  const [{ versions, live }, events] = await Promise.all([
    siteState(storeId),
    prisma.storeSiteEvent.findMany({
      where: { storeId },
      select: { id: true, kind: true, actor: true, detail: true, createdAt: true },
      orderBy: { id: 'desc' },
      take: 100,
    }),
  ])
  return { id: store.id, name: store.name, slug: store.username, control: store.siteControl ?? OPEN, live, versions, events }
}

router.get('/:id', asyncHandler(async (req, res) => res.json(await detail(req.params.id))))

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    await saveStoreControl(req.params.id, req.body, req.user.name)
    res.json(await detail(req.params.id))
  }),
)

router.get('/:id/versions/:number', asyncHandler(async (req, res) => res.json(await versionPage(req.params.id, versionNumber(req)))))

router.post(
  '/:id/versions/:number/revert',
  asyncHandler(async (req, res) => {
    await revertTo(req.params.id, versionNumber(req), req.user.name, { byAdmin: true })
    res.json(await detail(req.params.id))
  }),
)

export default router
