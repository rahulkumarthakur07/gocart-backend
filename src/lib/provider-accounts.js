// The accounts with providers: one of the platform (PlatformIntegration), and one of each store that
// connects its own (StoreIntegration). Keys go in, are encrypted, and never come out again: a settings
// page only learns whether there is one.
import { ProviderError } from '../providers/http.js'
import { AppError } from './http.js'
import { prisma } from './prisma.js'
import { getProvider, PROVIDERS } from './providers.js'
import { decryptSecret, encryptSecret } from './secret.js'
import { bool, idList, optionalText } from './validate.js'

const ACCESS = ['NONE', 'SELECTED', 'ALL']

function secretsOf(row) {
  try {
    return row?.secretsEnc ? JSON.parse(decryptSecret(row.secretsEnc)) : {}
  } catch {
    // Encrypted with another secret of the server. Whoever owns it has to enter it again.
    return {}
  }
}

// Everything the code of a provider needs, or null while something is missing.
function configOf(provider, row) {
  const secrets = secretsOf(row)
  const config = { sandbox: Boolean(provider.sandbox && row?.settings?.sandbox) }
  for (const { key, secret } of provider.fields) {
    const value = secret ? secrets[key] : row?.settings?.[key]
    if (!value) return null
    config[key] = value
  }
  return config
}

function statusOf(provider, row) {
  if (provider.byHand) return row?.enabled ? 'CONNECTED' : 'DISABLED'
  if (!configOf(provider, row)) return row && (row.secretsEnc || Object.keys(row.settings ?? {}).some((key) => key !== 'sandbox' && key !== 'feePercent' && row.settings[key])) ? 'CONFIGURATION_REQUIRED' : 'NOT_CONNECTED'
  if (row.lastError) return 'CONNECTION_FAILED'
  return row.enabled ? 'CONNECTED' : 'DISABLED'
}

function show(provider, row) {
  const secrets = secretsOf(row)
  const { key, name, category, description, docs, onboarding, can, byHand = false, sandbox = false } = provider
  return {
    key, name, category, description, docs, onboarding, can, byHand,
    hasSandbox: sandbox,
    fields: provider.fields.map((field) => ({
      ...field, secret: Boolean(field.secret), filled: Boolean(field.secret ? secrets[field.key] : row?.settings?.[field.key]),
      ...(!field.secret && { value: row?.settings?.[field.key] ?? '' }),
    })),
    enabled: Boolean(row?.enabled),
    sandbox: Boolean(row?.settings?.sandbox),
    status: statusOf(provider, row),
    lastOkAt: row?.lastOkAt ?? null,
    lastError: row?.lastError ?? '',
    lastErrorAt: row?.lastErrorAt ?? null,
  }
}

// The new row. What is left out stays, and an empty secret keeps the one that is saved.
function parse(provider, row, body) {
  const settings = { ...row?.settings }
  const secrets = secretsOf(row)
  for (const { key, label, secret } of provider.fields) {
    if (body[key] === undefined) continue
    const value = optionalText(body[key], label, 300)
    if (secret) {
      if (value) secrets[key] = value
    } else settings[key] = value ?? ''
  }
  if (provider.sandbox && body.sandbox !== undefined) settings.sandbox = bool(body.sandbox, 'Test mode')
  const enabled = body.enabled === undefined ? Boolean(row?.enabled) : bool(body.enabled, 'Enabled')
  return { enabled, settings, secretsEnc: Object.keys(secrets).length ? encryptSecret(JSON.stringify(secrets)) : '' }
}

async function check(provider, row) {
  const config = configOf(provider, row)
  if (!config) throw new AppError(400, `Fill in every field of ${provider.name} first`)
  try {
    return { ok: true, message: await provider.test(config), data: { lastOkAt: new Date(), lastError: '', lastErrorAt: null } }
  } catch (error) {
    if (!(error instanceof ProviderError)) throw error
    return { ok: false, message: error.message, data: { lastError: error.message.slice(0, 300), lastErrorAt: new Date() } }
  }
}
// Tried whenever the details change, so the page never says "connected" about a guess.
const checkIfFull = (provider, row) => (!provider.byHand && configOf(provider, row) ? check(provider, row) : null)

// ---- The platform

const platformRow = (key, client = prisma) => client.platformIntegration.findUnique({ where: { key } })
const showPlatform = (provider, row, stores = []) => ({
  ...show(provider, row),
  vendorAccess: row?.vendorAccess ?? 'NONE',
  // The stores that may, when only some may.
  storeIds: stores.map(({ storeId }) => storeId),
  ...(provider.category === 'payments' && { feePercent: row?.settings?.feePercent ?? 0 }),
})

export async function platformAccounts() {
  const [rows, granted, connected] = await Promise.all([
    prisma.platformIntegration.findMany(),
    prisma.storeIntegration.findMany({ where: { key: { in: PROVIDERS.map(({ key }) => key) }, granted: true }, select: { key: true, storeId: true } }),
    prisma.storeIntegration.groupBy({ by: ['key'], where: { enabled: true, key: { in: PROVIDERS.map(({ key }) => key) } }, _count: true }),
  ])
  return PROVIDERS.map((provider) => ({
    ...showPlatform(provider, rows.find((row) => row.key === provider.key), granted.filter((row) => row.key === provider.key)),
    connectedStores: connected.find((row) => row.key === provider.key)?._count ?? 0,
  }))
}
const onePlatform = async (key) => (await platformAccounts()).find((row) => row.key === key)

