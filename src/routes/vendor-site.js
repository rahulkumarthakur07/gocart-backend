import { asyncHandler } from '../lib/http.js'
import { countTry } from '../lib/limits.js'
import { answerPublish, checkCss, checkDraft, publishDraft, renameSiteTemplate, revertTo, saveDraft, saveEditor, selectTemplate, siteState, unpublishSite, updateDraft, versionPage } from '../lib/sites.js'
import { prisma } from '../lib/prisma.js'
import { BUILDER } from '../lib/site-starters.js'
import { ownerOnly } from '../lib/staff.js'
import { integer } from '../lib/validate.js'

const versionNumber = (req) => integer(req.params.number, 'Version', { min: 1, max: 2 ** 31 - 1 })

// Per store, over all its people and tabs.
const saves = (storeId) => countTry(['site-save', storeId], 200, 10)
const publishes = (storeId) => countTry(['site-publish', storeId], 40, 60)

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

  // With what the editor builds free sections from. It never changes, so saving does not send it again.
  router.get(
    '/site',
    ownerOnly,
    asyncHandler(async (req, res) => {
      res.json({ ...(await siteState(req.store.id)), builder: BUILDER })
    }),
  )
  route('put', '/site/name', (storeId, req) => renameSiteTemplate(storeId, req.body.name))
  route('put', '/site/template', (storeId, req) => selectTemplate(storeId, String(req.body.templateId ?? '')))
  // Texts and images only. /site/design takes the whole page.
  route('put', '/site/draft', async (storeId, req) => {
    await saves(storeId)
    await saveDraft(storeId, String(req.body.templateId ?? ''), req.body.content, req.user.name)
  })
  route('put', '/site/design', async (storeId, req) => {
    await saves(storeId)
    const { page, content, updatedAt } = req.body
    await saveEditor(storeId, { templateId: String(req.body.templateId ?? ''), page, content, updatedAt }, req.user.name)
  })
  route('post', '/site/draft/update', (storeId) => updateDraft(storeId))
  route('post', '/site/publish', async (storeId, req) => {
    await publishes(storeId)
    const note = String(req.body.note ?? '').trim().slice(0, 200)
    await publishDraft(storeId, req.user.name, note)
  })
  route('post', '/site/unpublish', (storeId, req) => unpublishSite(storeId, req.user.name))
  route('post', '/site/publish-ask', (storeId, req) => answerPublish(storeId, req.body.yes === true, req.user.name))
  route('post', '/site/versions/:number/revert', async (storeId, req) => {
    await publishes(storeId)
    await revertTo(storeId, versionNumber(req), req.user.name)
  })

  // For the preview while CSS is written. Saves nothing.
  router.post(
    '/site/css',
    ownerOnly,
    asyncHandler(async (req, res) => {
      await countTry(['site-css', req.store.id], 400, 10)
      res.json(await checkCss(req.store.id, req.body.css))
    }),
  )

  // What stands in the way of publishing the draft.
  router.get(
    '/site/check',
    ownerOnly,
    asyncHandler(async (req, res) => {
      res.json({ problems: await checkDraft(req.store.id) })
    }),
  )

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
