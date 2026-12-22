export const liveStoreWhere = {
  status: 'approved',
  isActive: true,
}

export const productInclude = {
  store: {
    include: {
      user: {
        select: { id: true, name: true, email: true, image: true },
      },
    },
  },
  rating: {
    include: {
      user: {
        select: { id: true, name: true, email: true, image: true },
      },
    },
  },
}

export function isLiveStore(store) {
  return store?.status === 'approved' && store?.isActive
}
