// Type declarations for the parts of fish-kit.js (CC0, Nachat's Aquarium) this package uses.
import type { Group, Vector3 } from "three"

/** File name in fish/ to URL. A string base is prefixed to the name. */
export type FishUrl = string | ((fileName: string) => string)

export type FishMotion =
	| "swim"
	| "power"
	| "turn"
	| "hover"
	| "range"
	| "bite"
	| "hooked"
	| "tired"
	| "air"
	| "landed"

export interface FishInfo {
	id: string
	file: string
	ja: string
	en: string
	lengthCm: [number, number]
	typicalCm: number
}

export interface FishMesh {
	/** Largest jaw opening for this species; 0 when the model has no jaw. */
	mouthMax: number
	mouth(open: number): void
	gill(open: number): void
}

export class FishActor {
	static softFins: boolean
	readonly object: Group
	readonly info: FishInfo
	readonly length: number
	readonly mesh: FishMesh
	motion: FishMotion
	drive: { speed: number; turnRate: number } | null
	pectAuto: boolean
	readonly currentSpeed: number
	constructor(id: string, lengthCm?: number)
	setMotion(motion: FishMotion): void
	setDetail(detail: "auto" | "high" | "low"): void
	getMouth(out?: Vector3): Vector3
	update(dt: number): void
	dispose(): void
}

export const FISH: FishInfo[]
export const MOTIONS: ReadonlyArray<{ id: FishMotion; en: string; noteEn: string }>
export const SOFT_FINS: { k: { value: number }; root: { value: number }; cut: { value: number } }
export function loadFish(base: FishUrl, ids: string[]): Promise<void>
export function createFish(id: string, lengthCm?: number): FishActor
export function fishStats(id: string): { hiTris: number; loTris: number; texture: unknown } | null
export function refreshFish(): void
