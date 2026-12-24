// Store pages made from templates: what a store may use, its drafts and its publish log.
import { randomUUID } from 'node:crypto'
import { INTEGRATIONS, switchedOff } from './integrations.js'
import { AppError } from './http.js'
import { getEffectivePlan, withStoreLock } from './plans.js'
import { prisma } from './prisma.js'
import { BLOCKS, assertStrictPage, imagesIn, mergePage, parseContent, parsePage, productPicks } from './site-blocks.js'
import { limitsOf, logSite, siteControl, watched } from './site-control.js'
import { compileCss } from './site-css.js'
import { DESIGN, PRESETS, SECTION_STYLE, colorsOf, contrast, contrastProblems } from './site-design.js'
import { freeProblems, showsProducts } from './site-nodes.js'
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

// A page as it is shown: `styles` is the CSS made from what the vendor wrote. It is made again
// from the source every time, so a rule that is added to site-css.js reaches pages that are
// published already. What does not pass any more is left out.
export function shownPage(page, storeId, control) {
  const { css, ...rest } = page
  const styles = css && control.customCss ? compileCss(css, storeId, control.maxCssBytes).css : ''
  const sections = page.sections.filter(({ type }) => !control.blockedSections.includes(type))
  return { ...rest, sections, ...(styles ? { styles } : {}) }
}

