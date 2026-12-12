/**
 * <audiobus-aquarium>: the aquarium as a web component.
 *
 *   <audiobus-aquarium lowest-note="36" highest-note="96" ambient-fish="3"></audiobus-aquarium>
 *   element.noteOn(60, 100); element.noteOff(60)
 *
 * Notes can be sent before the element is in the page; their fish appear once it is.
 * Importing this module defines the element.
 */
import { AquariumScene, EVENT_LOAD_ERROR, EVENT_READY, type AquariumOptions } from "./aquarium-scene.ts"

export const AQUARIUM_TAG = "audiobus-aquarium"
export { EVENT_READY, EVENT_LOAD_ERROR }

const STYLE = `
:host {
	display: block;
	position: relative;
	aspect-ratio: 16 / 9;
	min-height: 180px;
	overflow: hidden;
	border-radius: 8px;
	background: #0b2a40;
	contain: content;
}
:host([hidden]) { display: none; }
.tank { position: absolute; inset: 0; }
.status {
	position: absolute;
	inset: auto 0 0 0;
	margin: 0;
	padding: 8px 12px;
	font: 13px/1.4 system-ui, sans-serif;
	color: #cfe6f5;
	pointer-events: none;
}
.status:empty { display: none; }
`

/** Attributes that only take effect when the tank is built */
const BUILD_ATTRIBUTES = ["max-fish", "ambient-fish", "fish-url", "no-drag"]
/** Attributes that apply straight away */
const LIVE_ATTRIBUTES = ["lowest-note", "highest-note", "min-length", "max-length", "view-angle"]

const numberOr = (value: string | null, fallback: number | undefined) => {
	const number = value === null ? NaN : Number(value)
	return Number.isFinite(number) ? number : fallback
}

export class AudioBusAquarium extends HTMLElement {
	static observedAttributes = [...BUILD_ATTRIBUTES, ...LIVE_ATTRIBUTES]

	#root = this.attachShadow({ mode: "open" })
	#tank: HTMLDivElement
	#status: HTMLParagraphElement
	#scene: AquariumScene | null = null
	#options: AquariumOptions = {}

	constructor() {
		super()
		const style = document.createElement("style")
		style.textContent = STYLE
		this.#tank = document.createElement("div")
		this.#tank.className = "tank"
		this.#tank.part.add("tank")
		this.#status = document.createElement("p")
		this.#status.className = "status"
		this.#status.part.add("status")
		this.#status.setAttribute("role", "status")
		this.#root.append(style, this.#tank, this.#status)
	}

	/** Options that attributes cannot express, such as a fishUrl function or custom species. Set before adding to the page. */
	get options(): AquariumOptions {
		return this.#options
	}

	set options(options: AquariumOptions) {
		this.#options = options
		this.#rebuild()
	}

	/** The scene behind the element, created on first use */
	get scene(): AquariumScene {
		if (!this.#scene) {
			this.#scene = new AquariumScene(this.#resolvedOptions())
			this.#scene.addEventListener(EVENT_READY, this.#onReady)
			this.#scene.addEventListener(EVENT_LOAD_ERROR, this.#onLoadError)
		}
		return this.#scene
	}

	get ready(): boolean {
		return this.#scene?.ready ?? false
	}

	/** Camera angle in degrees: 0 through the front glass, 90 from above. Eases to the new angle. */
	get viewAngle(): number {
		return this.scene.viewAngle
	}

	set viewAngle(degrees: number) {
		this.scene.viewAngle = degrees
	}

	connectedCallback(): void {
		if (!this.hasAttribute("role")) {
			this.setAttribute("role", "img")
		}
		if (!this.hasAttribute("aria-label")) {
			this.setAttribute("aria-label", "Aquarium: each note played appears as a fish")
		}
		this.#mount()
	}

	disconnectedCallback(): void {
		this.#scene?.unmount()
	}

