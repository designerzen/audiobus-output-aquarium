import { describe, expect, it } from "vitest"
import {
	DEFAULT_MAPPING,
	SPECIES,
	depthForVelocity,
	heightForNote,
	intensityForVelocity,
	noteKey,
	noteName,
	pitchClassOf,
	placeNote,
	speciesForNote
} from "../src/note-mapping.ts"

describe("species", () => {
	it("has one fish for every pitch class", () => {
		expect(SPECIES.map((s) => s.pitchClass).sort((a, b) => a - b)).toEqual([...Array(12).keys()])
		expect(new Set(SPECIES.map((s) => s.id)).size).toBe(12)
	})

	it("gives the same species to the same pitch class in any octave", () => {
		expect(speciesForNote(60).id).toBe(speciesForNote(72).id)
		expect(speciesForNote(61).id).not.toBe(speciesForNote(60).id)
	})
})

describe("pitch", () => {
	it("wraps negative and fractional notes into a pitch class", () => {
		expect(pitchClassOf(-1)).toBe(11)
		expect(pitchClassOf(60.4)).toBe(0)
	})

	it("names notes with middle C as C4", () => {
		expect(noteName(60)).toBe("C4")
		expect(noteName(61)).toBe("C♯4")
	})

	it("puts low notes at the bottom and high notes at the top, clamped", () => {
		expect(heightForNote(DEFAULT_MAPPING.lowestNote)).toBe(0)
		expect(heightForNote(DEFAULT_MAPPING.highestNote)).toBe(1)
		expect(heightForNote(0)).toBe(0)
		expect(heightForNote(127)).toBe(1)
		expect(heightForNote(66)).toBeCloseTo(0.5)
	})

	it("uses the middle when the range is empty", () => {
		expect(heightForNote(60, { ...DEFAULT_MAPPING, lowestNote: 60, highestNote: 60 })).toBe(0.5)
	})
})

describe("velocity", () => {
	it("scales MIDI velocity to 0–1 and treats a missing value as full", () => {
		expect(intensityForVelocity(0)).toBe(0)
		expect(intensityForVelocity(127)).toBe(1)
		expect(intensityForVelocity(200)).toBe(1)
		expect(intensityForVelocity(Number.NaN)).toBe(1)
	})

	it("grows the fish and brings it closer to the glass with velocity", () => {
		const soft = placeNote(60, 1)
		const loud = placeNote(60, 127)
		expect(loud.lengthCm).toBe(DEFAULT_MAPPING.maxLengthCm)
		expect(soft.lengthCm).toBeLessThan(loud.lengthCm)
		expect(depthForVelocity(127)).toBe(1)
		expect(depthForVelocity(0)).toBe(0)
		expect(soft.depth).toBeLessThan(loud.depth)
	})
})

describe("keys", () => {
	it("tells the same pitch on two channels apart", () => {
		expect(noteKey(60, 1)).not.toBe(noteKey(60, 2))
		expect(placeNote(60, 100, 3).key).toBe("3:60")
	})
})
