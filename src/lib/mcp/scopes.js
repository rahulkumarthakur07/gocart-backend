// What an owner can allow an AI app to do in their store. The dashboard's functions check these
// names too, so an app gets the same limits as a staff member with the same permissions.
// The ones that staff do not have (offers, reports) must stay out of PERMISSIONS in staff.js:
// the Manager role starts with that whole list.
import { AppError } from '../http.js'

export const MCP_SCOPES = [
  'products.read',
  'products.write',
  'inventory.read',
  'inventory.write',
  'orders.read',
  'orders.write',
  'reviews.read',
  'reviews.reply',
  'offers.read',
  'offers.write',
  'reports.read',
  'customers.read',
  'template.read',
  'template.write',
]

// Changing something is no use without seeing it. Customer details are part of an order.
const REQUIRES = {
  'products.write': 'products.read',
  'inventory.write': 'inventory.read',
  'orders.write': 'orders.read',
  'reviews.reply': 'reviews.read',
  'offers.write': 'offers.read',
  'customers.read': 'orders.read',
  'template.write': 'template.read',
}

export function parseScopes(value) {
  if (!Array.isArray(value) || !value.length || value.some((name) => !MCP_SCOPES.includes(name))) {
    throw new AppError(400, 'Choose at least one thing the AI may do')
  }
  const all = new Set([...value, ...value.map((name) => REQUIRES[name])])
  return MCP_SCOPES.filter((name) => all.has(name))
}
