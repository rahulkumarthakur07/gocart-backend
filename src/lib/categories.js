import { AppError } from './http.js'
import { prisma } from './prisma.js'

// A name is in Category once, whoever uses it: products point at it. isShared says whether
// every store may pick it. A store's own list is its StoreCategory rows, plus whatever its
// products use. Two stores that make the same category share the row and do not notice.
const MAX_CATEGORIES = 100

// The database only stops exact duplicates, so "books" next to "Books" is caught here.
export async function findCategory(name, db = prisma) {
  const [found] = await db.$queryRaw`SELECT "id", "name", "sizes", "isShared" FROM "Category" WHERE lower("name") = lower(${name}) LIMIT 1`
  return found ?? null
}

// A category made by a store goes away with the last store and product that use it.
const prune = (tx, name) =>
  tx.category.deleteMany({ where: { name, isShared: false, products: { none: {} }, stores: { none: {} } } })

const uses = async (tx, storeId, name) =>
  Boolean(await tx.storeCategory.findUnique({ where: { storeId_name: { storeId, name } } })) ||
  (await tx.product.count({ where: { storeId, category: name } })) > 0

// The store's own list, and the shared ones it can also pick for a product.
export async function categoryChoices(storeId) {
  const [categories, shared] = await Promise.all([
    listStoreCategories(storeId),
    prisma.category.findMany({ where: { isShared: true }, select: { name: true, sizes: true }, orderBy: { name: 'asc' } }),
  ])
  return { categories, shared: shared.filter(({ name }) => !categories.some((category) => category.name === name)) }
}

// Every category of the store: its image, how many products it has, and the picture of its
// newest product for when it has no image.
export async function listStoreCategories(storeId) {
  const [rows, counts, pictures] = await Promise.all([
    prisma.storeCategory.findMany({ where: { storeId }, select: { name: true, image: true } }),
    prisma.product.groupBy({ by: ['category'], where: { storeId }, _count: true }),
    prisma.product.findMany({
      where: { storeId, images: { isEmpty: false } },
      distinct: ['category'],
      select: { category: true, images: true },
      orderBy: { createdAt: 'desc' },
    }),
  ])
  const names = [...new Set([...rows.map((row) => row.name), ...counts.map((row) => row.category)])]
  const known = await prisma.category.findMany({ where: { name: { in: names } }, select: { name: true, sizes: true, isShared: true } })
  return known
    .map((category) => ({
      ...category,
      image: rows.find((row) => row.name === category.name)?.image || '',
      productImage: pictures.find((row) => row.category === category.name)?.images[0] ?? null,
      products: counts.find((row) => row.category === category.name)?._count ?? 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// The next three run inside withStoreLock(). They return the name as it is stored.
export async function addStoreCategory(tx, storeId, name, image) {
  if ((await tx.storeCategory.count({ where: { storeId } })) >= MAX_CATEGORIES) {
    throw new AppError(409, `A store can have up to ${MAX_CATEGORIES} categories`)
  }
  const found = await findCategory(name, tx)
  if (found && (await uses(tx, storeId, found.name))) throw new AppError(409, 'You already have that category')
  if (!found) await tx.category.create({ data: { name, isShared: false } })
  const stored = found?.name ?? name
  await tx.storeCategory.create({ data: { storeId, name: stored, image } })
  return stored
}

// A new name moves this store's products to it. Other stores keep the old one.
export async function changeStoreCategory(tx, storeId, name, { name: wanted = name, image }) {
  const current = await tx.category.findUnique({ where: { name } })
  if (!current || !(await uses(tx, storeId, name))) throw new AppError(404, 'Category not found')
  let stored = name

  if (wanted !== name) {
    const found = await findCategory(wanted, tx)
    if (found && found.id !== current.id && (await uses(tx, storeId, found.name))) throw new AppError(409, 'You already have that category')
    const elsewhere = current.isShared ||
      (await tx.storeCategory.count({ where: { name, storeId: { not: storeId } } })) > 0 ||
      (await tx.product.count({ where: { category: name, storeId: { not: storeId } } })) > 0
    if (found?.id === current.id && elsewhere) {
      throw new AppError(409, `Other stores use ${name} too, so only its capital letters cannot change`)
    }
    if (!elsewhere && (!found || found.id === current.id)) {
      // Nobody else has it: the database passes the new name on.
      await tx.category.update({ where: { id: current.id }, data: { name: wanted } })
      stored = wanted
    } else {
      stored = found?.name ?? wanted
      if (!found) await tx.category.create({ data: { name: stored, sizes: current.sizes, isShared: false } })
      const old = await tx.storeCategory.findUnique({ where: { storeId_name: { storeId, name } } })
      await tx.storeCategory.create({ data: { storeId, name: stored, image: old?.image || '' } })
      await tx.product.updateMany({ where: { storeId, category: name }, data: { category: stored } })
      if (old) await tx.storeCategory.delete({ where: { storeId_name: { storeId, name } } })
      await prune(tx, name)
    }
  }
  if (image !== undefined) {
    await tx.storeCategory.upsert({
      where: { storeId_name: { storeId, name: stored } },
      create: { storeId, name: stored, image },
      update: { image },
    })
  }
  return stored
}

export async function removeStoreCategory(tx, storeId, name) {
  if (!(await uses(tx, storeId, name))) throw new AppError(404, 'Category not found')
  if (await tx.product.count({ where: { storeId, category: name } })) {
    throw new AppError(409, 'This category still has products. Move them to another category first.')
  }
  await tx.storeCategory.delete({ where: { storeId_name: { storeId, name } } })
  await prune(tx, name)
}
