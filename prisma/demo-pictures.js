// Simple drawings for the products of the demo stores, so that no photo of a real brand is used.
import sharp from 'sharp'

const line = 'fill="none" stroke="#0f172a" stroke-opacity=".28" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"'
// Drawn in a square of 800. c is the color of the product.
const shapes = {
  sneaker: (c) => `<path d="M150 330q60 40 130 10l40-30 190 130 110 30q50 15 50 70v30H140q-20-120 10-240z" fill="${c}"/><path d="M130 560h545q10 55-45 55H180q-50 0-50-55z" fill="#fff"/><path d="M340 340l-40 45M385 370l-40 45M430 402l-40 45" ${line}/>`,
  hightop: (c) => `<path d="M190 190h190l20 170 130 85 85 25q50 15 50 65v30H165q-15-200 25-375z" fill="${c}"/><path d="M155 560h520q10 55-45 55H205q-50 0-50-55z" fill="#fff"/><path d="M330 260h60M335 310h60M345 360h62M385 402l45-25" ${line}/><circle cx="265" cy="290" r="34" fill="#fff" fill-opacity=".8"/>`,
  formal: (c) => `<path d="M150 340q70 30 150-5l170 95q60 25 130 35 70 12 75 65v25H150q-20-110 0-215z" fill="${c}"/><path d="M145 555h530v26H360l-10-6-20 6v28H145z" fill="#1f2937"/><path d="M300 380q60 10 90 55M480 440q-25 45-10 110" ${line}/>`,
  loafer: (c) => `<path d="M150 380q120 60 240 10 60 45 150 60 125 15 135 105H150q-15-95 0-175z" fill="${c}"/><path d="M145 555h530v26H145z" fill="#1f2937"/><path d="M365 405q10 60 90 80l55-40" ${line}/>`,
  sandal: (c) => `<path d="M130 545q130-20 250-15t290 0q15 50-45 55H180q-50 0-50-40z" fill="#a16207"/><path d="M205 540q0-170 110-190l45 20q-85 60-75 170zM430 535q-10-90 75-125l55 25q50 40 55 100z" fill="${c}"/><path d="M345 365l165 60" stroke="${c}" stroke-width="34" stroke-linecap="round"/>`,
  slipper: (c) => `<path d="M130 520q130 10 270 0t270 5q15 65-45 70H180q-50-5-50-75z" fill="${c}" /><path d="M370 520q30-130 140-120 100 10 130 125-60-10-130-10t-140 5z" fill="${c}"/><path d="M400 505q35-85 115-80 80 5 95 80" ${line}/>`,
  flat: (c) => `<path d="M140 440q90 10 150 50 110 55 220-10 150 0 165 75H150q-20-60-10-115z" fill="${c}"/><path d="M145 555h530v20H145z" fill="#1f2937"/><path d="M520 478l40-22 8 40zM520 478l-34-28-4 40z" fill="#fff" fill-opacity=".7"/>`,
  tshirt: (c) => `<path d="M300 180q100 70 200 0l150 85-60 130-70-30v275H280V365l-70 30-60-130z" fill="${c}"/><path d="M300 180q100 95 200 0" ${line}/>`,
  shirt: (c) => `<path d="M310 170h180l130 70 50 330-85 15-35-190v245H250V395l-35 190-85-15 50-330z" fill="${c}"/><path d="M310 170l90 80 90-80M400 250v385" ${line}/><g fill="#fff"><circle cx="418" cy="320" r="7"/><circle cx="418" cy="400" r="7"/><circle cx="418" cy="480" r="7"/><circle cx="418" cy="560" r="7"/></g>`,
  hoodie: (c) => `<path d="M290 200q110-90 220 0l125 60 45 320-85 15-35-180v215H240V415l-35 180-85-15 45-320z" fill="${c}"/><path d="M290 200q20 110 110 120 90-10 110-120M370 318v75M430 318v75M310 480h180l30 90H280z" ${line}/>`,
  jacket: (c) => `<path d="M300 170h200l130 75 50 340-90 15-35-190v235H245V410l-35 190-90-15 50-340z" fill="${c}"/><path d="M400 170v475M300 170l60 90 40-90 40 90 60-90M285 500h75M440 500h75" ${line}/>`,
  pants: (c) => `<path d="M270 150h260l45 510H440l-40-330-40 330H225z" fill="${c}"/><path d="M265 200h270M400 200v110M300 205q-5 50-45 55M500 205q5 50 45 55" ${line}/>`,
  wide: (c) => `<path d="M290 150h220l105 510H430l-30-300-30 300H185z" fill="${c}"/><path d="M283 195h234M400 195v110" ${line}/>`,
  cargo: (c) => `<path d="M270 150h260l45 510H440l-40-330-40 330H225z" fill="${c}"/><path d="M265 200h270M400 200v110M250 400h85v95h-92zM550 400h-85v95h92z" ${line}/>`,
  dress: (c) => `<path d="M310 150l30 60q60 40 120 0l30-60 40 25-25 175 125 310H170l125-310-25-175z" fill="${c}"/><path d="M295 350q105 45 210 0M330 400l-55 255M400 410v245M470 400l55 255" ${line}/>`,
  kurta: (c) => `<path d="M305 150h190l120 60 45 270-80 15-40-150 25 325H235l25-325-40 150-80-15 45-270z" fill="${c}"/><path d="M350 150q50 50 100 0M400 190v170M255 560v100M545 560v100" ${line}/><g fill="#fde68a"><circle cx="400" cy="230" r="8"/><circle cx="400" cy="275" r="8"/><circle cx="400" cy="320" r="8"/></g>`,
  top: (c) => `<path d="M285 200l40-35q75 60 150 0l40 35 95 130-75 55-35-40 25 260H275l25-260-35 40-75-55z" fill="${c}"/><path d="M325 165q75 85 150 0M280 560q120 35 240 0" ${line}/>`,
}
const picture = (body, background) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800"><rect width="800" height="800" fill="${background}"/>${body}</svg>`)).resize(800, 800).webp({ quality: 82 })

export const drawProduct = (shape, color, background, file) => picture(`<ellipse cx="400" cy="655" rx="270" ry="22" fill="#0f172a" fill-opacity=".08"/>${shapes[shape](color)}`, background).toFile(file)
export const drawLogo = (letters, color, file) => picture(`<text x="400" y="500" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="300" fill="#fff">${letters}</text>`, color).toFile(file)
