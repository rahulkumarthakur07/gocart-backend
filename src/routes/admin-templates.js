import { Router } from 'express'
import { AppError, asyncHandler } from '../lib/http.js'
import { removeUnused } from '../lib/images.js'
import { prisma } from '../lib/prisma.js'
import { BLOCKS, THEMES, imagesIn, parsePage } from '../lib/site-blocks.js'
import { DESIGN, PRESETS, SECTION_STYLE } from '../lib/site-design.js'
import { BUILDER } from '../lib/site-starters.js'
import { image, text } from '../lib/validate.js'

// Mounted by admin.js, which checks the admin role.
const router = Router()

const include = {
  plans: { select: { planId: true } },
  _count: { select: { drafts: true } },
}

function serialize({ plans, _count, ...template }) {
  return {
    ...template,
    planIds: plans.map((row) => row.planId),
    // Stores that worked on it. While there are any it cannot be deleted.
    stores: _count.drafts,
    changed: JSON.stringify(template.draft) !== JSON.stringify(template.published),
  }
}

async function find(id) {
  const template = await prisma.template.findUnique({ where: { id }, include })
  if (!template) throw new AppError(404, 'Template not found')
  return template
}

async function parseTemplate(body, existing) {
  const data = {}
  if (!existing || body.name !== undefined) data.name = text(body.name, 'Name', 60)
  if (body.description !== undefined) {
    data.description = String(body.description ?? '').trim()
    if (data.description.length > 200) throw new AppError(400, 'Description must be 200 characters or fewer')
  }
  if (body.thumbnail !== undefined) data.thumbnail = body.thumbnail ? image(body.thumbnail, 'Preview image') : ''
  if (!existing || body.page !== undefined) data.draft = parsePage(body.page)
  if (body.planIds !== undefined) {
    if (!Array.isArray(body.planIds)) throw new AppError(400, 'Plans must be a list')
    const planIds = [...new Set(body.planIds.map(String))]
    if ((await prisma.plan.count({ where: { id: { in: planIds } } })) !== planIds.length) throw new AppError(400, 'Unknown plan')
    data.plans = { ...(existing ? { deleteMany: {} } : {}), create: planIds.map((planId) => ({ planId })) }
  }
  return data
}

async function freeSlug(name) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'template'
  const taken = new Set((await prisma.template.findMany({ where: { slug: { startsWith: slug } }, select: { slug: true } })).map((row) => row.slug))
  let free = slug
  for (let n = 2; taken.has(free); n += 1) free = `${slug}-${n}`
  return free
}

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const [templates, plans] = await Promise.all([
      prisma.template.findMany({ include, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
      prisma.plan.findMany({ select: { id: true, name: true }, orderBy: { sortOrder: 'asc' } }),
    ])
    res.json({ templates: templates.map(serialize), plans, blocks: BLOCKS, themes: THEMES, design: DESIGN, sectionStyle: SECTION_STYLE, presets: PRESETS, builder: BUILDER })
  }),
)

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const data = await parseTemplate(req.body)
    const template = await prisma.template.create({ data: { ...data, slug: await freeSlug(data.name) }, include })
    res.status(201).json(serialize(template))
  }),
)

// Name, description, preview image and plans count at once. The page stays a draft.
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const existing = await find(req.params.id)
    const data = await parseTemplate(req.body, existing)
    const template = await prisma.template.update({ where: { id: existing.id }, data, include })
    await removeUnused([existing.thumbnail, ...imagesIn(existing.draft)], [template.thumbnail, ...imagesIn(template.draft)])
    res.json(serialize(template))
  }),
)

// Stores that use the template keep their page. They are offered the new one.
router.post(
  '/:id/publish',
  asyncHandler(async (req, res) => {
    const { id, draft, published, isPublished } = await find(req.params.id)
    if (!draft.sections.length) throw new AppError(400, 'Add at least one section first')
    // Offering it again without changes is not an update for the stores that have it.
    const updated = JSON.stringify(draft) !== JSON.stringify(published)
    if (isPublished && !updated) throw new AppError(409, 'Nothing has changed since it was published')
    const template = await prisma.template.update({
      where: { id },
      data: { isPublished: true, ...(updated ? { published: draft, publishedAt: new Date() } : {}) },
      include,
    })
    await removeUnused(imagesIn(published), imagesIn(draft))
    res.json(serialize(template))
  }),
)

router.post(
  '/:id/unpublish',
  asyncHandler(async (req, res) => {
    const { id } = await find(req.params.id)
    res.json(serialize(await prisma.template.update({ where: { id }, data: { isPublished: false }, include })))
  }),
)

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const template = await find(req.params.id)
    if (template._count.drafts) {
      throw new AppError(409, 'Stores have content in this template, so it cannot be deleted. Unpublish it instead.')
    }
    await prisma.template.delete({ where: { id: template.id } })
    await removeUnused([template.thumbnail, ...imagesIn(template.draft), ...imagesIn(template.published)])
    res.json({ ok: true })
  }),
)

export default router
