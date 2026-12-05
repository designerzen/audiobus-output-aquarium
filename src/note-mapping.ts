/**
 * How a note becomes a fish. Pure functions with no three.js or DOM, so a
 * sequencer, tests or another renderer can share the same mapping.
 *
 * - Pitch class chooses the species (12 fish around a colour wheel).
 * - Pitch sets the swimming depth: low notes near the sand, high notes near the surface.
 * - Velocity sets the size, how close to the front glass it swims, how fast it darts, and how wide it sings.
 */
import speciesList from "./species.json" with { type: "json" }

export interface Species {
	/** 0 = C … 11 = B */
	pitchClass: number
	/** Fish id in fish-kit.js */
	id: string
	name: string
	/** CSS colour used for the note's accents */
	colour: string
}

export const SPECIES: readonly Species[] = speciesList

export const NOTE_NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"] as const

export interface MappingOptions {
	/** Note drawn at the bottom of the tank */
	lowestNote: number
	/** Note drawn at the top of the tank */
	highestNote: number
	/** Fish length at velocity 0, in cm */
	minLengthCm: number
	/** Fish length at velocity 127, in cm */
	maxLengthCm: number
}

export const DEFAULT_MAPPING: MappingOptions = {
	lowestNote: 36,
	highestNote: 96,
	minLengthCm: 9,
	maxLengthCm: 17
}

export interface FishPlacement {
	key: string
	note: number
	channel: number
	species: Species
	/** 0 at the bottom of the tank, 1 at the top */
	height: number
	/** 0 to 1 */
	intensity: number
	/** 0 at the back of the foreground lane, 1 closest to the viewer */
	depth: number
	lengthCm: number
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

/** Identifies a sounding note; the same pitch on two channels is two fish. */
export const noteKey = (note: number, channel = 1): string => `${channel}:${note}`

export const pitchClassOf = (note: number): number => ((Math.round(note) % 12) + 12) % 12

export const noteName = (note: number): string =>
	`${NOTE_NAMES[pitchClassOf(note)]}${Math.floor(Math.round(note) / 12) - 1}`

export function speciesForNote(note: number, species: readonly Species[] = SPECIES): Species {
	const pitchClass = pitchClassOf(note)
	return species.find((s) => s.pitchClass === pitchClass) ?? species[pitchClass % species.length]
}

export function heightForNote(note: number, options: MappingOptions = DEFAULT_MAPPING): number {
	const span = options.highestNote - options.lowestNote
	return span > 0 ? clamp01((note - options.lowestNote) / span) : 0.5
}

/** Accepts MIDI velocity (0–127). */
export function intensityForVelocity(velocity: number): number {
	return Number.isFinite(velocity) ? clamp01(velocity / 127) : 1
}

/** Louder notes swim closer to the front glass (0 = mid-foreground, 1 = front glass). */
export function depthForVelocity(velocity: number): number {
	return intensityForVelocity(velocity)
}

export function placeNote(
	note: number,
	velocity: number,
	channel = 1,
	options: MappingOptions = DEFAULT_MAPPING,
	species: readonly Species[] = SPECIES
): FishPlacement {
	const intensity = intensityForVelocity(velocity)
	return {
		key: noteKey(note, channel),
		note,
		channel,
		species: speciesForNote(note, species),
		height: heightForNote(note, options),
		intensity,
		depth: depthForVelocity(velocity),
		lengthCm: options.minLengthCm + (options.maxLengthCm - options.minLengthCm) * intensity
	}
}
