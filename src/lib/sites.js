// Store pages made from templates: what a store may use, its drafts and its publish log.
import { INTEGRATIONS, switchedOff } from './integrations.js'
import { AppError } from './http.js'
import { getEffectivePlan, withStoreLock } from './plans.js'
import { prisma } from './prisma.js'
import { BLOCKS, assertStrictPage, imagesIn, mergePage, parseContent, parsePage, productPicks } from './site-blocks.js'
import { removeUnused } from './images.js'
import { text } from './validate.js'

const byAge = [{ createdAt: 'asc' }, { id: 'asc' }]
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// The plans on offer, with the templates and integrations of each. alsoId: one that is listed
// even if it is hidden, for a store that is on it.
export async function listPlans(alsoId) {
  const [plans, off] = await Promise.all([prisma.plan.findMany({
    where: { OR: [{ isActive: true }, ...(alsoId ? [{ id: alsoId }] : [])] },
    orderBy: { sortOrder: 'asc' },
    include: {
      integrations: { select: { key: true } },
      templates: {
        where: { template: { isPublished: true } },
        select: { template: { select: { id: true, name: true } } },
        orderBy: { template: { createdAt: 'asc' } },
      },
    },
  }), switchedOff()])
  return plans.map(({ templates, integrations, ...plan }) => ({
    ...plan,
    templates: templates.map(({ template }) => template),
    integrations: INTEGRATIONS
      .filter(({ key, always }) => !off.has(key) && (always || integrations.some((row) => row.key === key)))
      .map(({ key, name, description }) => ({ key, name, description })),
  }))
}

async function liveVersion(storeId, client = prisma) {
  const { siteLiveNumber } = await client.store.findUniqueOrThrow({ where: { id: storeId }, select: { siteLiveNumber: true } })
  if (!siteLiveNumber) return null
  return client.storeSiteVersion.findUnique({ where: { storeId_number: { storeId, number: siteLiveNumber } } })
}

// The page shoppers see, or null for a store that has not published one. A version is a full
// copy, so it stays up when its template or the store's plan changes.
export async function publicSite(storeId) {
  const live = await liveVersion(storeId)
  return live && { page: mergePage(live.page, live.content) }
}

async function allowedIds(storeId, client = prisma) {
  const plan = await getEffectivePlan(storeId, client)
  const rows = await client.planTemplate.findMany({
    where: { planId: plan.id, template: { isPublished: true } },
    select: { templateId: true },
  })
  return { plan, ids: new Set(rows.map((row) => row.templateId)) }
}

async function assertAllowed(storeId, templateId, client) {
  const { plan, ids } = await allowedIds(storeId, client)
  if (!ids.has(templateId)) throw new AppError(403, `This template is not available on your ${plan.name} plan`)
}

async function currentDraft(storeId, client = prisma) {
  const { templateId } = await client.store.findUniqueOrThrow({ where: { id: storeId }, select: { templateId: true } })
  const draft = templateId && (await client.storeSiteDraft.findUnique({
    where: { storeId_templateId: { storeId, templateId } },
    include: { template: true },
  }))
  if (!draft) throw new AppError(409, 'Choose a template first')
  return draft
}

const isLive = (draft, live) =>
  Boolean(live) && live.templateId === draft.templateId && same(live.page, draft.page) && same(live.content, draft.content)

// Going back must work even after the plan lost the template that is live now, but it is not a
// way to get another one the plan does not have.
const canRevert = (version, live, ids) =>
  version.number !== live?.number && (ids.has(version.templateId) || version.templateId === live?.templateId)

// Everything the vendor's Template page and editor show.
export async function siteState(storeId) {
  const [{ templateId, siteTemplateName }, { plan, ids }, templates, drafts, versions, live, ask] = await Promise.all([
    prisma.store.findUniqueOrThrow({ where: { id: storeId }, select: { templateId: true, siteTemplateName: true } }),
    allowedIds(storeId),
    prisma.template.findMany({
      include: { plans: { select: { plan: { select: { id: true, name: true, sortOrder: true, isActive: true } } } } },
      orderBy: byAge,
    }),
    prisma.storeSiteDraft.findMany({ where: { storeId } }),
    prisma.storeSiteVersion.findMany({ where: { storeId }, orderBy: { number: 'desc' }, omit: { page: true, content: true } }),
    liveVersion(storeId),
    prisma.storeSitePublishAsk.findUnique({ where: { storeId } }),
  ])
  const draft = drafts.find((item) => item.templateId === templateId)
  const selected = draft && templates.find((template) => template.id === templateId)
  const started = new Set(drafts.map((item) => item.templateId))
  // A hidden plan is no way to get a template, except for the store that is on it.
  const plansOf = (template) => template.plans.map((row) => row.plan).filter((item) => item.isActive || item.id === plan.id)

  return {
    plan: { id: plan.id, name: plan.name },
    name: siteTemplateName,
    blocks: BLOCKS,
    // Those any plan includes, and those the store already worked on.
    templates: templates
      .filter((template) => started.has(template.id) || (template.isPublished && plansOf(template).length))
      .map((template) => ({
        id: template.id,
        name: template.name,
        description: template.description,
        thumbnail: template.thumbnail,
        page: template.published,
        available: template.isPublished,
        plans: plansOf(template).sort((a, b) => a.sortOrder - b.sortOrder).map(({ id, name }) => ({ id, name })),
        allowed: ids.has(template.id),
        selected: template.id === templateId,
      })),
    draft: selected
      ? {
          templateId,
          templateName: siteTemplateName,
          basedOn: selected.name,
          page: draft.page,
          content: draft.content,
          updatedAt: draft.updatedAt,
          allowed: ids.has(templateId),
          updateAvailable: selected.isPublished && selected.publishedAt.getTime() !== draft.pageFrom.getTime(),
          changed: !isLive(draft, live),
        }
      : null,
    live: live && { number: live.number, templateName: live.templateName, allowed: ids.has(live.templateId) },
    publishAsk: ask && { note: ask.note, askedBy: ask.askedBy, createdAt: ask.createdAt },
    versions: versions.map((version) => ({
      number: version.number,
      templateName: version.templateName,
      note: version.note,
      publishedBy: version.publishedBy,
      revertedFrom: version.revertedFrom,
      createdAt: version.createdAt,
      live: version.number === live?.number,
      canRevert: canRevert(version, live, ids),
    })),
  }
}

