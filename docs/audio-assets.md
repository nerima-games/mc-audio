# Audio asset manifests

`AudioAssetManifest` maps the registered `SoundCueId` values to licensed effect recordings. `MusicScenePlaylistManifest` maps music scenes to licensed tracks. The repository includes the OGG Vorbis files, manifests, generation script, checksums, and credits. The npm package ships the `audio/` data; the generation script stays in the repository. When a BGM asset cannot be read or decoded, the music player falls back to the context music event if the host's registry defines it.

## Included files and audio format

The distributed audio files are under `audio/`. `audio/effects/manifest.json` assigns at least one file to every registered cue, and `audio/music/manifest.json` assigns a track to each of the nine music scenes. Both manifests use the shapes decoded by this package. Their file paths are relative to the audio asset root supplied by the host's `loadSampleData` transport.

`audio/music/metadata.json` records the fixed generation seed, sample rate, normalization target, and each track's duration, key, tempo, and timbre. Tracks use 48 kHz OGG Vorbis and loop over complete musical phrases. Effects use 48 kHz OGG Vorbis and stay under three seconds. The generator targets -18 dBFS RMS and keeps sample peaks below -1 dBFS.

Generated effects and all BGM come from `scripts/audio/generate-assets.mjs`. Run `nix develop --command node scripts/audio/generate-assets.mjs` to regenerate them. Synthesis uses a fixed seed and repository code. The script invokes `nix run .#ffmpeg --` for OGG Vorbis encoding and loudness analysis; that flake app resolves FFmpeg and its libvorbis encoder from the nixpkgs input pinned by `flake.lock`. This adds no npm dependency. External effects come from Delta12 Studio's [Rpg Sound Effect Pack](https://opengameart.org/content/rpg-sound-effect-pack), whose distribution page identifies the pack as CC0 1.0. The original OGG tags identify Michael William; the credit record preserves both names without assuming their relationship. The selected effects are normalized for playback, so their manifest entries set `modified` to `true`.

`audio/SHA256SUMS` records the SHA-256 digest of every OGG file. `audio/CREDITS.md` is generated from the two manifests and their attribution helpers. Run `pnpm audio:credits` after changing either manifest. Run `pnpm audio:determinism` to generate the full set twice in clean temporary directories and compare every generated cue OGG, all nine BGM OGGs, and the music metadata byte-for-byte. The package's npm `files` list includes `audio/`, so the recordings ship with the package; a host can copy that directory into its resource pack or serve it from its package asset root.

Effects are capped at 2 MB total and music at 10 MB total. The distribution tests verify manifest coverage, file hashes, package inclusion, browser decoding, duration, and clipping.

## Cue recordings and attribution

Each cue variant has a relative `file` path, `volume`, `pitchRange`, and `attribution`. External attribution records the author, work, source page, license, and whether the file was modified. Generated attribution records the generator script and repository license.

```json
{
  "entityHit": [
    {
      "file": "audio/effects/generated/entityHit.ogg",
      "volume": 1,
      "pitchRange": { "minimum": 1, "maximum": 1 },
      "attribution": {
        "type": "generated",
        "generatorScript": "scripts/audio/generate-assets.mjs",
        "licenseSpdx": "MIT",
        "licenseName": "MIT License",
        "licenseFile": "LICENSE",
        "licenseUrl": "https://opensource.org/license/MIT"
      }
    },
    {
      "file": "audio/effects/cc0/punch.ogg",
      "volume": 1,
      "pitchRange": { "minimum": 1, "maximum": 1 },
      "attribution": {
        "type": "external",
        "author": "Delta12 Studio (pack author; source OGG tags list Michael William)",
        "workTitle": "Rpg Sound Effect Pack",
        "sourceUrl": "https://opengameart.org/content/rpg-sound-effect-pack",
        "licenseName": "CC0 1.0 Universal",
        "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/",
        "modified": true
      }
    }
  ]
}
```

The example shows the shape used by `audio/effects/manifest.json`. The `file` values point to files included in the package. The cue manifest accepts only registered `SoundCueId` keys. `{}` remains valid for hosts that want only procedural playback.

Decode untrusted JSON with `decodeAudioAssetManifest`. It returns a typed `Result` for unknown cues, missing fields, invalid URLs, unsafe paths, and invalid numbers.

```ts
import { Result } from 'effect'
import { decodeAudioAssetManifest } from '@nerima-games/mc-audio'

const decoded = decodeAudioAssetManifest(input)
const outcome = Result.match(decoded, {
  onFailure: ({ path, message }) => `Invalid audio manifest at ${path}: ${message}`,
  onSuccess: (manifest) => `Decoded ${Object.keys(manifest).length} cue entries`,
})
```