// { enabled?, sandbox?, vendorAccess?, storeIds?, feePercent?, ...the fields of the provider }
export async function savePlatformAccount(key, body) {
  const provider = getProvider(key)
  const row = await platformRow(key)
  const data = { vendorAccess: row?.vendorAccess ?? 'NONE', ...parse(provider, row, body) }
  if (body.vendorAccess !== undefined) {
    if (!ACCESS.includes(body.vendorAccess)) throw new AppError(400, 'Choose which stores may use it')
    data.vendorAccess = body.vendorAccess
  }
  if (body.feePercent !== undefined && provider.category === 'payments') {
    const fee = Number(body.feePercent)
    if (body.feePercent === '' || !(fee >= 0 && fee <= 50)) throw new AppError(400, 'The platform fee must be between 0 and 50 percent')
    data.settings.feePercent = Math.round(fee * 100) / 100
  }
  const checked = await checkIfFull(provider, data)
  await prisma.$transaction(async (tx) => {
    await tx.platformIntegration.upsert({ where: { key }, create: { key, ...data, ...checked?.data }, update: { ...data, ...(checked?.data ?? { lastError: '', lastErrorAt: null }) } })
    if (body.storeIds === undefined) return
    const storeIds = idList(body.storeIds, 'Stores')
    if ((await tx.store.count({ where: { id: { in: storeIds } } })) !== storeIds.length) throw new AppError(400, 'Unknown store')
    await tx.storeIntegration.updateMany({ where: { key, storeId: { notIn: storeIds } }, data: { granted: false } })
    await tx.storeIntegration.createMany({ data: storeIds.map((storeId) => ({ storeId, key })), skipDuplicates: true })
    await tx.storeIntegration.updateMany({ where: { key, storeId: { in: storeIds } }, data: { granted: true } })
  })
  return onePlatform(key)
}

export async function testPlatformAccount(key) {
  const { ok, message, data } = await check(getProvider(key), await platformRow(key))
  await prisma.platformIntegration.update({ where: { key }, data })
  return { ok, message, provider: await onePlatform(key) }
}

// ---- A store. `storeId` always comes from the session, never from the request.

const storeRow = (storeId, key, client = prisma) => client.storeIntegration.findUnique({ where: { storeId_key: { storeId, key } } })
const mayConnect = (platform, row) => Boolean(platform?.enabled && (platform.vendorAccess === 'ALL' || (platform.vendorAccess === 'SELECTED' && row?.granted)))
const showStore = (provider, platform, row) => ({
  ...show(provider, row),
  mayConnect: mayConnect(platform, row),
  // The account of the platform does it for stores without one of their own.
  byPlatform: Boolean(platform?.enabled && configOf(provider, platform) && !provider.byHand),
})

export async function storeAccounts(storeId, category) {
  const [platform, rows] = await Promise.all([prisma.platformIntegration.findMany(), prisma.storeIntegration.findMany({ where: { storeId } })])
  return PROVIDERS.filter((provider) => provider.category === category)
    .map((provider) => showStore(provider, platform.find((row) => row.key === provider.key), rows.find((row) => row.key === provider.key)))
    .filter((provider) => provider.mayConnect || provider.byPlatform)
}

async function openForStore(storeId, key, category) {
  const provider = getProvider(key, category)
  const [platform, row] = await Promise.all([platformRow(key), storeRow(storeId, key)])
  if (!mayConnect(platform, row)) throw new AppError(403, `${provider.name} is not open for your store. Ask support for it.`)
  return { provider, platform, row }
}

export async function saveStoreAccount(storeId, key, category, body) {
  const { provider, platform, row } = await openForStore(storeId, key, category)
  const data = parse(provider, row, body)
  if (data.enabled && !provider.byHand && !configOf(provider, data)) throw new AppError(400, `Fill in every field to turn on ${provider.name}`)
  const checked = await checkIfFull(provider, data)
  const all = { ...data, ...(checked?.data ?? { lastError: '', lastErrorAt: null }) }
  return showStore(provider, platform, await prisma.storeIntegration.upsert({ where: { storeId_key: { storeId, key } }, create: { storeId, key, ...all }, update: all }))
}

// Forgets the account and its keys.
export async function removeStoreAccount(storeId, key, category) {
  const { provider, platform, row } = await openForStore(storeId, key, category)
  if (!row) return showStore(provider, platform, null)
  const data = { enabled: false, settings: {}, secretsEnc: '', lastOkAt: null, lastError: '', lastErrorAt: null }
  return showStore(provider, platform, await prisma.storeIntegration.update({ where: { id: row.id }, data }))
}

export async function testStoreAccount(storeId, key, category) {
  const { provider, platform, row } = await openForStore(storeId, key, category)
  const { ok, message, data } = await check(provider, row)
  return { ok, message, provider: showStore(provider, platform, await prisma.storeIntegration.update({ where: { id: row.id }, data })) }
}

// ---- For the server itself. Never send any of this to a browser.

// The account that does the work for these stores: { config, storeId, feePercent }, or null. One store
// with an account of its own uses that. Several stores in one payment need the platform's.
export async function accountFor(key, storeIds, client = prisma) {
  const provider = getProvider(key)
  const platform = await platformRow(key, client)
  if (!platform?.enabled) return null
  if (storeIds.length === 1) {
    const row = await storeRow(storeIds[0], key, client)
    const config = row?.enabled && mayConnect(platform, row) && configOf(provider, row)
    if (config) return { config, storeId: storeIds[0], feePercent: 0 }
  }
  const config = configOf(provider, platform)
  return config && { config, storeId: null, feePercent: platform.settings.feePercent ?? 0 }
}

// The account something was started with, also when it has been turned off since.
export async function sameAccount(key, storeId) {
  const row = storeId ? await storeRow(storeId, key) : await platformRow(key)
  return configOf(getProvider(key), row)
}
