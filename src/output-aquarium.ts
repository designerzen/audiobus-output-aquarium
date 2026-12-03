/**
 * The aquarium as an audiobus output (IAudioOutput). audiobus sends it notes,
 * and createGui() hands the host an <audiobus-aquarium> element to show.
 * Notes keep arriving while the panel is closed, so reopening shows what is held.
 *
 * It does not import audiobus: the command shape and constants below match
 * audiobus's IAudioCommand and commands.ts, so the package stays independent.
 */
import { AQUARIUM_TAG, type AudioBusAquarium } from "./aquarium-element.ts"
import type { AquariumOptions } from "./aquarium-scene.ts"

const NOTE_ON = "noteOn"
const NOTE_OFF = "noteOff"
const PLAYBACK_STOP = "playbackStop"
const MIDI_STOP = "midiStop"

/** The fields of audiobus's IAudioCommand this output reads */
export interface AquariumCommand {
	type: string
	number: number
	velocity?: number
	channel?: number
}

export interface AquariumOutputOptions extends AquariumOptions {
	/** Passed in by audiobus; the aquarium makes no sound, so these are unused */
	audioContext?: AudioContext
	destination?: AudioNode
	[option: string]: unknown
}

export default class OutputAquarium extends EventTarget {
	static ID = 0

	readonly isHidden = false
	readonly requiresConnectionControl = false
	/** Changing options never changes which note a fish belongs to */
	readonly configurationAffectsNoteRouting = false
	readonly element: AudioBusAquarium

	#uuid = `Output-Aquarium-${OutputAquarium.ID++}`
	#connected = true

	constructor({ audioContext: _context, destination: _destination, ...options }: AquariumOutputOptions = {}) {
		super()
		this.element = document.createElement(AQUARIUM_TAG)
		this.element.options = options
	}

	get uuid(): string {
		return this.#uuid
	}

	get name(): string {
		return "Aquarium"
	}

	get description(): string {
		return "Notes become fish: pitch picks the species and depth, velocity the size and song"
	}

	get isConnected(): boolean {
		return this.#connected
	}

	hasMidiOutput(): boolean {
		return false
	}

	hasAudioOutput(): boolean {
		return false
	}

	getNoteKey(command: AquariumCommand): string {
		return `${command.channel ?? 1}:${command.number}`
	}

	noteOn(noteNumber: number, velocity: number): void {
		this.element.noteOn(noteNumber, velocity)
	}

	noteOff(noteNumber: number): void {
		this.element.noteOff(noteNumber)
	}

	allNotesOff(): void {
		this.element.allNotesOff()
	}

	/** audiobus calls this in place of noteOn/noteOff when present, which keeps the channel */
	sendCommand(command: AquariumCommand): void {
		if (!this.#connected) {
			return
		}
		switch (command.type) {
			case NOTE_ON:
				this.element.noteOn(command.number, command.velocity ?? 127, command.channel ?? 1)
				break
			case NOTE_OFF:
				this.element.noteOff(command.number, command.channel ?? 1)
				break
			case PLAYBACK_STOP:
			case MIDI_STOP:
				this.element.allNotesOff()
				break
		}
	}

	async createGui(): Promise<HTMLElement> {
		return this.element
	}

	async destroyGui(): Promise<void> {
		// Leaving the page unmounts the scene; held notes are kept for next time
		this.element.remove()
	}

	async disconnect(): Promise<void> {
		this.#connected = false
		this.element.remove()
		this.element.dispose()
	}
}