File paths cannot be absolute, contain traversal segments, or include query and fragment text. Attribution URLs must be credential-free HTTP or HTTPS URLs. `volume` ranges from 0 through 1. `pitchRange` endpoints range from 0.5 through 2, and the minimum cannot exceed the maximum.

## Music scene playlists

The music manifest uses the same attribution union. Each scene has a non-empty `tracks` array, a silence interval between completed tracks, and a crossfade duration for scene changes. The decoder accepts these nine scene keys: `title`, `day`, `night`, `cave`, `nether`, `end`, `combat`, `underwater`, and `creative`. Track `eventId` values must use the reserved `mc-audio:music/` prefix so they cannot collide with vanilla context fallback events. The playlist registry marks its events as replacements, so each selected track resolves to its file after merging with the fallback registry.

This TypeScript example builds a manifest the decoder accepts. The checked-in `audio/music/manifest.json` uses the same shape and points to the generated tracks included in the package.

```ts
import { Result } from 'effect'
import {
  decodeMusicScenePlaylistManifest,
  mergeAudioSampleManifests,
  mergeSoundRegistries,
  musicScenePlaylistRegistry,
  musicScenePlaylistSampleManifest,
} from '@nerima-games/mc-audio'

const generatedAttribution = {
  type: 'generated',
  generatorScript: 'scripts/audio/generate-assets.mjs',
  licenseSpdx: 'MIT',
  licenseName: 'MIT License',
  licenseFile: 'LICENSE',
  licenseUrl: 'https://opensource.org/license/MIT',
} as const

const track = (id: string) => ({
  eventId: `mc-audio:music/${id}`,
  file: `audio/music/${id}.ogg`,
  attribution: generatedAttribution,
})

const playlist = (...tracks: ReadonlyArray<ReturnType<typeof track>>) => ({
  crossfadeTicks: 40,
  maximumSilenceTicks: 4800,
  minimumSilenceTicks: 2400,
  tracks,
})

const scenePlaylists = {
  title: playlist(track('title')),
  day: playlist(track('day')),
  night: playlist(track('night')),
  cave: playlist(track('cave')),
  nether: playlist(track('nether')),
  end: playlist(track('end')),
  combat: playlist(track('combat')),
  underwater: playlist(track('underwater')),
  creative: playlist(track('creative')),
}

const decodedMusic = decodeMusicScenePlaylistManifest(scenePlaylists)
if (Result.isSuccess(decodedMusic)) {
  const manifest = decodedMusic.success
  const registry = mergeSoundRegistries(existingMusicRegistry, musicScenePlaylistRegistry(manifest))
  const sampleManifest = mergeAudioSampleManifests(existingSampleManifest, musicScenePlaylistSampleManifest(manifest))
}
```

`existingMusicRegistry` and `existingSampleManifest` are the host's current music maps, including the context music events used as the fallback. The registry merge applies the scene registry as an overlay; the sample merge keeps existing sample IDs on collisions.

On failure, handle `decodedMusic.failure` before using the manifest. Inside the success branch, pass `manifest` to the registry and sample helpers, then to `player.tick` as `scenePlaylists`.

`crossfadeTicks` must be an integer from 1 through 200. `minimumSilenceTicks` must be an integer from 1 through 24,000, and `maximumSilenceTicks` must be at least the minimum and no greater than 24,000. An `eventId` cannot map to different file or attribution values. It may recur across scenes when that mapping is identical.

`decodeMusicScenePlaylistManifest` returns a typed `Result`; check it before using the manifest. Pass its success value to `musicScenePlaylistSampleManifest` and `musicScenePlaylistRegistry`. The sample manifest uses the track's relative `file` path as its sample URL. `loadSampleData` receives that path as an `AudioSampleUrl`, and the host resolves it against its resource pack, base URL, or asset store. Pass the scene and manifest to `player.tick({ context, scene, scenePlaylists, musicVolume })`. `musicVolume` controls BGM independently from the effect volume.

The fallback is the event for the current context (`minecraft:music.game`, `minecraft:music.under_water`, or `minecraft:music.creative`); keep it in the host registry if you want a fallback. mc-audio does not ship a registry for these events. A failed or timed-out BGM asset read or decode is recorded in `backend.report.sampleLoadFailures` with its file and reason; only that asset-load refusal selects the fallback track. Context unavailable or locked and capacity refusals remain playback failures and do not select the fallback.