export async function renameSiteTemplate(storeId, value) {
  await prisma.store.update({ where: { id: storeId }, data: { siteTemplateName: text(value, 'Template name', 40) } })
}

// Starts with the template's own content, or with what the store left there earlier.
export function selectTemplate(storeId, templateId) {
  return withStoreLock(storeId, async (tx) => {
    await assertAllowed(storeId, templateId, tx)
    const template = await tx.template.findUniqueOrThrow({ where: { id: templateId } })
    await tx.storeSiteDraft.upsert({
      where: { storeId_templateId: { storeId, templateId } },
      create: { storeId, templateId, page: template.published, pageFrom: template.publishedAt },
      update: {},
    })
    await tx.store.update({ where: { id: storeId }, data: { templateId } })
  })
}

export async function saveDraft(storeId, templateId, value) {
  const [before, content] = await withStoreLock(storeId, async (tx) => {
    const draft = await currentDraft(storeId, tx)
    // Two tabs: the content belongs to the template it was written for.
    if (draft.templateId !== templateId) throw new AppError(409, 'You chose another template since. Reload the page.')
    const parsed = parseContent(draft.page, value, draft.content)
    await tx.storeSiteDraft.update({ where: { storeId_templateId: { storeId, templateId } }, data: { content: parsed } })
    return [draft.content, parsed]
  })
  await removeUnused(imagesIn(before), imagesIn(content))
}

// The design of this store's draft: sections and layout. The theme stays the one they chose.
// Products, offers and reviews still come from the same store data as before.
export function saveDesign(storeId, page) {
  return withStoreLock(storeId, async (tx) => {
    const draft = await currentDraft(storeId, tx)
    await assertAllowed(storeId, draft.templateId, tx)
    assertStrictPage(page)
    const parsed = parsePage(page)
    if ((parsed.theme ?? null) !== (draft.page.theme ?? null)) throw new AppError(400, 'Keep the theme of the template you chose')
    await tx.storeSiteDraft.update({
      where: { storeId_templateId: { storeId, templateId: draft.templateId } },
      data: { page: parsed },
    })
  })
}

export function saveLook(storeId, look) {
  return withStoreLock(storeId, async (tx) => {
    const draft = await currentDraft(storeId, tx)
    await assertAllowed(storeId, draft.templateId, tx)
    const parsed = parsePage({ ...draft.page, look })
    await tx.storeSiteDraft.update({
      where: { storeId_templateId: { storeId, templateId: draft.templateId } },
      data: { page: parsed },
    })
  })
}

// Change one section. Other sections stay as they are.
export function patchSection(storeId, sectionId, props) {
  return withStoreLock(storeId, async (tx) => {
    const draft = await currentDraft(storeId, tx)
    await assertAllowed(storeId, draft.templateId, tx)
    if (!draft.page.sections.some((section) => section.id === sectionId)) throw new AppError(404, 'Section not found')
    if (!props || typeof props !== 'object' || Array.isArray(props)) throw new AppError(400, 'Send the fields of that section')
    const page = {
      ...draft.page,
      sections: draft.page.sections.map((section) => section.id === sectionId ? { ...section, props: { ...section.props, ...props } } : section),
    }
    assertStrictPage(page)
    const parsed = parsePage(page)
    const content = { ...draft.content }
    if (content[sectionId]) {
      const next = { ...content[sectionId] }
      for (const key of Object.keys(props)) delete next[key]
      if (Object.keys(next).length) content[sectionId] = next
      else delete content[sectionId]
    }
    await tx.storeSiteDraft.update({
      where: { storeId_templateId: { storeId, templateId: draft.templateId } },
      data: { page: parsed, content },
    })
  })
}

