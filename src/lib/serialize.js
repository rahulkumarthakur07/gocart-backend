export const publicUserSelect = {
  id: true,
  name: true,
  email: true,
  image: true,
  role: true,
  isPlus: true,
  emailVerified: true,
  cart: true,
}

export function serializeUser(user) {
  if (!user) return null
  const { password, ...safe } = user
  return safe
}

export function omitPassword(user) {
  if (!user) return user
  const { password, ...safe } = user
  return safe
}
