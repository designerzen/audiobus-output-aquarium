import "../src/aquarium-element.ts"
import { NOTE_NAMES, SPECIES, speciesForNote } from "../src/note-mapping.ts"

const aquarium = document.querySelector("audiobus-aquarium")!
const keys = document.querySelector<HTMLDivElement>("#keys")!
const octaveOutput = document.querySelector<HTMLOutputElement>("#octave")!
const playButton = document.querySelector<HTMLButtonElement>("#play")!
const playFastButton = document.querySelector<HTMLButtonElement>("#play-fast")!

const KEYBOARD = ["a", "w", "s", "e", "d", "f", "t", "g", "y", "h", "u", "j", "k", "o", "l"]
const BLACK = new Set([1, 3, 6, 8, 10])
const KEY_COUNT = 25
let octave = 4

const baseNote = () => (octave + 1) * 12
const keyButtons: HTMLButtonElement[] = []

function press(note: number, velocity = 100) {
	aquarium.noteOn(note, velocity)
	keyButtons[note - baseNote()]?.setAttribute("aria-pressed", "true")
}

function release(note: number) {
	aquarium.noteOff(note)
	keyButtons[note - baseNote()]?.setAttribute("aria-pressed", "false")
}

function buildKeys() {
	keys.replaceChildren()
	keyButtons.length = 0
	const whiteCount = [...Array(KEY_COUNT).keys()].filter((i) => !BLACK.has(i % 12)).length
	let white = 0
	for (let i = 0; i < KEY_COUNT; i++) {
		const note = baseNote() + i
		const black = BLACK.has(i % 12)
		const button = document.createElement("button")
		button.type = "button"
		button.setAttribute("aria-pressed", "false")
		button.setAttribute("aria-label", `${NOTE_NAMES[i % 12]}${octave + Math.floor(i / 12)}, ${speciesForNote(note).name}`)
		const swatch = document.createElement("span")
		swatch.className = "swatch"
		swatch.style.background = speciesForNote(note).colour
		button.append(swatch)
		if (black) {
			button.className = "black"
			const width = 100 / whiteCount
			button.style.left = `${(white - 0.32) * width}%`
			button.style.width = `${width * 0.64}%`
		} else {
			button.append(`${NOTE_NAMES[i % 12]}${octave + Math.floor(i / 12)}`)
			white++
		}
		// Velocity from how far down the key is pressed
		button.addEventListener("pointerdown", (event) => {
			button.setPointerCapture(event.pointerId)
			const rect = button.getBoundingClientRect()
			const depth = (event.clientY - rect.top) / rect.height
			press(note, Math.round(40 + 87 * Math.min(1, Math.max(0, depth))))
		})
		const up = () => button.getAttribute("aria-pressed") === "true" && release(note)
		button.addEventListener("pointerup", up)
		button.addEventListener("pointercancel", up)
		button.addEventListener("keydown", (event) => {
			if ((event.key === " " || event.key === "Enter") && !event.repeat) {
				event.preventDefault()
				press(note)
			}
		})
		button.addEventListener("keyup", (event) => {
			if (event.key === " " || event.key === "Enter") {
				release(note)
			}
		})
		keys.append(button)
		keyButtons.push(button)
	}
}

function setOctave(next: number) {
	aquarium.allNotesOff()
	octave = Math.min(7, Math.max(1, next))
	octaveOutput.value = String(octave)
	buildKeys()
}

document.querySelector("#octave-down")!.addEventListener("click", () => setOctave(octave - 1))
document.querySelector("#octave-up")!.addEventListener("click", () => setOctave(octave + 1))

const typing = (event: KeyboardEvent) =>
	event.target instanceof HTMLElement && event.target.closest("input, select, textarea, button")
document.addEventListener("keydown", (event) => {
	const index = KEYBOARD.indexOf(event.key.toLowerCase())
	if (index < 0 || event.repeat || event.metaKey || event.ctrlKey || typing(event)) {
		return
	}
	press(baseNote() + index)
})
document.addEventListener("keyup", (event) => {
	const index = KEYBOARD.indexOf(event.key.toLowerCase())
	if (index >= 0) {
		release(baseNote() + index)
	}
})

const viewSlider = document.querySelector<HTMLInputElement>("#view-angle")!
const viewOutput = document.querySelector<HTMLOutputElement>("#view-angle-value")!
const showViewAngle = () => {
	const degrees = Math.round(aquarium.viewAngle)
	viewSlider.value = String(degrees)
	viewOutput.value = `${degrees}°`
}
const setViewAngle = (degrees: number) => {
	aquarium.viewAngle = degrees
	showViewAngle()
}
viewSlider.addEventListener("input", () => setViewAngle(Number(viewSlider.value)))
document.querySelector("#view-front")!.addEventListener("click", () => setViewAngle(0))
document.querySelector("#view-top")!.addEventListener("click", () => setViewAngle(90))
// Dragging on the tank tilts it too; keep the slider in step
aquarium.addEventListener("pointermove", showViewAngle)

