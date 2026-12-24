// visitorId is a random UUID the browser made up. Null when it is anything else.
export function readVisitorId(value) {
  const id = String(value ?? '').toLowerCase()
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? id : null
}

// The owner and the staff of a store do not count as its visitors.
export const worksAt = (user, storeId) => [user?.store?.id, user?.staff?.store.id].includes(storeId)