// Moves the draft to the newest version of its template. The store's own text and images stay.
export function updateDraft(storeId) {
  return withStoreLock(storeId, async (tx) => {
    const { templateId, template } = await currentDraft(storeId, tx)
    await assertAllowed(storeId, templateId, tx)
    await tx.storeSiteDraft.update({
      where: { storeId_templateId: { storeId, templateId } },
      data: { page: template.published, pageFrom: template.publishedAt },
    })
  })
}

export function publishDraft(storeId, publishedBy, note) {
  return withStoreLock(storeId, async (tx) => {
    const draft = await currentDraft(storeId, tx)
    await assertAllowed(storeId, draft.templateId, tx)
    const live = await liveVersion(storeId, tx)
    if (isLive(draft, live)) throw new AppError(409, `Nothing has changed since version ${live.number}`)
    const { templateId, page, content, template } = draft
    // A store without products has nothing to pick yet.
    if (await tx.product.count({ where: { storeId, published: true } })) {
      for (const ids of productPicks(mergePage(page, content))) {
        if (!(await tx.product.count({ where: { storeId, published: true, id: { in: ids } } }))) {
          throw new AppError(400, 'Choose your favorite products before you publish')
        }
      }
    }
    const { siteTemplateName } = await tx.store.findUniqueOrThrow({ where: { id: storeId }, select: { siteTemplateName: true } })
    const number = ((await tx.storeSiteVersion.findFirst({ where: { storeId }, orderBy: { number: 'desc' } }))?.number ?? 0) + 1
    await tx.storeSiteVersion.create({
      data: { storeId, number, templateId, templateName: siteTemplateName, page, content, note, publishedBy },
    })
    await tx.store.update({ where: { id: storeId }, data: { siteLiveNumber: number } })
    await tx.storeSitePublishAsk.deleteMany({ where: { storeId } })
  })
}

export function askPublish(storeId, askedBy, note) {
  return withStoreLock(storeId, async (tx) => {
    const draft = await currentDraft(storeId, tx)
    await assertAllowed(storeId, draft.templateId, tx)
    await tx.storeSitePublishAsk.upsert({
      where: { storeId },
      create: { storeId, askedBy, note },
      update: { askedBy, note, createdAt: new Date() },
    })
  })
}

export async function answerPublish(storeId, yes, publishedBy) {
  const ask = await prisma.storeSitePublishAsk.findUnique({ where: { storeId } })
  if (!ask) throw new AppError(404, 'There is no publish request')
  if (!yes) {
    await prisma.storeSitePublishAsk.delete({ where: { storeId } })
    return
  }
  await publishDraft(storeId, publishedBy, ask.note)
}

export function unpublishSite(storeId) {
  return withStoreLock(storeId, async (tx) => {
    const live = await liveVersion(storeId, tx)
    if (!live) throw new AppError(409, 'Nothing is published')
    await tx.store.update({ where: { id: storeId }, data: { siteLiveNumber: null } })
  })
}

// One version as it looked, for a preview.
export async function versionPage(storeId, number) {
  const version = await prisma.storeSiteVersion.findUnique({ where: { storeId_number: { storeId, number } } })
  if (!version) throw new AppError(404, 'Version not found')
  return { page: mergePage(version.page, version.content) }
}

// Publishes a copy of an older version. The draft follows only if it was the same as the live
// page, so changes that are not published yet are never lost.
export function revertTo(storeId, number, publishedBy) {
  return withStoreLock(storeId, async (tx) => {
    const live = await liveVersion(storeId, tx)
    const version = await tx.storeSiteVersion.findUnique({ where: { storeId_number: { storeId, number } } })
    if (!version) throw new AppError(404, 'Version not found')
    if (live && version.number === live.number) throw new AppError(409, 'This version is live already')
    const { plan, ids } = await allowedIds(storeId, tx)
    if (!canRevert(version, live, ids)) {
      throw new AppError(403, `${version.templateName} is not available on your ${plan.name} plan`)
    }
    const { templateId, templateName, page, content } = version
    const next = ((await tx.storeSiteVersion.findFirst({ where: { storeId }, orderBy: { number: 'desc' } }))?.number ?? 0) + 1
    await tx.storeSiteVersion.create({
      data: { storeId, number: next, templateId, templateName, page, content, publishedBy, revertedFrom: number },
    })
    await tx.store.update({ where: { id: storeId }, data: { siteLiveNumber: next } })

    const { templateId: selected } = await tx.store.findUniqueOrThrow({ where: { id: storeId }, select: { templateId: true } })
    const draft = selected && (await tx.storeSiteDraft.findUnique({ where: { storeId_templateId: { storeId, templateId: selected } } }))
    if (draft && live && isLive(draft, live) && templateId === selected) {
      // An old page may be from before the newest template, so the update is offered again.
      await tx.storeSiteDraft.update({
        where: { storeId_templateId: { storeId, templateId } },
        data: { page, content, ...(same(page, draft.page) ? {} : { pageFrom: new Date(0) }) },
      })
    }
  })
}
