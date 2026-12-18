/**
 * audiobus-output-aquarium
 * Notes become swimming fish in a three.js tank, using the CC0 fish kit from Nachat's Aquarium.
 *
 * Importing this entry is side-effect free: three.js, the fish kit and the models
 * load only when an output or scene is created.
 */
import type { AquariumOutputOptions } from "./src/output-aquarium.ts"

export type { AquariumOutputOptions, AquariumCommand } from "./src/output-aquarium.ts"
export type { AquariumOptions } from "./src/aquarium-scene.ts"
export type OutputAquarium = import("./src/output-aquarium.ts").default
export type AquariumScene = import("./src/aquarium-scene.ts").AquariumScene
export type AudioBusAquarium = import("./src/aquarium-element.ts").AudioBusAquarium

export const AQUARIUM_TAG = "audiobus-aquarium"

export {
	SPECIES,
	DEFAULT_MAPPING,
	noteKey,
	noteName,
	placeNote,
	speciesForNote,
	heightForNote,
	depthForVelocity,
	type Species,
	type FishPlacement,
	type MappingOptions
} from "./src/note-mapping.ts"

export const AQUARIUM_OUTPUT_ID = "aquarium"

/** Describes the output for a host's device picker; compatible with audiobus's OutputDefinition. */
export const aquariumDefinition = {
	id: AQUARIUM_OUTPUT_ID,
	type: "visual",
	subtype: "visualiser",
	/** Continuous three.js rendering is too heavy for a graph node, so it opens in a tab. */
	defaultDisplay: "tab",
	name: "Aquarium",
	description: "Notes become fish: pitch picks the species and depth, velocity the size and song",
	icon: new URL("./assets/output-aquarium.svg", import.meta.url).href,
	category: "Visualiser",
	attribution: {
		author: "Nachat's Aquarium (fish models and motion)",
		sourceUrl: "https://cda-social.github.io/aquarium/models-gallery.html",
		license: "CC0-1.0",
		licenseUrls: ["https://creativecommons.org/publicdomain/zero/1.0/legalcode"]
	}
} as const

/** Load the output class on demand. */
export async function loadOutputAquarium() {
	return (await import("./src/output-aquarium.ts")).default
}

export async function createOutputAquarium(
	options: AquariumOutputOptions = {}
): Promise<OutputAquarium> {
	const OutputAquarium = await loadOutputAquarium()
	return new OutputAquarium(options)
}

/** Define <audiobus-aquarium> and return its class. */
export async function defineAquariumElement() {
	return (await import("./src/aquarium-element.ts")).AudioBusAquarium
}

/** Load the scene on its own, without audiobus or the element. */
export async function createAquariumScene(
	options: import("./src/aquarium-scene.ts").AquariumOptions = {}
): Promise<AquariumScene> {
	const { AquariumScene } = await import("./src/aquarium-scene.ts")
	return new AquariumScene(options)
}

const hasWebGl2 = () => {
	try {
		return !!document.createElement("canvas").getContext("webgl2")
	} catch {
		return false
	}
}

/** Pass to audiobus's registerOutput() to add the aquarium to its outputs. */
export const aquariumOutput = {
	definition: aquariumDefinition,
	requires: ["page", "webgl2"] as const,
	isAvailable: () => typeof window !== "undefined" && typeof document !== "undefined" && hasWebGl2(),
	create: createOutputAquarium
}