document.querySelector("#stop")!.addEventListener("click", () => {
	stopTune()
	aquarium.allNotesOff()
	keyButtons.forEach((button) => button.setAttribute("aria-pressed", "false"))
})

// A short progression: a bass note, a held chord and a melody over it
const TUNE: Array<[beat: number, note: number, beats: number, velocity: number]> = []
const CHORDS = [
	[45, 57, 60, 64],
	[41, 57, 60, 65],
	[36, 55, 60, 64],
	[43, 55, 59, 62]
]
const MELODY = [76, 74, 72, 74, 76, 79, 77, 76, 72, 74, 76, 72, 74, 71, 67, 74]
CHORDS.forEach((chord, bar) => {
	chord.forEach((note, i) => TUNE.push([bar * 4, note, 3.8, i === 0 ? 110 : 70]))
	for (let step = 0; step < 4; step++) {
		TUNE.push([bar * 4 + step, MELODY[bar * 4 + step], 0.9, 80 + ((step * 13) % 40)])
	}
})
// A fast 16th-note arpeggio to test staccato / rapid note reactivity
const FAST_TUNE: Array<[step: number, note: number, steps: number, velocity: number]> = []
const FAST_CHORDS = [
	[48, 55, 60, 64, 67, 72, 76, 72],
	[45, 52, 57, 60, 64, 69, 72, 69],
	[41, 48, 53, 57, 60, 65, 69, 65],
	[43, 50, 55, 59, 62, 67, 71, 67]
]
FAST_CHORDS.forEach((arp, bar) => {
	arp.forEach((note, i) => {
		const vel = i === 0 ? 118 : 72 + ((i * 19) % 48)
		FAST_TUNE.push([bar * 8 + i, note, 0.55, vel])
	})
})

const timers: number[] = []
let activeMode: "tune" | "fast" | null = null
function stopTune() {
	timers.splice(0).forEach(clearTimeout)
	activeMode = null
	playButton.setAttribute("aria-pressed", "false")
	playButton.textContent = "Play a tune"
	playFastButton.setAttribute("aria-pressed", "false")
	playFastButton.textContent = "Play fast"
}
function playTune() {
	const beat = 60000 / 84
	for (const [at, note, length, velocity] of TUNE) {
		timers.push(window.setTimeout(() => aquarium.noteOn(note, velocity), at * beat))
		timers.push(window.setTimeout(() => aquarium.noteOff(note), (at + length) * beat))
	}
	timers.push(window.setTimeout(playTune, 16 * beat))
}
function playFastTune() {
	const step = 60000 / 150 / 2 // 150 BPM eighth/sixteenth feel (~200ms per note, ~110ms gate)
	for (const [at, note, length, velocity] of FAST_TUNE) {
		timers.push(window.setTimeout(() => aquarium.noteOn(note, velocity), at * step))
		timers.push(window.setTimeout(() => aquarium.noteOff(note), (at + length) * step))
	}
	timers.push(window.setTimeout(playFastTune, 32 * step))
}
playButton.addEventListener("click", () => {
	if (activeMode === "tune") {
		stopTune()
		aquarium.allNotesOff()
		return
	}
	stopTune()
	activeMode = "tune"
	playButton.setAttribute("aria-pressed", "true")
	playButton.textContent = "Stop the tune"
	playTune()
})
playFastButton.addEventListener("click", () => {
	if (activeMode === "fast") {
		stopTune()
		aquarium.allNotesOff()
		return
	}
	stopTune()
	activeMode = "fast"
	playFastButton.setAttribute("aria-pressed", "true")
	playFastButton.textContent = "Stop fast"
	playFastTune()
})

// Web MIDI input
const midiSelect = document.querySelector<HTMLSelectElement>("#midi")!
let midiInput: MIDIInput | null = null
const onMidi = (event: MIDIMessageEvent) => event.data && aquarium.midi(event.data)
if (navigator.requestMIDIAccess) {
	navigator
		.requestMIDIAccess()
		.then((access) => {
			const list = () => {
				const chosen = midiSelect.value
				midiSelect.replaceChildren(new Option("None", ""))
				access.inputs.forEach((input) => midiSelect.append(new Option(input.name ?? input.id, input.id)))
				midiSelect.value = [...access.inputs.keys()].includes(chosen) ? chosen : ""
			}
			list()
			access.addEventListener("statechange", list)
			midiSelect.addEventListener("change", () => {
				midiInput?.removeEventListener("midimessage", onMidi)
				midiInput = access.inputs.get(midiSelect.value) ?? null
				midiInput?.addEventListener("midimessage", onMidi)
			})
		})
		.catch(() => (midiSelect.disabled = true))
} else {
	midiSelect.disabled = true
}

// Legend
const legend = document.querySelector("#legend")!
for (const species of SPECIES) {
	const item = document.createElement("li")
	const swatch = document.createElement("span")
	swatch.className = "swatch"
	swatch.style.background = species.colour
	const name = document.createElement("b")
	name.textContent = NOTE_NAMES[species.pitchClass]
	item.append(swatch, name, species.name)
	legend.append(item)
}

buildKeys()
