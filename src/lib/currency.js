import { prisma } from './prisma.js'
import { AppError } from './http.js'

// How a currency looks in every payload: { code, symbol, decimalPlaces, locale }.
export const currencySelect = { code: true, symbol: true, decimalPlaces: true, locale: true }

// Money is stored in units (29.5) and added up in the currency's smallest unit (2950).
export const toMinor = (amount, places) => Math.round(Number(amount) * 10 ** places)
export const fromMinor = (minor, places) => minor / 10 ** places
export const roundMoney = (amount, places) => fromMinor(toMinor(amount || 0, places), places)

export function getDefaultCurrency(client = prisma) {
  return client.currency.findFirstOrThrow({ where: { isDefault: true } })
}

// Keeps the currency from being deactivated until the transaction ends.
export async function lockActiveCurrency(tx, code) {
  const [currency] = await tx.$queryRaw`
    SELECT "id" FROM "Currency" WHERE "code" = ${code} AND "isActive" FOR SHARE`
  if (!currency) throw new AppError(400, 'Choose a currency from the list')
  return currency.id
}

// The copy an order keeps, so later changes to the store or the currency do not reach it.
export function currencySnapshot({ code, symbol, decimalPlaces, locale }) {
  return {
    currencyCode: code,
    currencySymbol: symbol,
    currencyDecimalPlaces: decimalPlaces,
    currencyLocale: locale,
  }
}

export const orderCurrencySelect = {
  currencyCode: true,
  currencySymbol: true,
  currencyDecimalPlaces: true,
  currencyLocale: true,
}

// Replaces the four snapshot columns with `currency`. purchaseId stays inside: a store must not
// learn that its shopper also bought elsewhere.
export function serializeOrder({
  currencyCode: code,
  currencySymbol: symbol,
  currencyDecimalPlaces: decimalPlaces,
  currencyLocale: locale,
  purchaseId,
  ...order
}) {
  return { ...order, currency: { code, symbol, decimalPlaces, locale } }
}