Call `audioAssetCredits` for cue attribution and `musicScenePlaylistCredits` for music attribution. Both return distinct rows for credits and distribution notices. Generated rows include the generator path, SPDX identifier, license name, repository `LICENSE` path, and canonical license URL. External rows include the author, work title, source page, and license details.

## Loading and cue playback

Pass the decoded cue manifest to `makeWebAudioBackend` as `audioAssetManifest` and provide the host-owned `loadSampleData` path transport. It receives the sample URL and an `AudioSampleAbortSignal`; existing one-argument loaders remain compatible. The signal is aborted when the full sample-load deadline expires or the backend is disposed.

Cue files are marked for preload and start loading when the backend first creates its audio context, which happens during game startup or the first audio operation. `backend.preloadAudioAssets` can also preload them explicitly and returns an `Effect.Effect<AudioAssetLoadReport>` with aggregate sample counts and typed `AudioAssetLoadFailure` entries naming failed cue files.

Cue playback waits up to `DEFAULT_EFFECT_SAMPLE_LOAD_TIMEOUT_MS` (250 ms). This short budget lets a slow cue use its synthesized fallback promptly instead of queuing a stale footstep or other event. It ends only that event's wait, so a shared load can continue and warm the cache for a future event. Shared cue loads can continue up to `DEFAULT_SAMPLE_LOAD_TIMEOUT_MS` (15,000 ms), allowing startup preloads to warm assets for later events. This is also the total operation limit for music and other sample-manifest entries. Set `effectSampleLoadTimeoutMs` or `sampleLoadTimeoutMs` with `AudioTimeoutMs(value)` to configure the two limits independently. Zero expires immediately. The full `sampleLoadTimeoutMs` limit covers the complete operation, including a streamed preload attempt followed by a decoded-file fallback. Invalid negative or non-finite values from untyped callers appear as `invalid-timeout` failures instead of using the default. Rejected reads, failed decodes, and timeouts appear by file in `backend.report.sampleLoadFailures`; cue-specific entries also appear in `audioAssetFailures`. A Promise-based host can evaluate the report with `Effect.runPromise(backend.report)`.

The registered cue IDs are `blockBreak`, `blockPlace`, `playerHurt`, `entityHit`, `mobHurt`, `mobDeath`, `enchant`, `inventoryOpen`, `itemPickup`, `inventoryClose`, `footstepDefault`, `footstepGrass`, `footstepStone`, `footstepWood`, `rainAmbient`, `thunderClap`, `levelUp`, `achievementUnlock`, and `caveAmbient`. The source of truth is [`src/data/cue-definitions.ts`](../src/data/cue-definitions.ts).

`mapAudioEvent` maps the host event kinds as follows:

| Event | Cue | Surface |
|---|---|---|
| `mining` | `blockBreak` | Resolved by `surfaceForBlockType` |
| `place` | `blockPlace` | Resolved by `surfaceForBlockType` |
| `pickup` | `itemPickup` | None |
| `attack` | `entityHit` | None |
| `hurt` targeting the player | `playerHurt` | None |
| `hurt` targeting a mob | `mobHurt` | None |
| `mobDeath` | `mobDeath` | None |
| `footstep` | Default: `footstepDefault`; grass: `footstepGrass`; stone: `footstepStone`; wood: `footstepWood` | Resolved by `surfaceForBlockType` |
| `ambient` with `layer: 'thunder'` | `thunderClap` | None |
| `ambient` with `layer: 'cave'` | `caveAmbient` | None |
| `ambient` with `layer: 'rain'` or no layer | `rainAmbient` | None |
| `enchant` | `enchant` | None |
| `inventoryOpen` | `inventoryOpen` | None |
| `inventoryClose` | `inventoryClose` | None |
| `levelUp` | `levelUp` | None |
| `achievementUnlock` | `achievementUnlock` | None |

`mapAudioEvent` returns a cue for every listed event. The `SoundCueService` emits captions before calling `AudioBackend.playTone`, including when an asset fails. Mining, placement, and footstep mappings return the resolved surface.

The WebAudio adapter infers the surface from default, grass, stone, and wood footstep cues. It prefers exact-surface variants, then variants without a surface, and otherwise considers all variants. It cycles through eligible variants in manifest order. Hosts that need surface selection for mining or placement can call `selectAudioAsset({ manifest, cueId, variantIndex: AudioCount(0), surface })`; `AudioCount` brands the zero-based variant index as a non-negative integer. The helper returns a typed failure if that cue has no variants.
