// The sections of the themes drawn by frontend/components/site/shops. They have the same kinds of sections, with a look of their own for each.
// site-blocks.js explains the fields. What an empty one shows comes from
// frontend/lib/shop-values.js, so a store looks complete before its owner writes anything.

export const SHOP_THEMES = {
  stride: 'Stride', blocks: 'Blocks', notch: 'Notch', bloom: 'Bloom', market: 'Market', drop: 'Drop',
  shelf: 'Shelf', frame: 'Frame', story: 'Story', arena: 'Arena', orbit: 'Orbit', volt: 'Volt', diya: 'Diya', haven: 'Haven', bazaar: 'Bazaar',
}

export function shopBlocks({ heading, intro, socials, STARS }) {
  const title = { ...heading, max: 60, hint: STARS }
  const about = { ...intro, max: 200, fallback: 'Your store description' }
  const button = { kind: 'text', label: 'Button label', max: 24 }
  const image = (label, aspect, more) => ({ kind: 'image', label, aspect, ...more })
  const text = (label, max, more) => ({ kind: 'text', label, max, ...more })
  const picture = 'Without an image it shows a product.'

  const nav = (fields = {}) => ({
    label: 'Menu',
    always: true,
    hint: 'Your logo and store name come from My Store.',
    once: true,
    fields,
  })
  const hero = (example, fields, max = 60) => ({
    label: 'Hero',
    hint: 'Empty images show your products.',
    once: true,
    fields: { heading: { ...title, max, fallback: 'Your store name', ask: 'What is your store about, in a few words?', example }, ...fields },
  })
  const products = {
    label: 'Products',
    lists: true,
    hint: 'Shows the products you pick, or else those on offer and the best rated.',
    once: true,
    fields: {
      products: { kind: 'products', label: 'Products', max: 8, optional: true },
      heading: title,
    },
  }
  const categories = (fields = { heading: title }) => ({
    label: 'Categories',
    hint: 'Shows your largest categories. Their pictures come from your categories and products.',
    once: true,
    fields,
  })
  const promises = {
    label: 'Promises',
    hint: 'Up to three things shoppers can count on. Without your own words, the second and third show your delivery charge and return days.',
    once: true,
    fields: Object.assign({}, ...[
      ['Cash on delivery', 'Pay when your order arrives.', {}],
      ['Fast delivery', 'Two days inside the valley.', { fallback: 'Your delivery charge' }],
      ['Easy returns', 'Send it back if it does not fit.', { fallback: 'Your return days' }],
    ].map(([name, detail, more], index) => ({
      [`title${index + 1}`]: text(`${index + 1}. Title`, 40, { example: name, ...more }),
      [`text${index + 1}`]: text(`${index + 1}. Text`, 100, { example: detail }),
    }))),
  }
  const reviews = {
    label: 'Reviews',
    hint: 'Shows what your customers wrote. It appears with your first review.',
    once: true,
    fields: { heading: title },
  }
  const footer = {
    label: 'Newsletter and footer',
    hint: 'Sign-ups are listed on your Template page. The contact details come from My Store.',
    once: true,
    fields: { heading: { ...title, max: 40 }, text: { ...intro, max: 160 }, button, ...socials },
  }
  const feature = (fields = {}) => ({
    label: 'Featured product',
    hint: 'Without your own words it shows one of your best products.',
    fields: {
      image: image('Image', 1, { hint: picture }),
      heading: { ...title, fallback: 'The name of the product' },
      text: { ...intro, max: 200, fallback: 'The description of the product' },
      button,
      ...fields,
    },
  })
  // A picture with a few words on it: the running offer, or a category.
  const card = (number, name) => ({
    [`heading${number}`]: { ...heading, label: `${name}: heading`, max: 40, fallback: 'Your running offer or a category' },
    [`text${number}`]: { ...intro, label: `${name}: text`, max: 100 },
    [`image${number}`]: image(`${name}: image`, 16 / 9, { hint: picture }),
  })
  const cards = (label, hint, names, fields) => ({ label, hint, once: true, fields: { ...fields, ...Object.assign({}, ...names.map((name, index) => card(index + 1, name))) } })
  const deals = {
    label: 'Deals',
    lists: true,
    hint: 'Shows the products on offer and the time that is left. It is hidden while no product is on offer.',
    once: true,
    fields: { heading: title, text: { ...intro, max: 160 } },
  }
  const fresh = (fields) => ({
    label: 'New products',
    lists: true,
    hint: 'Shows your newest products. It is hidden while you have fewer than five.',
    once: true,
    fields: { heading: title, ...fields },
  })
  const story = {
    label: 'About your store',
    hint: 'Without your own words it shows your store description. Without an image it shows a product.',
    once: true,
    fields: { heading: { ...title, fallback: 'About your store' }, text: { ...intro, max: 400, fallback: 'Your store description' }, button, image: image('Image', 1, { hint: picture }) },
  }
  const banner = {
    label: 'Banner',
    hint: 'Without your own words it shows your running offer, or else your largest category.',
    once: true,
    fields: {
      heading: { ...title, fallback: 'Your running offer or a category' },
      text: { ...intro, max: 160, fallback: 'What the offer is for' },
      button,
      image: image('Image', 2, { hint: picture }),
    },
  }

  const shops = {
    stride: {
      nav: nav({ text: text('Line at the top', 80, { fallback: 'Your delivery charge', example: 'Free delivery over $35' }) }),
      hero: hero('Made to move', {
        image: image('Left image', 3 / 4),
        text: text('Beside the left image', 80, { fallback: 'The name of the product' }),
        image2: image('Middle image', 3 / 4),
        image3: image('Right image', 3 / 4),
        text2: text('Below the right image', 80, { fallback: 'The name of the product' }),
      }, 40),
      tape: {
        label: 'Moving strip',
        hint: 'Without your own words it shows your running offer and your delivery charge.',
        once: true,
        fields: Object.fromEntries([1, 2, 3, 4].map((number) => [`text${number}`, text(`Text ${number}`, 40, { example: ['Free delivery', 'New shoes are here', 'Pay on delivery', 'Open every day'][number - 1] })])),
      },
      products,
      feature: feature(),
      categories: categories(),
      promises,
      reviews,
      footer,
    },
    blocks: {
      nav: nav(),
      hero: hero('Good things for *every day*', {
        text: about,
        button,
        image: image('Tall image', 3 / 4),
        image2: image('Wide image', 2),
        note: text('Handwritten note', 30, { example: 'new color: navy' }),
      }),
      feature: feature({ image2: image('Second image', 1, { hint: picture }) }),
      products,
      categories: categories({}),
      promises,
      reviews,
      footer,
    },
    notch: {
      nav: nav(),
      hero: hero('The new *everyday* collection', {
        button,
        ...Object.assign({}, ...['Left', 'Middle', 'Right'].map((side, index) => ({
          [`image${index + 1}`]: image(`${side} image`, index === 0 ? 5 / 4 : 1),
          [`title${index + 1}`]: text(`${side} title`, 40, { fallback: 'The name of the product' }),
        }))),
      }),
      products,
      wall: {
        label: 'Picture wall',
        hint: 'Your largest categories, with your running offer between them.',
        once: true,
        fields: {
          heading: text('Large text of the dark tile', 12, { fallback: 'Your running offer', example: '-20%' }),
          text: text('Small text of the dark tile', 80, { fallback: 'What the offer is for' }),
          button,
        },
      },
      promises,
      reviews,
      footer,
    },
    bloom: {
      nav: nav(),
      hero: hero('Little things, *lovely days*', { text: about, button, image: image('Image', 2, { hint: 'The text is on its left side. Without an image it shows a product.' }) }),
      categories: categories({}),
      promo: {
        label: 'Two pictures',
        hint: 'Your running offer and your largest categories, unless you write your own.',
        fields: { ...card(1, 'First'), ...card(2, 'Second') },
      },
      products,
      promises,
      reviews,
      footer,
    },
    market: {
      nav: nav(),
      hero: hero('Everything in one shop', { text: about, button, image: image('Large image', 3 / 2, { hint: 'The text is at its top left. Without an image it shows a product.' }), ...card(1, 'Upper'), ...card(2, 'Lower') }),
      categories: categories(),
      products,
      promises,
      reviews,
      footer,
    },
    drop: {
      nav: nav(),
      hero: hero('Your new *everyday* uniform', { text: about, button, button2: { ...button, label: 'Second button label' }, image: image('Image', 2, { hint: 'A dark picture with its subject on the right looks best. Without an image it shows a product.' }) }),
      promises,
      categories: categories(),
      products,
      looks: {
        label: 'Three large pictures',
        lists: true,
        hint: 'Each picture opens a product. Without your own images it shows theirs.',
        once: true,
        fields: {
          products: { kind: 'products', label: 'Products', max: 3, optional: true },
          ...Object.fromEntries([1, 2, 3].map((number) => [`image${number}`, image(`Image ${number}`, 3 / 4)])),
        },
      },
      reviews,
      footer,
    },
    shelf: {
      nav: nav({ text: text('Line at the top', 80, { fallback: 'Your delivery charge', example: 'Free delivery over $35' }) }),
      hero: hero('Buy 2, get *3*', { note: text('Small line above', 40, { example: 'Our biggest sale' }), text: about, button, image: image('Image', 3 / 2) }),
      categories: categories(),
      deals,
      promo: cards('Two banners', 'Your running offer and your largest categories, unless you write your own.', ['First', 'Second']),
      products,
      reviews,
      promises,
      footer,
    },
    frame: {
      nav: nav(),
      hero: {
        label: 'Product wall',
        lists: true,
        hint: 'Shows the products you pick, or else those on offer and the best rated. Shoppers can switch to the newest and to those on offer.',
        once: true,
        fields: {
          heading: { ...title, fallback: 'Your store name', ask: 'What is your store about, in a few words?', example: 'Things worth keeping' },
          products: { kind: 'products', label: 'Products', max: 8, optional: true },
        },
      },
      feature: feature(),
      reviews,
      promises,
      footer,
    },
    story: {
      nav: nav(),
      hero: hero('The next *chapter* in *your* journey', { text: about, image1: image('Picture 1', 3 / 4), image2: image('Picture 2', 3 / 4), image3: image('Picture 3', 3 / 4), image4: image('Picture 4', 3 / 4) }),
      products: { ...products, fields: { ...products.fields, text: { ...intro, max: 160 } } },
      categories: categories(),
      deals,
      fresh: fresh(card(1, 'Poster')),
      reviews,
      promises,
      footer,
    },
    arena: {
      nav: nav({ text: text('Line at the top', 80, { fallback: 'Your delivery charge', example: 'Free delivery over $35' }) }),
      hero: hero('Own the *glory*', { text: about, button, image: image('Image', 16 / 9, { hint: 'It fills the whole width, with the text at the bottom. Without an image it shows a product.' }) }),
      products,
      fresh: fresh(),
      promo: cards('Large pictures', 'Your largest categories, unless you write your own.', ['First', 'Second', 'Third', 'Fourth'], { heading: title, button }),
      banner,
      reviews,
      promises,
      footer,
    },
    orbit: {
      nav: nav(),
      hero: hero('Comfort, *reimagined*', {
        text: about,
        image: image('Large image', 1),
        title1: text('First label on the image', 24, { fallback: 'A category' }),
        title2: text('Second label on the image', 24, { fallback: 'A category' }),
        image2: image('Left image', 3 / 2),
        image3: image('Small image', 1),
      }, 40),
      story,
      feature: feature({ image2: image('Second image', 1, { hint: picture }) }),
      products,
      reviews,
      promises,
      footer,
    },
    volt: {
      nav: nav(),
      hero: hero('Run *loud*', { image: image('Image', 16 / 9, { hint: 'A dark picture looks best. Without an image it shows a product.' }) }, 24),
      story,
      categories: categories(),
      banner,
      products,
      promises,
      reviews,
      footer,
    },
    diya: {
      nav: nav({ text: text('Line at the top', 80, { fallback: 'Your delivery charge', example: 'Free delivery over $35' }) }),
      hero: hero('Light up every *celebration*', { text: about, button, image: image('Image', 3 / 2) }),
      categories: categories(),
      deals,
      promo: cards('Four pictures', 'Your running offer and your largest categories, unless you write your own.', ['First', 'Second', 'Third', 'Fourth'], { heading: title }),
      banner,
      products,
      reviews,
      promises,
      footer,
    },
    haven: {
      nav: nav(),
      hero: hero('Find your *next* favorite', { text: about, button, image: image('Left image', 3 / 4), image2: image('Middle image', 3 / 4), image3: image('Right image', 3 / 4) }),
      products,
      categories: categories(),
      fresh: fresh(),
      promo: cards('Three small banners', 'Your running offer and your largest categories, unless you write your own.', ['First', 'Second', 'Third']),
      deals,
      promises,
      reviews,
      footer,
    },
    bazaar: {
      nav: nav(),
      hero: hero('What are you *looking* for?', { image: image('Image', 16 / 9, { hint: 'It lies dark behind the search. A wide picture looks best.' }) }),
      categories: categories(),
      banner,
      deals,
      products: { ...products, fields: { ...products.fields, products: { kind: 'products', label: 'Products', max: 12, optional: true } } },
      fresh: fresh(),
      promises,
      reviews,
      footer,
    },
  }
  return Object.fromEntries(Object.entries(shops).flatMap(([theme, blocks]) => Object.entries(blocks).map(([name, block]) => [`${theme}-${name}`, { ...block, theme }])))
}
