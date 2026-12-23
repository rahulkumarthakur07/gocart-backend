import { asyncHandler } from '../lib/http.js'
import { answerPublish, publishDraft, renameSiteTemplate, revertTo, saveDraft, selectTemplate, siteState, unpublishSite, updateDraft, versionPage } from '../lib/sites.js'
import { prisma } from '../lib/prisma.js'
import { ownerOnly } from '../lib/staff.js'
import { integer } from '../lib/validate.js'

const versionNumber = (req) => integer(req.params.number, 'Version', { min: 1, max: 2 ** 31 - 1 })

// The store's public page. Added to the vendor router itself rather than mounted on it, so the
// test that lists every vendor route sees these too. Most answer with the whole state.
export function addSiteRoutes(router) {
  const route = (method, path, run) =>
    router[method](
      path,
      ownerOnly,
      asyncHandler(async (req, res) => {
        await run?.(req.store.id, req)
        res.json(await siteState(req.store.id))
      }),
    )

  route('get', '/site')
  route('put', '/site/name', (storeId, req) => renameSiteTemplate(storeId, req.body.name))
  route('put', '/site/template', (storeId, req) => selectTemplate(storeId, String(req.body.templateId ?? '')))
  route('put', '/site/draft', (storeId, req) => saveDraft(storeId, String(req.body.templateId ?? ''), req.body.content))
  route('post', '/site/draft/update', (storeId) => updateDraft(storeId))
  route('post', '/site/publish', (storeId, req) => {
    const note = String(req.body.note ?? '').trim().slice(0, 200)
    return publishDraft(storeId, req.user.name, note)
  })
  route('post', '/site/unpublish', (storeId) => unpublishSite(storeId))
  route('post', '/site/publish-ask', (storeId, req) => answerPublish(storeId, req.body.yes === true, req.user.name))
  route('post', '/site/versions/:number/revert', (storeId, req) =>
    revertTo(storeId, versionNumber(req), req.user.name))

  // Who signed up for the newsletter on the store page.
  router.get(
    '/site/subscribers',
    ownerOnly,
    asyncHandler(async (req, res) => {
      res.json(await prisma.storeSubscriber.findMany({
        where: { storeId: req.store.id },
        select: { email: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }))
    }),
  )

  router.get(
    '/site/versions/:number',
    ownerOnly,
    asyncHandler(async (req, res) => {
      res.json(await versionPage(req.store.id, versionNumber(req)))
    }),
  )
}
