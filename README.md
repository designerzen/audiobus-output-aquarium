# audiobus-output-aquarium

Notes become fish. A three.js aquarium, packaged as the `<audiobus-aquarium>` web component and as an output for [audiobus](https://github.com/designerzen/audiobus) / Harmoneasy. The fish models and their swimming motion come from the CC0 fish kit by [Nachat's Aquarium](https://cda-social.github.io/aquarium/models-gallery.html).

| Note | Fish |
| --- | --- |
| Pitch class | Species: 12 fish around a colour wheel, C = red discus … B = mandarinfish ([species.json](src/species.json)) |
| Pitch | Depth: `lowest-note` at the sand, `highest-note` at the surface |
| Velocity | Size, how fast it darts in, and how wide it opens its mouth |
| Note held | The fish hovers, turns towards you and sings: mouth and gills open, bubbles rise |
| Note off | It swims away out of the tank |

The same pitch on two MIDI channels is two fish.

## Run the demo

Live: https://designerzen.github.io/audiobus-output-aquarium/ (deployed from `main` by [.github/workflows/pages.yml](.github/workflows/pages.yml)).

```sh
pnpm install
pnpm dev
```

Play with the on-screen keys, your computer keyboard (A–K, with W E T Y U for the sharps), or a Web MIDI input. **Play a tune** loops a short progression.

## The web component

```html
<audiobus-aquarium lowest-note="36" highest-note="96" ambient-fish="3"></audiobus-aquarium>
<script type="module">
	import "audiobus-output-aquarium/element"
	const aquarium = document.querySelector("audiobus-aquarium")
	aquarium.noteOn(60, 100)      // note, velocity 0–127, channel (default 1)
	aquarium.noteOff(60)
	aquarium.midi(event.data)     // or raw MIDI 1 bytes, e.g. from Web MIDI
</script>
```

| Attribute | Default | Meaning |
| --- | --- | --- |
| `lowest-note` / `highest-note` | `36` / `96` | Notes drawn at the bottom and top of the tank |
| `min-length` / `max-length` | `9` / `17` | Fish length in cm at velocity 0 and 127 |
| `ambient-fish` | `3` | Fish that wander about when nothing is playing |
| `max-fish` | `48` | Most fish at once; the oldest leave first |
| `fish-url` | bundled | Folder the fish files are served from, ending in `/` |
| `view-angle` | `0` | Camera angle in degrees: `0` looks through the front glass, `90` looks down from above. The camera eases to a new angle |
| `no-drag` | absent | Stop a vertical drag on the tank from tilting the view |

Methods: `noteOn(note, velocity?, channel?)`, `noteOff(note, channel?)`, `allNotesOff()`, `midi(bytes)`, `dispose()`. The `viewAngle` property sets the camera angle like the attribute; `scene.setViewAngle(degrees, true)` jumps there without easing. Events: `ready` once the fish are loaded, `loaderror`. The `options` property takes what attributes cannot, such as a `fishUrl` function or your own `species` list. Notes sent before the element is in the page appear once it is.

## With Harmoneasy / audiobus

```ts
import { registerOutput } from "audiobus/io/output-factory"
import { aquariumOutput } from "audiobus-output-aquarium"

registerOutput(aquariumOutput)
```

In Harmoneasy this goes in `app/harmoneasy/source/audiobus-host.ts` next to the other `registerOutput` calls. The aquarium then appears under **Visualiser** as `aquarium`. It implements `IAudioOutput` (`sendCommand`, so channels are kept, plus `noteOn`, `noteOff`, `allNotesOff`, `createGui`, `destroyGui`, `disconnect`). `createGui()` returns the element, and notes that arrive while the panel is closed are kept for when it reopens. The main entry is side-effect free: three.js and the models load only when an output is created. `three` (r187 or later) is a peer dependency.

## Layout

| File | What it does |
| --- | --- |
| [index.ts](index.ts) | Output definition and lazy factories for audiobus |
| [src/note-mapping.ts](src/note-mapping.ts) | Note to fish, as pure functions with no three.js; shared by any future sequencer |
| [src/aquarium-scene.ts](src/aquarium-scene.ts) | The tank, fish pool, steering, singing and bubbles |
| [src/aquarium-element.ts](src/aquarium-element.ts) | `<audiobus-aquarium>` |
| [src/output-aquarium.ts](src/output-aquarium.ts) | The audiobus output wrapping the element |
| [vendor/fish-kit/](vendor/fish-kit) | `fish-kit.js` from Nachat's Aquarium, unmodified, with typings |
| [assets/fish/](assets/fish) | The 12 species: models, lighter models for distance, and head images |

`pnpm fetch-fish` downloads the kit and the species in `species.json` again. Pass extra fish ids from the [gallery](https://cda-social.github.io/aquarium/models-gallery.html) to add more. The kit has 177 fish.

## Towards a sequencer

The pieces a step sequencer needs are kept separate. `note-mapping.ts` says where a note's fish lives, and the scene takes plain `noteOn` / `noteOff` calls, so a sequencer can drive it directly or through audiobus. `scene.snapshot()` reports every fish's note, position and phase, which an editing layer can use to pick a fish and change its note.

## Licences

This package's own code is licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you run a modified version on a server that people use over a network, you must offer them its source.

The vendored fish kit (`vendor/fish-kit/`) and the fish in `assets/fish/` stay CC0 1.0, and three.js is MIT; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
