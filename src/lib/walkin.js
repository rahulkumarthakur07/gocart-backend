// Walk-in buyers from the counter have an address the store cannot write to.
export const contactEmail = (value) => (value?.endsWith('@pos.yetiwize.local') ? '' : value)