// The page shoppers see, or null for a store that has not published one. A version is a full
// copy, so it stays up when its template or the store's plan changes.
export async function publicSite(storeId) {
  const live = await liveVersion(storeId)
  if (!live) return null
  const control = await siteControl(storeId)
  return control.suspended ? null : { page: shownPage(mergePage(live.page, live.content), storeId, control) }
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
  const [{ templateId, siteTemplateName }, { plan, ids }, templates, drafts, versions, live, ask, control] = await Promise.all([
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
    siteControl(storeId),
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
    design: DESIGN,
    sectionStyle: SECTION_STYLE,
    presets: PRESETS,
    control,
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
          styles: shownPage(draft.page, storeId, control).styles ?? '',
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

export async function saveDraft(storeId, templateId, value, actor) {
  const [before, content] = await watched(storeId, actor, () => withStoreLock(storeId, async (tx) => {
    const draft = await currentDraft(storeId, tx)
    // Two tabs: the content belongs to the template it was written for.
    if (draft.templateId !== templateId) throw new AppError(409, 'You chose another template since. Reload the page.')
    const parsed = parseContent(draft.page, value, draft.content)
    await assertOwnImages(tx, storeId, [draft.page, draft.content, draft.template.published], parsed)
    await tx.storeSiteDraft.update({ where: { storeId_templateId: { storeId, templateId } }, data: { content: parsed } })
    return [draft.content, parsed]
  }))
  await removeUnused(imagesIn(before), imagesIn(content))
}

function assertOpen(control) {
  if (control.suspended) throw new AppError(403, 'An admin has taken this store page down. Contact support')
  if (!control.customization) throw new AppError(403, 'Changing the design is turned off at the moment. You can still change texts and images')
}

// Pictures that are new on this page have to be uploads of this store. Without this, somebody
// who knows the address of a picture could keep another store from ever deleting it.
async function assertOwnImages(tx, storeId, before, after) {
  const known = new Set(imagesIn(before))
  const added = [...new Set(imagesIn(after))].filter((url) => !known.has(url))
  if (!added.length) return
  const uploads = await tx.upload.findMany({
    where: { url: { in: added.map((url) => url.replace(/-thumb\.webp$/, '-full.webp')) } },
    select: { storeId: true, user: { select: { store: { select: { id: true } } } } },
  })
  // Uploads from before they were written down have no row. Those with one say whose they are.
  if (uploads.every((upload) => (upload.storeId ?? upload.user?.store?.id) === storeId)) return
  const error = new AppError(403, 'This picture is not one of your uploads. Upload it to your store first')
  error.violation = true
  throw error
}

// Every change of a design ends here: the editor, the API and AI apps. `change` gets the draft
// and gives back { page, content }. With `strict` a field that does not exist is refused.
async function changeDesign(storeId, actor, change, { strict = false, detail = 'Design changed' } = {}) {
  const [before, after] = await watched(storeId, actor, () => withStoreLock(storeId, async (tx) => {
    const control = await siteControl(storeId, tx)
    assertOpen(control)
    const draft = await currentDraft(storeId, tx)
    await assertAllowed(storeId, draft.templateId, tx)
    const next = await change(draft)
    if (next.page?.css && !control.customCss) throw new AppError(403, 'Custom CSS is turned off at the moment')
    const page = (strict ? assertStrictPage : parsePage)(next.page, limitsOf(control, storeId))
    if ((page.theme ?? null) !== (draft.page.theme ?? null)) throw new AppError(400, 'Keep the theme of the template you chose')
    // Content of sections that are gone goes with them.
    const content = parseContent(page, next.content ?? draft.content)
    await assertOwnImages(tx, storeId, [draft.page, draft.content, draft.template.published], [page, content])
    await tx.storeSiteDraft.update({ where: { storeId_templateId: { storeId, templateId: draft.templateId } }, data: { page, content } })
    await logSite(tx, storeId, 'changed', actor, detail)
    return [[draft.page, draft.content], [page, content]]
  }))
  await removeUnused(imagesIn(before), imagesIn(after))
}

// The whole page from the editor. `updatedAt` is the draft it was opened with: somebody else, or
// an AI app, may have changed it since.
export const saveEditor = (storeId, { templateId, page, content, updatedAt }, actor) =>
  changeDesign(storeId, actor, (draft) => {
    if (draft.templateId !== templateId) throw new AppError(409, 'You chose another template since. Reload the page.')
    if (new Date(updatedAt).getTime() !== draft.updatedAt.getTime()) throw new AppError(409, 'Your draft was changed somewhere else since you opened it. Reload the page to see it.')
    return { page, content: content ?? {} }
  })

const isFields = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

// The content of a section whose `props` were sent as one with the page. What was sent replaces
// what the store wrote over it. Products are the store's own, so they become content.
function contentWith(content, { id, type, props }) {
  const fields = Object.hasOwn(BLOCKS, String(type)) ? BLOCKS[type].fields : {}
  const given = isFields(props) ? props : {}
  const kept = Object.entries(Object.hasOwn(content, id) ? content[id] : {}).filter(([key]) => !Object.hasOwn(given, key))
  const picks = Object.entries(given).filter(([key]) => Object.hasOwn(fields, key) && fields[key].kind === 'products')
  return Object.fromEntries([...kept, ...picks])
}

// The page an AI app sends. What it leaves out of design and css stays: it may not know them.
// null takes them away.
export const saveDesign = (storeId, page, actor) =>
  changeDesign(storeId, actor, (draft) => {
    if (!isFields(page) || !Array.isArray(page.sections) || !page.sections.every(isFields)) throw new AppError(400, 'The page is invalid')
    const { design, css, tokens, components } = draft.page
    return {
      page: { ...(design ? { design } : {}), ...(css ? { css } : {}), ...(tokens ? { tokens } : {}), ...(components ? { components } : {}), ...page },
      content: Object.fromEntries(page.sections.map((section) => [String(section.id), contentWith(draft.content, section)])),
    }
  }, { strict: true })

export const saveLook = (storeId, look, actor) =>
  changeDesign(storeId, actor, (draft) => ({ page: { ...draft.page, look } }), { detail: 'Colors changed' })

// Changes the fields that are sent. null puts one back to the standard.
export const patchDesign = (storeId, { design, css, tokens, components }, actor) =>
  changeDesign(storeId, actor, (draft) => ({
    page: { ...draft.page, ...(design ? { design: { ...draft.page.design, ...design } } : {}), ...(css !== undefined ? { css } : {}), ...(tokens !== undefined ? { tokens } : {}), ...(components !== undefined ? { components } : {}) },
  }), { detail: [design && 'Design changed', tokens !== undefined && 'Colors changed', components !== undefined && 'Components changed', css !== undefined && 'CSS changed'].filter(Boolean).join(', ') })

const indexOfSection = (page, sectionId) => {
  const index = page.sections.findIndex((section) => section.id === sectionId)
  if (index < 0) throw new AppError(404, 'Section not found')
  return index
}

// Change one section. Other sections stay as they are.
export const patchSection = (storeId, sectionId, props = {}, style, actor, nodes) =>
  changeDesign(storeId, actor, (draft) => {
    const index = indexOfSection(draft.page, sectionId)
    if (!isFields(props) || (style !== undefined && !isFields(style))) throw new AppError(400, 'Send the fields of that section')
    const section = draft.page.sections[index]
    const sections = draft.page.sections.with(index, {
      ...section, props: { ...section.props, ...props }, ...(style ? { style: { ...section.style, ...style } } : {}), ...(nodes ? { nodes } : {}),
    })
    return { page: { ...draft.page, sections }, content: { ...draft.content, [sectionId]: contentWith(draft.content, { ...section, props }) } }
  }, { strict: true, detail: `Section ${sectionId.slice(0, 40)} changed` })

// A new section at `position`, or before the footer. Answers with its id.
export async function addSection(storeId, { type, props = {}, style, position, nodes }, actor) {
  const id = `${String(type).replace(/[^a-z0-9-]/g, '').slice(0, 24)}-${randomUUID().slice(0, 8)}`
  await changeDesign(storeId, actor, (draft) => {
    const { sections } = draft.page
    const last = sections.at(-1)?.type
    const at = position ?? (/footer$/.test(last ?? '') ? sections.length - 1 : sections.length)
    const section = { id, type, props, ...(style ? { style } : {}), ...(nodes ? { nodes } : {}) }
    return { page: { ...draft.page, sections: sections.toSpliced(at, 0, section) }, content: { ...draft.content, [id]: contentWith({}, section) } }
  }, { strict: true, detail: `Section ${String(type).slice(0, 40)} added` })
  return id
}

// The sections in this order. Those that are not named are left out of the draft.
export const arrangeSections = (storeId, order, actor) =>
  changeDesign(storeId, actor, (draft) => {
    if (new Set(order).size !== order.length) throw new AppError(400, 'Name each section once')
    return { page: { ...draft.page, sections: order.map((id) => draft.page.sections[indexOfSection(draft.page, id)]) } }
  }, { detail: 'Sections arranged' })

// What the CSS becomes, for the preview in the editor, and what is wrong with it. Saves nothing.
export async function checkCss(storeId, css) {
  const control = await siteControl(storeId)
  if (!control.customCss) throw new AppError(403, 'Custom CSS is turned off at the moment')
  const { css: styles, issues } = compileCss(css, storeId, control.maxCssBytes)
  return { styles, issues: issues.map(({ line, message }) => ({ line, message })) }
}

const seen = (section, screen) => section.style?.hide !== screen
const listsProducts = (page, screen) => page.sections.some((section) => (BLOCKS[section.type]?.lists || (section.type === 'free' && showsProducts(page, section, screen))) && seen(section, screen))

// Whether a draft may go live. [{ level: 'error' | 'warning', message }]. Everything is checked
// again here: the rules may be newer than the draft.
async function problemsOf(storeId, draft, control, client) {
  const problems = []
  const error = (message) => problems.push({ level: 'error', message })
  if (control.suspended) error('An admin has taken this store page down. Contact support')
  try {
    parsePage(draft.page, limitsOf(control, storeId))
  } catch (failed) {
    if (!(failed instanceof AppError)) throw failed
    error(failed.message)
  }
  if (draft.page.css && !control.customCss) problems.push({ level: 'warning', message: 'Custom CSS is turned off at the moment, so shoppers see the page without it' })
  for (const [screen, name] of [['desktop', 'computers'], ['mobile', 'phones']]) {
    if (!draft.page.sections.some((section) => seen(section, screen))) error(`Nothing is left to see on ${name}`)
    // Only if the template had one: some templates are a page without products.
    else if (listsProducts(draft.template.published, screen) && !listsProducts(draft.page, screen)) error(`Keep a section with your products on ${name}`)
  }
  problems.push(...contrastProblems(draft.page))
  if (draft.page.sections.some(({ type }) => type === 'free')) problems.push(...freeProblems(draft.page, colorsOf(draft.page), contrast))
  // A store without products has nothing to pick yet.
  if (await client.product.count({ where: { storeId, published: true } })) {
    for (const ids of productPicks(mergePage(draft.page, draft.content))) {
      if (!(await client.product.count({ where: { storeId, published: true, id: { in: ids } } }))) error('Choose your favorite products before you publish')
    }
  }
  return problems
}

export async function checkDraft(storeId) {
  return problemsOf(storeId, await currentDraft(storeId), await siteControl(storeId), prisma)
}

// Moves the draft to the newest version of its template. The store's own text, images, design and
// CSS stay. Its sections are those of the template.
export function updateDraft(storeId) {
  return withStoreLock(storeId, async (tx) => {
    const { templateId, template, page: { look, design, css } } = await currentDraft(storeId, tx)
    await assertAllowed(storeId, templateId, tx)
    await tx.storeSiteDraft.update({
      where: { storeId_templateId: { storeId, templateId } },
      data: { page: { ...template.published, ...(look ? { look } : {}), ...(design ? { design } : {}), ...(css ? { css } : {}) }, pageFrom: template.publishedAt },
    })
  })
}

export function publishDraft(storeId, publishedBy, note) {
  return withStoreLock(storeId, async (tx) => {
    const draft = await currentDraft(storeId, tx)
    await assertAllowed(storeId, draft.templateId, tx)
    const live = await liveVersion(storeId, tx)
    if (isLive(draft, live)) throw new AppError(409, `Nothing has changed since version ${live.number}`)
    const { templateId, page, content } = draft
    const [problem] = (await problemsOf(storeId, draft, await siteControl(storeId, tx), tx)).filter(({ level }) => level === 'error')
    if (problem) throw new AppError(400, problem.message)
    const { siteTemplateName } = await tx.store.findUniqueOrThrow({ where: { id: storeId }, select: { siteTemplateName: true } })
    const number = ((await tx.storeSiteVersion.findFirst({ where: { storeId }, orderBy: { number: 'desc' } }))?.number ?? 0) + 1
    await tx.storeSiteVersion.create({
      data: { storeId, number, templateId, templateName: siteTemplateName, page, content, note, publishedBy },
    })
    await tx.store.update({ where: { id: storeId }, data: { siteLiveNumber: number } })
    await tx.storeSitePublishAsk.deleteMany({ where: { storeId } })
    await logSite(tx, storeId, 'published', publishedBy, [`Version ${number}`, note].filter(Boolean).join(': '))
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

export function unpublishSite(storeId, actor) {
  return withStoreLock(storeId, async (tx) => {
    const live = await liveVersion(storeId, tx)
    if (!live) throw new AppError(409, 'Nothing is published')
    await tx.store.update({ where: { id: storeId }, data: { siteLiveNumber: null } })
    await logSite(tx, storeId, 'unpublished', actor, `Version ${live.number}`)
  })
}

// One version as it looked, for a preview.
export async function versionPage(storeId, number) {
  const version = await prisma.storeSiteVersion.findUnique({ where: { storeId_number: { storeId, number } } })
  if (!version) throw new AppError(404, 'Version not found')
  return { page: shownPage(mergePage(version.page, version.content), storeId, await siteControl(storeId)) }
}

// Publishes a copy of an older version. The draft follows only if it was the same as the live
// page, so changes that are not published yet are never lost.
export function revertTo(storeId, number, publishedBy, { byAdmin = false } = {}) {
  return withStoreLock(storeId, async (tx) => {
    // Or a page an admin took back would return.
    if (!byAdmin) assertOpen(await siteControl(storeId, tx))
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
    await logSite(tx, storeId, 'reverted', publishedBy, `Version ${next}, a copy of version ${number}`)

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
