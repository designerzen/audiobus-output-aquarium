// Downloads the CC0 fish kit and the species listed in src/species.json from Nachat's Aquarium.
// Usage: node scripts/fetch-fish.mjs [extra-id ...]
// Kit files go to vendor/fish-kit/, models and head images to assets/fish/ (flat, as the kit expects).
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const SOURCE = "https://cda-social.github.io/aquarium/"
const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const species = JSON.parse(await readFile(join(root, "src/species.json"), "utf8"))
const ids = [...new Set([...species.map((s) => s.id), ...process.argv.slice(2)])]

async function download(url, to) {
	const response = await fetch(url)
	if (!response.ok) throw new Error(`${response.status} ${url}`)
	const bytes = Buffer.from(await response.arrayBuffer())
	await mkdir(dirname(to), { recursive: true })
	await writeFile(to, bytes)
	console.log(`${(bytes.length / 1024).toFixed(0).padStart(5)} KB  ${to.slice(root.length + 1)}`)
}

const manifest = await (await fetch(new URL("kit/manifest.json", SOURCE))).json()
const kit = manifest.kits.fish
for (const file of kit.common) {
	if (file.path === "fish-kit.js" || file.path === "LICENSE.txt") {
		await download(new URL(`kit/fish/${file.path}`, SOURCE), join(root, "vendor/fish-kit", file.path))
	}
}
for (const id of ids) {
	const item = manifest.items[id]
	if (!item || item.kit !== "fish") throw new Error(`Not a fish in the kit: ${id}`)
	for (const file of item.files) {
		await download(new URL(file.url, SOURCE), join(root, "assets/fish", basename(file.path)))
	}
}
