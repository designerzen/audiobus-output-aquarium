/**
 * The aquarium itself: a three.js tank where each sounding note is a fish.
 *
 * A note-on brings a fish darting in from the side to a depth set by its pitch.
 * While the note is held the fish hovers and sings, opening its mouth and gills
 * in proportion to the velocity and breathing out bubbles. On note-off it swims away.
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
	/** Most fish in the tank at once; the oldest leave first */
	maxFish?: number
	/** Fish that wander about when nothing is playing */
	ambientFish?: number
	/** Upper limit for the device pixel ratio */
	maxPixelRatio?: number
}

/** Tank size in metres: fish models are real-world size */
const TANK = { width: 1, height: 0.56, depth: 0.4 }
/** Every fish is built at this length and scaled to the note's length */
const BUILD_LENGTH_CM = 10
const MAX_BUBBLES = 400
const HOLD_TURN_TO_VIEWER = 0.55
/** Longest simulation step in seconds, and most steps per drawn frame */
const MAX_STEP = 1 / 30
const MAX_STEPS = 4

type Phase = "arriving" | "holding" | "leaving" | "wandering"

interface Swimmer {
	actor: FishActor
	speciesId: string
	/** Note key, or null for an ambient fish */
	key: string | null
	phase: Phase
	target: THREE.Vector3
	yaw: number
	/** +1 when it came in from the left, -1 from the right */
	side: number
	intensity: number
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
const random = (min: number, max: number) => min + (max - min) * Math.random()

export class AquariumScene extends EventTarget {
	readonly species: readonly Species[]
	readonly mapping: MappingOptions
	#options: Required<Pick<AquariumOptions, "maxFish" | "ambientFish" | "maxPixelRatio">> & {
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
	/** Distance from the centre to just past the visible side of the tank */
	#edgeX = TANK.width / 2 + 0.3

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
			maxFish: options.maxFish ?? 48,
			ambientFish: options.ambientFish ?? 3,
			maxPixelRatio: options.maxPixelRatio ?? 2
		}
		this.#buildTank()
	}

	get ready(): boolean {
		return this.#ready
	}

	get isMounted(): boolean {
		return this.#renderer !== null
	}

	/** Fish swimming or singing for a note */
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
			position: s.actor.object.position.toArray(),
			target: s.target.toArray(),
			speed: s.actor.currentSpeed,
			yaw: s.yaw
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
			this.#spawnAmbient()
		}
		for (const placement of this.#held.values()) {
			this.#spawn(placement)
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
		const existing = this.#held.get(placement.key)
		if (existing) {
			this.#release(placement.key)
		}
		this.#held.set(placement.key, placement)
		if (this.#ready) {
			this.#spawn(placement)
		}
	}

	noteOff(note: number, channel = 1): void {
		const key = noteKey(note, channel)
		this.#held.delete(key)
		this.#release(key)
	}

	allNotesOff(): void {
		this.#held.clear()
		for (const swimmer of this.#swimmers) {
			if (swimmer.key !== null) {
				this.#leave(swimmer)
			}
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
		scene.fog = new THREE.Fog(0x154a68, 2.2, 5)

		scene.add(new THREE.HemisphereLight(0xd6ebff, 0x56606a, 1.1))
		const sun = new THREE.DirectionalLight(0xfff1dc, 1.9)
		sun.position.set(0.4, 2, 1.2)
		scene.add(sun)
		const rim = new THREE.DirectionalLight(0xbfdbff, 0.7)
		rim.position.set(-1.2, 0.4, -1)
		scene.add(rim)

		// The sand ends just behind the tank and fades into the water
		const sand = new THREE.Mesh(
			new THREE.PlaneGeometry(6, TANK.depth + 1.2, 1, 1),
			new THREE.MeshStandardMaterial({
				map: sandTexture(),
				alphaMap: gradientTexture(["#000", "#fff", "#fff"]),
				transparent: true,
				depthWrite: false,
				color: 0xd9c49a,
				roughness: 1
			})
		)
		sand.rotation.x = -Math.PI / 2
		sand.position.set(0, -TANK.height / 2 - 0.03, 0.2)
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
		const camera = this.#camera
		camera.aspect = width / height
		const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
		// Fit the whole tank, then place the entrances just outside the view
		const fitHeight = (TANK.height / 2) * 1.12 / tan
		const fitWidth = (TANK.width / 2) * 1.04 / (tan * camera.aspect)
		const distance = Math.max(fitHeight, fitWidth) + TANK.depth / 2
		camera.position.set(0, 0.02, distance)
		camera.lookAt(0, 0, 0)
		camera.updateProjectionMatrix()
		this.#edgeX = (distance + TANK.depth / 2) * tan * camera.aspect + 0.15
	}

	// ---------------------------------------------------------------- fish

	#acquire(speciesId: string): FishActor {
		const actor = this.#pool.get(speciesId)?.pop() ?? createFish(speciesId, BUILD_LENGTH_CM)
		actor.setMotion("swim")
		actor.drive = { speed: 0, turnRate: 0 }
		this.#scene.add(actor.object)
		return actor
	}

	#makeRoom(): void {
		while (this.#swimmers.length >= this.#options.maxFish) {
			const oldest =
				this.#swimmers.find((s) => s.key === null) ??
				this.#swimmers.find((s) => s.phase === "leaving") ??
				this.#swimmers[0]
			this.#remove(oldest)
		}
	}

	#spawn(placement: FishPlacement): void {
		this.#makeRoom()
		const actor = this.#acquire(placement.species.id)
		const y = (placement.height - 0.5) * TANK.height * 0.9
		const side = Math.random() < 0.5 ? 1 : -1
		const target = new THREE.Vector3(
			random(-0.32, 0.32) * TANK.width,
			y,
			random(-0.3, 0.3) * TANK.depth
		)
		actor.object.position.set(-side * this.#edgeX, y + random(-0.03, 0.03), target.z)
		actor.object.scale.setScalar(placement.lengthCm / BUILD_LENGTH_CM)
		actor.setMotion("power")
		this.#swimmers.push({
			actor,
			speciesId: placement.species.id,
			key: placement.key,
			phase: "arriving",
			target,
			yaw: (side * Math.PI) / 2,
			side,
			intensity: placement.intensity,
			mouth: 0,
			bubbleDebt: 0,
			born: this.#time
		})
	}

	#spawnAmbient(): void {
		const species = this.species[Math.floor(Math.random() * this.species.length)]
		this.#makeRoom()
		const actor = this.#acquire(species.id)
		actor.object.position.set(
			random(-0.4, 0.4) * TANK.width,
			random(-0.4, 0.4) * TANK.height,
			random(-0.4, 0.4) * TANK.depth
		)
		actor.object.scale.setScalar(random(0.7, 0.9))
		const yaw = random(-Math.PI, Math.PI)
		this.#swimmers.push({
			actor,
			speciesId: species.id,
			key: null,
			phase: "wandering",
			target: this.#wanderTarget(),
			yaw,
			side: Math.sign(Math.sin(yaw)) || 1,
			intensity: 0.2,
			mouth: 0,
			bubbleDebt: 0,
			born: this.#time
		})
	}

	#wanderTarget(): THREE.Vector3 {
		return new THREE.Vector3(
			random(-0.45, 0.45) * TANK.width,
			random(-0.4, 0.4) * TANK.height,
			random(-0.45, 0.35) * TANK.depth
		)
	}

	#release(key: string): void {
		for (const swimmer of this.#swimmers) {
			if (swimmer.key === key && swimmer.phase !== "leaving") {
				this.#leave(swimmer)
			}
		}
	}

	#leave(swimmer: Swimmer): void {
		swimmer.phase = "leaving"
		// Carry on the way it was heading, out of the far side
		const heading = Math.sin(swimmer.yaw)
		const direction = Math.abs(heading) > 0.2 ? Math.sign(heading) : swimmer.side
		swimmer.target.set(direction * (this.#edgeX + 0.3), swimmer.target.y + random(-0.05, 0.08), swimmer.target.z)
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
		const dx = target.x - position.x
		const dz = target.z - position.z
		const distance = Math.hypot(dx, dz)

		let desiredYaw: number
		let speed: number
		switch (swimmer.phase) {
			case "arriving": {
				desiredYaw = Math.atan2(dx, dz)
				const burst = 0.35 + 0.85 * swimmer.intensity
				speed = 0.04 + burst * THREE.MathUtils.smoothstep(distance, 0, 0.4)
				if (distance < 0.04) {
					swimmer.phase = "holding"
					actor.setMotion("hover")
				}
				break
			}
			case "holding":
				// Turn three-quarters towards the viewer and stay put
				desiredYaw = swimmer.side * (Math.PI / 2 - HOLD_TURN_TO_VIEWER)
				speed = 0
				position.x += dx * Math.min(1, dt * 2)
				position.z += dz * Math.min(1, dt * 2)
				break
			case "leaving":
				desiredYaw = Math.atan2(dx, dz)
				speed = 0.3 + 0.2 * swimmer.intensity
				break
			case "wandering":
				desiredYaw = Math.atan2(dx, dz)
				speed = 0.1
				if (distance < 0.08) {
					swimmer.target = this.#wanderTarget()
				}
				break
		}

		const turnRate = THREE.MathUtils.clamp(wrapAngle(desiredYaw - swimmer.yaw) * 3.5, -3.5, 3.5)
		swimmer.yaw = wrapAngle(swimmer.yaw + turnRate * dt)
		actor.drive = { speed, turnRate }
		if (swimmer.phase !== "holding") {
			const travelled = actor.currentSpeed * dt
			position.x += Math.sin(swimmer.yaw) * travelled
			position.z += Math.cos(swimmer.yaw) * travelled
		}
		const bob = swimmer.phase === "holding" ? Math.sin(this.#time * 1.7 + swimmer.born) * 0.004 : 0
		position.y += (target.y + bob - position.y) * Math.min(1, dt * 2.5)
		actor.object.rotation.y = swimmer.yaw

		if (swimmer.phase === "leaving" && Math.abs(position.x) > this.#edgeX + 0.1) {
			this.#remove(swimmer)
		}
	}

	/** Open the mouth and gills with the note, after the kit has posed the fish for this frame */
	#sing(swimmer: Swimmer, dt: number): void {
		const singing = swimmer.phase === "holding"
		const open = singing ? 0.35 + 0.65 * swimmer.intensity : 0
		swimmer.mouth += (open - swimmer.mouth) * Math.min(1, dt * (singing ? 10 : 5))
		if (swimmer.mouth < 0.01) {
			return
		}
		const mesh = swimmer.actor.mesh
		const mouthMax = mesh.mouthMax || 0.35
		mesh.mouth(mouthMax * swimmer.mouth)
		mesh.gill(0.35 * swimmer.mouth)
		if (singing) {
			swimmer.bubbleDebt += dt * (2 + 10 * swimmer.intensity)
			while (swimmer.bubbleDebt >= 1) {
				swimmer.bubbleDebt -= 1
				this.#emitBubble(swimmer)
			}
		}
	}

	// ---------------------------------------------------------------- bubbles

	#mouthWorld = new THREE.Vector3()
	#emitBubble(swimmer: Swimmer): void {
		const bubbles = this.#bubbles
		if (!bubbles) {
			return
		}
		const at = swimmer.actor.object.localToWorld(swimmer.actor.getMouth(this.#mouthWorld))
		const i = bubbles.next
		bubbles.next = (bubbles.next + 1) % MAX_BUBBLES
		bubbles.position.set([at.x, at.y, at.z], i * 3)
		bubbles.velocity.set([random(-0.02, 0.02), random(0.1, 0.18), random(-0.02, 0.02)], i * 3)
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
