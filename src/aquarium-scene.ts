/**
 * The aquarium itself: a three.js tank where each sounding note is a fish.
 *
 * Foreground fish swim left to right in clear water; once they pass the right edge they
 * curve into the fogged background and glide right to left back to the start, forming a
 * continuous visual loop. Pitch sets height (with nose pitch tilting up/down), velocity
 * drives size, front-to-back proximity, forward surge, mouth opening, and bubble bursts.
 *
 * Independent of audiobus: call noteOn / noteOff from anything (MIDI, a sequencer, tests).
 */
import * as THREE from "three"
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js"
import { FishActor, createFish, loadFish, type FishUrl } from "../vendor/fish-kit/fish-kit.js"
import {
	DEFAULT_MAPPING,
	SPECIES,
	noteKey,
	placeNote,
	type FishPlacement,
	type MappingOptions,
	type Species
} from "./note-mapping.ts"

export const EVENT_READY = "ready"
export const EVENT_LOAD_ERROR = "loaderror"

export interface AquariumOptions {
	/** Where the fish files are: a folder URL ending in "/", or a function from file name to URL */
	fishUrl?: FishUrl
	mapping?: Partial<MappingOptions>
	/** One species per pitch class; defaults to SPECIES */
	species?: readonly Species[]
	/** Most fish in the tank at once; deep background fish are recycled first */
	maxFish?: number
	/** Fish that loop gently when nothing is playing */
	ambientFish?: number
	/** Upper limit for the device pixel ratio */
	maxPixelRatio?: number
	/** Camera angle in degrees: 0 looks through the front glass, 90 looks down from above */
	viewAngle?: number
	/** Let a vertical drag on the tank change the view angle (default true) */
	dragToTilt?: boolean
}

/** Tank size in metres: fish models are real-world size */
const TANK = { width: 1, height: 0.56, depth: 0.4 }
/** Foreground (left -> right) and fogged background (right -> left) depth bands */
const FRONT_Z_MIN = 0.02
const FRONT_Z_MAX = 0.24
const AMBIENT_FRONT_Z_MIN = -0.02
const AMBIENT_FRONT_Z_MAX = 0.1
const BACK_Z_MIN = -0.78
const BACK_Z_MAX = -0.34
/** Horizontal bounds of the active foreground singing stage */
const STAGE_MIN_X = -0.38 * TANK.width
const STAGE_MAX_X = 0.34 * TANK.width
/** Every fish is built at this length and scaled to the note's length */
const BUILD_LENGTH_CM = 10
const MAX_BUBBLES = 500
const HOLD_TURN_TO_VIEWER = 0.42
/** Minimum visible singing time so fast/staccato notes always register and sing */
const MIN_SING_SECONDS = 0.22
/** Longest simulation step in seconds, and most steps per drawn frame */
const MAX_STEP = 1 / 30
const MAX_STEPS = 4

type Phase = "singing" | "gliding" | "background"

interface Swimmer {
	actor: FishActor
	speciesId: string
	/** Active note key while on the foreground stage, or null in the background loop */
	key: string | null
	/** Last note key so rapid re-triggers on the same note re-excite this fish */
	lastKey: string | null
	/** True while the note is held down */
	held: boolean
	phase: Phase
	target: THREE.Vector3
	/** Pitch height (Y) before attack lift and bob */
	noteY: number
	/** Base scale from velocity or ambient size */
	baseScale: number
	yaw: number
	pitch: number
	intensity: number
	/** 1 on noteOn attack, decays smoothly toward 0 */
	attack: number
	/** Earliest time this fish may leave "singing" after noteOff */
	minSingUntil: number
	mouth: number
	bubbleDebt: number
	born: number
}

const defaultFishUrl: FishUrl = (fileName) =>
	new URL(`../assets/fish/${fileName}`, import.meta.url).href

/** Species models are loaded once per page and shared by every tank. */
const loading = new Map<string, Promise<void>>()
function ensureLoaded(fishUrl: FishUrl, ids: readonly string[]): Promise<void> {
	return Promise.all(
		ids.map((id) => {
			let promise = loading.get(id)
			if (!promise) {
				promise = loadFish(fishUrl, [id])
				promise.catch(() => loading.delete(id))
				loading.set(id, promise)
			}
			return promise
		})
	).then(() => undefined)
}

const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))
const clampViewAngle = (degrees: number) => (Number.isFinite(degrees) ? Math.min(90, Math.max(0, degrees)) : 0)
/** Degrees of tilt per pixel dragged */
const DRAG_TILT = 0.35
const random = (min: number, max: number) => min + (max - min) * Math.random()

