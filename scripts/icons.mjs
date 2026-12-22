// Régénère les icônes de l'application : node scripts/icons.mjs
import { readFileSync, writeFileSync } from "node:fs"
import { chromium } from "@playwright/test"

const icons = "src-tauri/icons/"
const logo = readFileSync(`${icons}logo.svg`, "utf8")
// Sous 32 pixels, les anneaux de la fiche se confondent : un simple bloc les remplace.
const simple = readFileSync("public/favicon.svg", "utf8")

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
const page = await browser.newPage()
const draw = async (svg, size) => {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>*{margin:0}svg{display:block;width:100vw}</style>${svg}`)
  return page.screenshot({ omitBackground: true })
}

const files = { "32x32": 32, "128x128": 128, "128x128@2x": 256, icon: 512 }
for (const [name, size] of Object.entries(files))
  writeFileSync(`${icons}${name}.png`, await draw(logo, size))
writeFileSync(`${icons}title-bar.png`, await draw(simple, 32))

// Les tailles demandées par Windows, jusqu'à un affichage à 200 %.
const layers = []
for (const size of [16, 20, 24, 32, 40, 48, 64, 256])
  layers.push({ size, png: await draw(size < 32 ? simple : logo, size) })
await browser.close()

const header = Buffer.alloc(6 + 16 * layers.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(layers.length, 4)
let offset = header.length
layers.forEach(({ size, png }, index) => {
  const at = 6 + 16 * index
  header.writeUInt8(size % 256, at)
  header.writeUInt8(size % 256, at + 1)
  header.writeUInt16LE(1, at + 4)
  header.writeUInt16LE(32, at + 6)
  header.writeUInt32LE(png.length, at + 8)
  header.writeUInt32LE(offset, at + 12)
  offset += png.length
})
writeFileSync(`${icons}icon.ico`, Buffer.concat([header, ...layers.map(({ png }) => png)]))