	attributeChangedCallback(name: string, oldValue: string | null, value: string | null): void {
		if (oldValue === value || !this.#scene) {
			return
		}
		if (BUILD_ATTRIBUTES.includes(name)) {
			this.#rebuild()
		} else if (name === "view-angle") {
			this.#scene.viewAngle = numberOr(value, this.#options.viewAngle) ?? 0
		} else {
			Object.assign(this.#scene.mapping, this.#mappingFromAttributes())
		}
	}

	/** Velocity is MIDI 0–127; channel 1–16 */
	noteOn(note: number, velocity = 100, channel = 1): void {
		this.scene.noteOn(note, velocity, channel)
	}

	noteOff(note: number, channel = 1): void {
		this.scene.noteOff(note, channel)
	}

	allNotesOff(): void {
		this.#scene?.allNotesOff()
	}

	/** Raw MIDI 1 bytes, such as a Web MIDI message's data */
	midi(bytes: ArrayLike<number>): void {
		const status = bytes[0] & 0xf0
		const channel = (bytes[0] & 0x0f) + 1
		if (status === 0x90 && bytes[2] > 0) {
			this.noteOn(bytes[1], bytes[2], channel)
		} else if (status === 0x80 || status === 0x90) {
			this.noteOff(bytes[1], channel)
		} else if (status === 0xb0 && (bytes[1] === 123 || bytes[1] === 120)) {
			this.allNotesOff()
		}
	}

	/** Free the GPU resources; the element can be used again afterwards */
	dispose(): void {
		this.#scene?.dispose()
		this.#scene = null
	}

	#mount(): void {
		const scene = this.scene
		if (scene.isMounted) {
			return
		}
		this.#status.textContent = "Loading fish…"
		scene.mount(this.#tank).catch(() => undefined)
	}

	#rebuild(): void {
		if (!this.#scene) {
			return
		}
		const held = this.#scene.heldNotes
		const viewAngle = this.#scene.viewAngle
		this.dispose()
		this.scene.setViewAngle(viewAngle, true)
		const scene = this.scene
		for (const key of held) {
			const [channel, note] = key.split(":").map(Number)
			scene.noteOn(note, 100, channel)
		}
		if (this.isConnected) {
			this.#mount()
		}
	}

	#mappingFromAttributes() {
		const mapping = this.#options.mapping ?? {}
		return {
			lowestNote: numberOr(this.getAttribute("lowest-note"), mapping.lowestNote),
			highestNote: numberOr(this.getAttribute("highest-note"), mapping.highestNote),
			minLengthCm: numberOr(this.getAttribute("min-length"), mapping.minLengthCm),
			maxLengthCm: numberOr(this.getAttribute("max-length"), mapping.maxLengthCm)
		}
	}

	#resolvedOptions(): AquariumOptions {
		const mapping = Object.fromEntries(
			Object.entries(this.#mappingFromAttributes()).filter(([, value]) => value !== undefined)
		)
		return {
			...this.#options,
			mapping,
			maxFish: numberOr(this.getAttribute("max-fish"), this.#options.maxFish),
			ambientFish: numberOr(this.getAttribute("ambient-fish"), this.#options.ambientFish),
			fishUrl: this.getAttribute("fish-url") ?? this.#options.fishUrl,
			viewAngle: numberOr(this.getAttribute("view-angle"), this.#options.viewAngle),
			dragToTilt: this.hasAttribute("no-drag") ? false : this.#options.dragToTilt
		}
	}

	#onReady = () => {
		this.#status.textContent = ""
		this.dispatchEvent(new CustomEvent(EVENT_READY, { bubbles: true, composed: true }))
	}

	#onLoadError = (event: Event) => {
		this.#status.textContent = "The fish could not be loaded."
		this.dispatchEvent(
			new CustomEvent(EVENT_LOAD_ERROR, {
				detail: (event as CustomEvent).detail,
				bubbles: true,
				composed: true
			})
		)
	}
}

export function defineAquarium(): void {
	if (!customElements.get(AQUARIUM_TAG)) {
		customElements.define(AQUARIUM_TAG, AudioBusAquarium)
	}
}
defineAquarium()

declare global {
	interface HTMLElementTagNameMap {
		"audiobus-aquarium": AudioBusAquarium
	}
}