export class AquariumScene extends EventTarget {
	readonly species: readonly Species[]
	readonly mapping: MappingOptions
	#options: Required<Pick<AquariumOptions, "maxFish" | "ambientFish" | "maxPixelRatio" | "dragToTilt">> & {
		fishUrl: FishUrl
	}

	#container: HTMLElement | null = null
	#renderer: THREE.WebGLRenderer | null = null
	#environment: THREE.Texture | null = null
	#scene = new THREE.Scene()
	#camera = new THREE.PerspectiveCamera(35, 16 / 9, 0.05, 20)
	#timer = new THREE.Timer()
	#resizeObserver: ResizeObserver | null = null
	#visibilityObserver: IntersectionObserver | null = null
	#visible = true
	#ready = false
	#time = 0
	#frames = 0
	/** Distance from the centre to just past the visible side of the foreground plane */
	#frontEdgeX = TANK.width / 2 + 0.2
	/** Distance from the centre to just past the visible side of the background fog plane */
	#edgeX = TANK.width / 2 + 0.45
	/** Camera angle drawn now, and the angle it is easing towards, in degrees */
	#viewAngle = 0
	#viewTarget = 0
	#drag: { pointerId: number; y: number } | null = null
	/** Fades the far sand into the water; slid back as the camera rises so the floor shows from above */
	#sandFade = gradientTexture(["#000", "#fff", "#fff"])

	/** Notes currently held, whether or not their fish has been drawn yet */
	#held = new Map<string, FishPlacement>()
	#swimmers: Swimmer[] = []
	#pool = new Map<string, FishActor[]>()
	#bubbles: {
		points: THREE.Points
		position: Float32Array
		velocity: Float32Array
		life: Float32Array
		next: number
	} | null = null

	constructor(options: AquariumOptions = {}) {
		super()
		this.species = options.species ?? SPECIES
		this.mapping = { ...DEFAULT_MAPPING, ...options.mapping }
		this.#options = {
			fishUrl: options.fishUrl ?? defaultFishUrl,
			maxFish: options.maxFish ?? 64,
			ambientFish: options.ambientFish ?? 3,
			maxPixelRatio: options.maxPixelRatio ?? 2,
			dragToTilt: options.dragToTilt ?? true
		}
		this.#viewAngle = this.#viewTarget = clampViewAngle(options.viewAngle ?? 0)
		this.#buildTank()
	}

	/**
	 * Camera angle in degrees, 0 (through the front glass) to 90 (top view).
	 * The camera eases to a new angle; pass `immediate` to jump.
	 */
	get viewAngle(): number {
		return this.#viewTarget
	}

	set viewAngle(degrees: number) {
		this.setViewAngle(degrees)
	}

	setViewAngle(degrees: number, immediate = false): void {
		this.#viewTarget = clampViewAngle(degrees)
		if (immediate) {
			this.#viewAngle = this.#viewTarget
			this.#placeCamera()
		}
	}

	get ready(): boolean {
		return this.#ready
	}

	get isMounted(): boolean {
		return this.#renderer !== null
	}

	/** Fish currently swimming or singing for a note in the foreground */
	get noteFishCount(): number {
		return this.#swimmers.filter((s) => s.key !== null).length
	}

	get heldNotes(): string[] {
		return [...this.#held.keys()]
	}

	/** Seconds of swimming simulated so far, and frames drawn */
	get stats() {
		return { simulated: this.#time, frames: this.#frames, visible: this.#visible }
	}

	/** Where every fish is and what it is doing, for tests, debugging and other views */
	snapshot() {
		return this.#swimmers.map((s) => ({
			key: s.key,
			species: s.speciesId,
			phase: s.phase,
			held: s.held,
			position: s.actor.object.position.toArray(),
			target: s.target.toArray(),
			speed: s.actor.currentSpeed,
			yaw: s.yaw,
			pitch: s.pitch
		}))
	}

	/** Load the fish, add the canvas to the container and start drawing */
	async mount(container: HTMLElement): Promise<void> {
		if (this.#renderer) {
			throw new Error("The aquarium is already mounted")
		}
		this.#container = container
		const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" })
		renderer.outputColorSpace = THREE.SRGBColorSpace
		renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio ?? 1, this.#options.maxPixelRatio))
		renderer.domElement.style.cssText = "display:block;width:100%;height:100%;touch-action:none"
		this.#renderer = renderer
		container.append(renderer.domElement)

		const pmrem = new THREE.PMREMGenerator(renderer)
		this.#environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture
		pmrem.dispose()
		this.#scene.environment = this.#environment
		this.#scene.environmentIntensity = 0.5

		this.#resize()
		this.#resizeObserver = new ResizeObserver(() => this.#resize())
		this.#resizeObserver.observe(container)
		this.#visibilityObserver = new IntersectionObserver((entries) => {
			this.#visible = entries.some((entry) => entry.isIntersecting)
		})
		this.#visibilityObserver.observe(container)
		if (this.#options.dragToTilt) {
			const canvas = renderer.domElement
			canvas.style.cursor = "ns-resize"
			canvas.addEventListener("pointerdown", this.#onPointerDown)
			canvas.addEventListener("pointermove", this.#onPointerMove)
			canvas.addEventListener("pointerup", this.#onPointerUp)
			canvas.addEventListener("pointercancel", this.#onPointerUp)
		}
		this.#timer.reset()
		renderer.setAnimationLoop(this.#frame)

		try {
			await ensureLoaded(
				this.#options.fishUrl,
				this.species.map((s) => s.id)
			)
		} catch (error) {
			this.dispatchEvent(new CustomEvent(EVENT_LOAD_ERROR, { detail: error }))
			throw error
		}
		if (this.#renderer !== renderer) {
			return
		}
		this.#ready = true
		for (let i = 0; i < this.#options.ambientFish; i++) {
			this.#spawnAmbient(i % 2 === 0 ? "gliding" : "background")
		}
		for (const placement of this.#held.values()) {
			this.#triggerNote(placement)
		}
		this.dispatchEvent(new Event(EVENT_READY))
	}

	/** Stop drawing, remove the canvas and free the GPU resources. Held notes are kept. */
	unmount(): void {
		this.#resizeObserver?.disconnect()
		this.#resizeObserver = null
		this.#visibilityObserver?.disconnect()
		this.#visibilityObserver = null
		for (const swimmer of [...this.#swimmers]) {
			this.#remove(swimmer)
		}
		for (const actors of this.#pool.values()) {
			actors.forEach((actor) => actor.dispose())
		}
		this.#pool.clear()
		this.#environment?.dispose()
		this.#environment = null
		if (this.#renderer) {
			const canvas = this.#renderer.domElement
			canvas.removeEventListener("pointerdown", this.#onPointerDown)
			canvas.removeEventListener("pointermove", this.#onPointerMove)
			canvas.removeEventListener("pointerup", this.#onPointerUp)
			canvas.removeEventListener("pointercancel", this.#onPointerUp)
			this.#drag = null
			this.#renderer.setAnimationLoop(null)
			this.#renderer.domElement.remove()
			this.#renderer.dispose()
			this.#renderer = null
		}
		this.#container = null
		this.#ready = false
	}

	/** Velocity is MIDI 0–127 */
	noteOn(note: number, velocity = 100, channel = 1): void {
		if (velocity <= 0) {
			this.noteOff(note, channel)
			return
		}
		const placement = placeNote(note, velocity, channel, this.mapping, this.species)
		this.#held.set(placement.key, placement)
		if (this.#ready) {
			this.#triggerNote(placement)
		}
	}

	noteOff(note: number, channel = 1): void {
		const key = noteKey(note, channel)
		this.#held.delete(key)
		for (const swimmer of this.#swimmers) {
			if (swimmer.key === key) {
				swimmer.held = false
			}
		}
	}

	allNotesOff(): void {
		this.#held.clear()
		for (const swimmer of this.#swimmers) {
			swimmer.held = false
		}
	}

	dispose(): void {
		this.allNotesOff()
		this.unmount()
		this.#bubbles?.points.geometry.dispose()
		;(this.#bubbles?.points.material as THREE.Material | undefined)?.dispose()
		this.#scene.traverse((object) => {
			const mesh = object as THREE.Mesh
			mesh.geometry?.dispose()
			const material = mesh.material as THREE.MeshStandardMaterial | undefined
			material?.map?.dispose()
			material?.dispose?.()
		})
		;(this.#scene.background as THREE.Texture | null)?.dispose()
	}

	// ---------------------------------------------------------------- tank

	#buildTank(): void {
		const scene = this.#scene
		scene.background = gradientTexture(["#4d97b8", "#1f5f82", "#0b2a40"])
		// Near/far are recalibrated to the camera distance in #resize()
		scene.fog = new THREE.Fog(0x154a68, 1.2, 2.3)

		scene.add(new THREE.HemisphereLight(0xd6ebff, 0x56606a, 1.1))
		const sun = new THREE.DirectionalLight(0xfff1dc, 1.9)
		sun.position.set(0.4, 2, 1.2)
		scene.add(sun)
		const rim = new THREE.DirectionalLight(0xbfdbff, 0.7)
		rim.position.set(-1.2, 0.4, -1)
		scene.add(rim)

		// The sand extends into the background and fades smoothly into the underwater fog
		const sand = new THREE.Mesh(
			new THREE.PlaneGeometry(8, 2.4, 1, 1),
			new THREE.MeshStandardMaterial({
				map: sandTexture(),
				alphaMap: this.#sandFade,
				transparent: true,
				depthWrite: false,
				color: 0xd9c49a,
				roughness: 1
			})
		)
		sand.rotation.x = -Math.PI / 2
		sand.position.set(0, -TANK.height / 2 - 0.03, -0.15)
		scene.add(sand)

		this.#bubbles = createBubbles()
		scene.add(this.#bubbles.points)
		this.#camera.position.set(0, 0.02, 2.4)
	}

	#resize(): void {
		const container = this.#container
		const renderer = this.#renderer
		if (!container || !renderer) {
			return
		}
		const width = Math.max(1, container.clientWidth)
		const height = Math.max(1, container.clientHeight)
		renderer.setSize(width, height, false)
		this.#camera.aspect = width / height
		this.#placeCamera()
	}

	/**
	 * Swing the camera on an arc over the tank: 0° looks through the front glass, 90° looks
	 * straight down, with the back of the tank at the top of the picture.
	 */
	#placeCamera(): void {
		const camera = this.#camera
		const angle = THREE.MathUtils.degToRad(this.#viewAngle)
		const up = Math.sin(angle)
		const across = Math.cos(angle)
		const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
		// From the front, fit the water's height; from above, fit both swimming lanes
		const lanesSpan = FRONT_Z_MAX - BACK_Z_MIN + 0.1
		const lanesMiddle = (FRONT_Z_MAX + BACK_Z_MIN) / 2
		const fitHeight = THREE.MathUtils.lerp((TANK.height / 2) * 1.12, lanesSpan / 2, up) / tan
		const fitWidth = ((TANK.width / 2) * 1.04) / (tan * camera.aspect)
		const distance =
			Math.max(fitHeight, fitWidth) + THREE.MathUtils.lerp(TANK.depth / 2, TANK.height / 2, up)
		const lookZ = lanesMiddle * up
		camera.position.set(0, 0.02 * across + distance * up, lookZ + distance * across)
		camera.up.set(0, across, -up)
		camera.lookAt(0, 0, lookZ)
		camera.updateProjectionMatrix()
		// Squeeze the fade towards the far edge as the camera rises (v = 1 stays transparent)
		this.#sandFade.repeat.y = 1 + 1.5 * up
		this.#sandFade.offset.y = -1.5 * up

		// Distance along the view to the deepest point of a lane at depth z, so the loop turns
		// stay just outside the visible sides at every angle
		const viewDepth = (z: number) => distance - (z - lookZ) * across + (TANK.height / 2) * up
		this.#frontEdgeX = viewDepth(FRONT_Z_MIN) * tan * camera.aspect + 0.1
		this.#edgeX = viewDepth(BACK_Z_MIN) * tan * camera.aspect + 0.14

		// From the front: foreground fish stay crystal clear while the background lane glides through
		// mist. From above: the water deepens towards the sand, so low notes sit deeper in the blue.
		if (this.#scene.fog instanceof THREE.Fog) {
			this.#scene.fog.near = distance + THREE.MathUtils.lerp(0.06, 0, up)
			this.#scene.fog.far = distance + THREE.MathUtils.lerp(1.15, 1, up)
		}
	}

	#onPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0 || !this.#renderer) {
			return
		}
		this.#drag = { pointerId: event.pointerId, y: event.clientY }
		this.#renderer.domElement.setPointerCapture(event.pointerId)
	}

	#onPointerMove = (event: PointerEvent): void => {
		if (this.#drag?.pointerId !== event.pointerId) {
			return
		}
		// Dragging down lifts the camera over the tank, like tilting the tank towards you
		this.setViewAngle(this.#viewTarget + (event.clientY - this.#drag.y) * DRAG_TILT, true)
		this.#drag.y = event.clientY
	}

	#onPointerUp = (event: PointerEvent): void => {
		if (this.#drag?.pointerId === event.pointerId) {
			this.#drag = null
		}
	}

	// ---------------------------------------------------------------- fish

	#acquire(speciesId: string): FishActor {
		const actor = this.#pool.get(speciesId)?.pop() ?? createFish(speciesId, BUILD_LENGTH_CM)
		actor.object.rotation.order = "YXZ"
		actor.object.rotation.set(0, 0, 0)
		actor.setMotion("swim")
		actor.drive = { speed: 0, turnRate: 0 }
		this.#scene.add(actor.object)
		return actor
	}

	#makeRoom(): void {
		while (this.#swimmers.length >= this.#options.maxFish) {
			// Recycle deepest/least-visible background fish first so foreground notes never pop away
			let candidate: Swimmer | undefined
			let bestScore = -Infinity
			for (const s of this.#swimmers) {
				let score = 0
				if (s.phase === "background") {
					score = 1000 - s.actor.object.position.z * 100 - s.actor.object.position.x * 10
				} else if (s.phase === "gliding") {
					score = 100 + s.actor.object.position.x * 100
				} else {
					score = -s.born
				}
				if (score > bestScore) {
					bestScore = score
					candidate = s
				}
			}
			if (!candidate) {
				break
			}
			this.#remove(candidate)
		}
	}

	#triggerNote(placement: FishPlacement): void {
		const noteY = (placement.height - 0.5) * TANK.height * 0.88
		const frontZ = THREE.MathUtils.lerp(FRONT_Z_MIN, FRONT_Z_MAX, placement.depth)
		const baseScale = placement.lengthCm / BUILD_LENGTH_CM

		// 1. Re-excite an existing foreground fish for the same note (fast repeats / trills)
		const existing = this.#swimmers.find(
			(s) =>
				s.lastKey === placement.key &&
				s.phase !== "background" &&
				s.actor.object.position.x < STAGE_MAX_X
		)
		if (existing) {
			existing.key = placement.key
			existing.lastKey = placement.key
			existing.held = true
			existing.phase = "singing"
			existing.intensity = placement.intensity
			existing.baseScale = baseScale
			existing.noteY = noteY
			existing.attack = 1
			existing.minSingUntil = this.#time + MIN_SING_SECONDS
			const surgeX = THREE.MathUtils.clamp(
				existing.actor.object.position.x + 0.07 + 0.09 * placement.intensity,
				STAGE_MIN_X,
				STAGE_MAX_X
			)
			existing.target.set(
				surgeX,
				noteY,
				Math.min(FRONT_Z_MAX + 0.04, frontZ + 0.03 * placement.intensity)
			)
			existing.actor.setMotion("power")
			this.#emitAttackBubbles(existing)
			return
		}

		// 2. Promote a returning background fish of the same species forward out of the fog
		const returning = this.#pickBackgroundCandidate(placement.species.id)
		if (returning) {
			returning.key = placement.key
			returning.lastKey = placement.key
			returning.held = true
			returning.phase = "singing"
			returning.intensity = placement.intensity
			returning.baseScale = baseScale
			returning.noteY = noteY
			returning.attack = 1
			returning.minSingUntil = this.#time + MIN_SING_SECONDS
			const targetX = THREE.MathUtils.clamp(
				returning.actor.object.position.x + 0.16 + 0.12 * placement.intensity,
				STAGE_MIN_X,
				STAGE_MAX_X * 0.78
			)
			returning.target.set(targetX, noteY, frontZ)
			returning.actor.setMotion("power")
			this.#emitAttackBubbles(returning)
			return
		}

		// 3. Emerge a fresh fish from the left-side fog straight into the visible foreground
		this.#makeRoom()
		const actor = this.#acquire(placement.species.id)
		const startX = random(-0.46, -0.2) * TANK.width
		const startZ = random(-0.46, -0.3)
		const startY = noteY + random(-0.04, 0.04)
		const targetX = THREE.MathUtils.clamp(
			startX + 0.22 + 0.14 * placement.intensity,
			STAGE_MIN_X,
			STAGE_MAX_X * 0.72
		)
		const target = new THREE.Vector3(targetX, noteY, frontZ)
		const yaw = Math.atan2(target.x - startX, target.z - startZ)

		actor.object.position.set(startX, startY, startZ)
		actor.object.scale.setScalar(baseScale)
		actor.object.rotation.y = yaw
		actor.setMotion("power")

		const swimmer: Swimmer = {
			actor,
			speciesId: placement.species.id,
			key: placement.key,
			lastKey: placement.key,
			held: true,
			phase: "singing",
			target,
			noteY,
			baseScale,
			yaw,
			pitch: 0,
			intensity: placement.intensity,
			attack: 1,
			minSingUntil: this.#time + MIN_SING_SECONDS,
			mouth: 0,
			bubbleDebt: 0,
			born: this.#time
		}
		this.#swimmers.push(swimmer)
		this.#emitAttackBubbles(swimmer)
	}

	#pickBackgroundCandidate(speciesId: string): Swimmer | undefined {
		const idealX = -0.18 * TANK.width
		let best: Swimmer | undefined
		let bestDist = Infinity
		for (const s of this.#swimmers) {
			if (s.phase !== "background" || s.speciesId !== speciesId) {
				continue
			}
			const x = s.actor.object.position.x
			if (x < -this.#edgeX * 0.92 || x > STAGE_MAX_X * 0.85) {
				continue
			}
			const dist = Math.abs(x - idealX)
			if (dist < bestDist) {
				bestDist = dist
				best = s
			}
		}
		return best
	}

	#spawnAmbient(initialPhase: "gliding" | "background"): void {
		const species = this.species[Math.floor(Math.random() * this.species.length)]
		this.#makeRoom()
		const actor = this.#acquire(species.id)
		const y = random(-0.38, 0.38) * TANK.height
		const baseScale = random(0.75, 0.95)
		const isFront = initialPhase === "gliding"
		const x = random(-0.42, 0.42) * TANK.width
		const z = isFront
			? random(AMBIENT_FRONT_Z_MIN, AMBIENT_FRONT_Z_MAX)
			: random(BACK_Z_MIN, BACK_Z_MAX)
		const yaw = isFront ? Math.PI / 2 : -Math.PI / 2

		actor.object.position.set(x, y, z)
		actor.object.scale.setScalar(baseScale)
		actor.object.rotation.y = yaw

		const target = isFront
			? new THREE.Vector3(this.#frontEdgeX + 0.25, y, z)
			: new THREE.Vector3(-this.#edgeX - 0.15, y, z)

		this.#swimmers.push({
			actor,
			speciesId: species.id,
			key: null,
			lastKey: null,
			held: false,
			phase: initialPhase,
			target,
			noteY: y,
			baseScale,
			yaw,
			pitch: 0,
			intensity: 0.22,
			attack: 0,
			minSingUntil: 0,
			mouth: 0,
			bubbleDebt: 0,
			born: this.#time
		})
	}

	#startGliding(swimmer: Swimmer): void {
		swimmer.phase = "gliding"
		const glideZ = THREE.MathUtils.clamp(
			swimmer.actor.object.position.z - 0.03,
			AMBIENT_FRONT_Z_MIN,
			FRONT_Z_MAX
		)
		const glideY = THREE.MathUtils.clamp(
			swimmer.noteY + random(-0.04, 0.04),
			-0.44 * TANK.height,
			0.44 * TANK.height
		)
		swimmer.target.set(this.#frontEdgeX + 0.25, glideY, glideZ)
		swimmer.actor.setMotion("swim")
	}

	#enterBackground(swimmer: Swimmer): void {
		swimmer.phase = "background"
		swimmer.key = null
		swimmer.held = false
		swimmer.attack = 0
		const backZ = random(BACK_Z_MIN, BACK_Z_MAX)
		const backY = THREE.MathUtils.clamp(
			swimmer.actor.object.position.y + random(-0.08, 0.08),
			-0.4 * TANK.height,
			0.4 * TANK.height
		)
		swimmer.noteY = backY
		swimmer.intensity = Math.min(swimmer.intensity, 0.45)
		swimmer.target.set(-this.#edgeX - 0.15, backY, backZ)
		swimmer.actor.setMotion("swim")
	}

	#enterForegroundAmbient(swimmer: Swimmer): void {
		swimmer.phase = "gliding"
		swimmer.key = null
		swimmer.lastKey = null
		swimmer.held = false
		swimmer.intensity = 0.22
		const frontZ = random(AMBIENT_FRONT_Z_MIN, AMBIENT_FRONT_Z_MAX)
		const frontY = random(-0.38, 0.38) * TANK.height
		swimmer.noteY = frontY
		swimmer.baseScale = random(0.75, 0.95)
		swimmer.target.set(this.#frontEdgeX + 0.25, frontY, frontZ)
		swimmer.actor.setMotion("swim")
	}

	#remove(swimmer: Swimmer): void {
		const index = this.#swimmers.indexOf(swimmer)
		if (index >= 0) {
			this.#swimmers.splice(index, 1)
		}
		const { actor } = swimmer
		actor.object.removeFromParent()
		actor.drive = null
		const pool = this.#pool.get(swimmer.speciesId) ?? []
		pool.push(actor)
		this.#pool.set(swimmer.speciesId, pool)
	}

	#steer(swimmer: Swimmer, dt: number): void {
		const { actor, target } = swimmer
		const position = actor.object.position
		const prevY = position.y

		swimmer.attack = Math.max(0, swimmer.attack - dt * 2.8)
		const pulse = 1 + swimmer.attack * (0.06 + 0.1 * swimmer.intensity)
		actor.object.scale.setScalar(swimmer.baseScale * pulse)

		if (swimmer.phase === "singing" && !swimmer.held && this.#time >= swimmer.minSingUntil) {
			this.#startGliding(swimmer)
		}

		const dx = target.x - position.x
		const dz = target.z - position.z
		const distance = Math.hypot(dx, dz)

		let desiredYaw: number
		let speed: number
		let hovering = false

		switch (swimmer.phase) {
			case "singing": {
				const emergingFromFog = position.z < target.z - 0.06
				if (emergingFromFog) {
					// Arc frontward (+Z) and rightward (+X) out of the fog into the foreground
					desiredYaw = Math.atan2(Math.max(0.06, dx), Math.max(0.05, dz))
					const burst = 0.45 + 0.72 * swimmer.intensity
					speed = 0.18 + burst * Math.max(swimmer.attack, THREE.MathUtils.smoothstep(distance, 0.02, 0.35))
				} else if (swimmer.attack > 0.24) {
					// Expressive forward (+X) surge on note attack while staying oriented left -> right
					desiredYaw = Math.PI / 2 - HOLD_TURN_TO_VIEWER * (1 - swimmer.attack * 0.65)
					const burst = 0.35 + 0.65 * swimmer.intensity
					speed = 0.12 + burst * swimmer.attack
				} else {
					// Settled singing hold: drift gently left -> right, or brake/ease back slightly at stage edge
					hovering = true
					if (actor.motion === "power") {
						actor.setMotion("hover")
					}
					if (swimmer.held) {
						target.x = Math.min(STAGE_MAX_X, target.x + 0.04 * dt)
					}
					desiredYaw = Math.PI / 2 - HOLD_TURN_TO_VIEWER
					speed = 0.04 + 0.06 * swimmer.intensity
					const zSwell = Math.sin(this.#time * 2.4 + swimmer.born) * 0.016 * swimmer.intensity
					position.x += (target.x - position.x) * Math.min(1, dt * 2.4)
					position.z += (target.z + zSwell - position.z) * Math.min(1, dt * 3.5)
				}
				const lift = swimmer.attack * (0.018 + 0.026 * swimmer.intensity)
				const bob = Math.sin(this.#time * 2.2 + swimmer.born) * (0.004 + 0.006 * swimmer.intensity)
				position.y += (swimmer.noteY + lift + bob - position.y) * Math.min(1, dt * 6)
				break
			}
			case "gliding": {
				// Foreground cruise: strictly left -> right
				target.x = this.#frontEdgeX + 0.25
				desiredYaw = Math.atan2(target.x - position.x, target.z - position.z)
				speed = 0.17 + 0.18 * swimmer.intensity + 0.18 * swimmer.attack
				const bob = Math.sin(this.#time * 1.5 + swimmer.born) * 0.006
				position.y += (target.y + bob - position.y) * Math.min(1, dt * 2.2)
				break
			}
			case "background": {
				// Fogged background return lane: strictly right -> left
				target.x = -this.#edgeX - 0.15
				desiredYaw = Math.atan2(target.x - position.x, target.z - position.z)
				speed = 0.15 + 0.1 * swimmer.intensity
				const bob = Math.sin(this.#time * 1.1 + swimmer.born) * 0.008
				position.y += (target.y + bob - position.y) * Math.min(1, dt * 1.5)
				break
			}
		}

		const maxTurn = swimmer.phase === "singing" ? 5.5 : 4.2
		const turnRate = THREE.MathUtils.clamp(wrapAngle(desiredYaw - swimmer.yaw) * 4.5, -maxTurn, maxTurn)
		swimmer.yaw = wrapAngle(swimmer.yaw + turnRate * dt)
		actor.drive = { speed, turnRate }

		if (!hovering) {
			const travelled = actor.currentSpeed * dt
			position.x += Math.sin(swimmer.yaw) * travelled
			position.z += Math.cos(swimmer.yaw) * travelled
			// Help newly promoted/emerged singing fish pop crisply out of the fog in Z
			if (swimmer.phase === "singing") {
				position.z += (target.z - position.z) * Math.min(1, dt * 3.2)
				if (swimmer.held && position.x > STAGE_MAX_X) {
					position.x += (STAGE_MAX_X - position.x) * Math.min(1, dt * 4)
				}
			}
		}

		// Tilt nose up when climbing to higher notes, down when diving to lower notes
		const vy = dt > 0 ? (position.y - prevY) / dt : 0
		const desiredPitch = THREE.MathUtils.clamp(vy * 1.35 + swimmer.attack * 0.12, -0.42, 0.42)
		swimmer.pitch += (desiredPitch - swimmer.pitch) * Math.min(1, dt * 7)
		actor.object.rotation.y = swimmer.yaw
		actor.object.rotation.x = -swimmer.pitch

		// Loop transitions at the right and left edges
		if (swimmer.phase === "gliding" && position.x > this.#frontEdgeX + 0.05) {
			this.#enterBackground(swimmer)
		} else if (swimmer.phase === "background" && position.x < -this.#edgeX) {
			const idleCount = this.#swimmers.filter((s) => s.phase !== "singing").length
			const loopShoalTarget = Math.max(this.#options.ambientFish, 8)
			if (idleCount > loopShoalTarget) {
				this.#remove(swimmer)
			} else {
				this.#enterForegroundAmbient(swimmer)
			}
		}
	}

	/** Open the mouth and gills with the note, after the kit has posed the fish for this frame */
	#sing(swimmer: Swimmer, dt: number): void {
		const singing = swimmer.phase === "singing"
		const open = singing ? Math.min(1, 0.35 + 0.65 * swimmer.intensity + 0.2 * swimmer.attack) : 0
		swimmer.mouth += (open - swimmer.mouth) * Math.min(1, dt * (singing ? 18 : 6))
		if (swimmer.mouth < 0.01) {
			return
		}
		const mesh = swimmer.actor.mesh
		const mouthMax = mesh.mouthMax || 0.35
		mesh.mouth(mouthMax * swimmer.mouth)
		mesh.gill(0.38 * swimmer.mouth)
		if (singing) {
			swimmer.bubbleDebt += dt * (2.5 + 11 * swimmer.intensity)
			while (swimmer.bubbleDebt >= 1) {
				swimmer.bubbleDebt -= 1
				this.#emitBubble(swimmer)
			}
		}
	}

	// ---------------------------------------------------------------- bubbles

	#mouthWorld = new THREE.Vector3()
	#emitAttackBubbles(swimmer: Swimmer): void {
		const count = 1 + Math.floor(swimmer.intensity * 2)
		for (let i = 0; i < count; i++) {
			this.#emitBubble(swimmer)
		}
	}

	#emitBubble(swimmer: Swimmer): void {
		const bubbles = this.#bubbles
		if (!bubbles) {
			return
		}
		swimmer.actor.object.updateMatrixWorld()
		const at = swimmer.actor.object.localToWorld(swimmer.actor.getMouth(this.#mouthWorld))
		const i = bubbles.next
		bubbles.next = (bubbles.next + 1) % MAX_BUBBLES
		bubbles.position.set([at.x, at.y, at.z], i * 3)
		bubbles.velocity.set([random(-0.02, 0.03), random(0.11, 0.2), random(-0.02, 0.02)], i * 3)
		bubbles.life[i] = 1
	}

	#updateBubbles(dt: number): void {
		const bubbles = this.#bubbles
		if (!bubbles) {
			return
		}
		const { position, velocity, life } = bubbles
		const surface = TANK.height / 2 + 0.05
		for (let i = 0; i < MAX_BUBBLES; i++) {
			if (life[i] <= 0) {
				continue
			}
			const j = i * 3
			position[j] += (velocity[j] + Math.sin(this.#time * 6 + i) * 0.02) * dt
			position[j + 1] += velocity[j + 1] * dt
			position[j + 2] += velocity[j + 2] * dt
			life[i] -= dt * 0.35
			if (position[j + 1] > surface || life[i] <= 0) {
				life[i] = 0
				position[j + 1] = -100
			}
		}
		bubbles.points.geometry.attributes.position.needsUpdate = true
	}

	// ---------------------------------------------------------------- loop

	#frame = (): void => {
		// performance.now(), not the frame timestamp: throttled frames report stale timestamps
		this.#timer.update()
		if (!this.#visible || !this.#renderer) {
			return
		}
		// Slow or throttled frames are split into short steps, so fish keep real time;
		// after a long pause (a hidden tab) the tank simply carries on
		const elapsed = Math.min(this.#timer.getDelta(), MAX_STEP * MAX_STEPS)
		const steps = Math.max(1, Math.ceil(elapsed / MAX_STEP))
		for (let step = 0; step < steps; step++) {
			this.#simulate(elapsed / steps)
		}
		if (this.#viewAngle !== this.#viewTarget) {
			const gap = this.#viewTarget - this.#viewAngle
			this.#viewAngle =
				Math.abs(gap) < 0.05 ? this.#viewTarget : this.#viewAngle + gap * Math.min(1, elapsed * 6)
			this.#placeCamera()
		}
		this.#renderer.render(this.#scene, this.#camera)
		this.#frames++
	}

	#simulate(dt: number): void {
		this.#time += dt
		for (const swimmer of [...this.#swimmers]) {
			this.#steer(swimmer, dt)
		}
		for (const swimmer of this.#swimmers) {
			swimmer.actor.update(dt)
			this.#sing(swimmer, dt)
		}
		this.#updateBubbles(dt)
	}
}

function createBubbles() {
	const position = new Float32Array(MAX_BUBBLES * 3).fill(-100)
	const geometry = new THREE.BufferGeometry()
	geometry.setAttribute("position", new THREE.BufferAttribute(position, 3))
	const material = new THREE.PointsMaterial({
		map: bubbleTexture(),
		size: 0.02,
		transparent: true,
		opacity: 0.85,
		depthWrite: false,
		sizeAttenuation: true
	})
	const points = new THREE.Points(geometry, material)
	points.frustumCulled = false
	return {
		points,
		position,
		velocity: new Float32Array(MAX_BUBBLES * 3),
		life: new Float32Array(MAX_BUBBLES),
		next: 0
	}
}

function canvas(width: number, height: number) {
	const element = document.createElement("canvas")
	element.width = width
	element.height = height
	return [element, element.getContext("2d")!] as const
}

function gradientTexture(stops: string[]): THREE.Texture {
	const [element, context] = canvas(4, 256)
	const gradient = context.createLinearGradient(0, 0, 0, 256)
	stops.forEach((colour, i) => gradient.addColorStop(i / (stops.length - 1), colour))
	context.fillStyle = gradient
	context.fillRect(0, 0, 4, 256)
	const texture = new THREE.CanvasTexture(element)
	texture.colorSpace = THREE.SRGBColorSpace
	return texture
}

function sandTexture(): THREE.Texture {
	const [element, context] = canvas(256, 256)
	const image = context.createImageData(256, 256)
	for (let i = 0; i < image.data.length; i += 4) {
		const grain = 200 + Math.random() * 55
		image.data.set([grain, grain * 0.95, grain * 0.85, 255], i)
	}
	context.putImageData(image, 0, 0)
	const texture = new THREE.CanvasTexture(element)
	texture.colorSpace = THREE.SRGBColorSpace
	texture.wrapS = texture.wrapT = THREE.RepeatWrapping
	texture.repeat.set(12, 6)
	return texture
}

function bubbleTexture(): THREE.Texture {
	const [element, context] = canvas(64, 64)
	const gradient = context.createRadialGradient(26, 26, 2, 32, 32, 30)
	gradient.addColorStop(0, "rgba(255,255,255,0.95)")
	gradient.addColorStop(0.5, "rgba(220,240,255,0.25)")
	gradient.addColorStop(0.85, "rgba(220,240,255,0.6)")
	gradient.addColorStop(1, "rgba(220,240,255,0)")
	context.fillStyle = gradient
	context.beginPath()
	context.arc(32, 32, 30, 0, Math.PI * 2)
	context.fill()
	const texture = new THREE.CanvasTexture(element)
	texture.colorSpace = THREE.SRGBColorSpace
	return texture
}
