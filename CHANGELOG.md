# @nerima-games/mc-audio

## 0.10.1

### Patch Changes

- [#79](https://github.com/nerima-games/mc-audio/pull/79) [`e325134`](https://github.com/nerima-games/mc-audio/commit/e325134fb0ed8630c6f46e9b947f1916ab86e10b) Thanks [@takeokunn](https://github.com/takeokunn)! - Play the `caveAmbient` and `enchant` cues from where they happen. Both ignored the `position` passed to `play` and came from the centre at full volume. They now pan and fade with distance like the block and mob cues, and their captions carry the direction. Without a `position` they still play in the centre.

## 0.10.0

### Minor Changes

- Add the `caveAmbient` cue with its own generated recording and the caption "Eerie noise". `mapAudioEvent` returns it for `{ kind: 'ambient', layer: 'cave' }`.

## 0.9.0

### Minor Changes

- `mc-audio-analyze --scene-tracks` judges each scene change by correlating the recording with the bundled music tracks expected before and after it.

## 0.8.0

### Minor Changes

- Add the `mc-audio-analyze` bin. It decodes a recording with ffmpeg and prints a JSON report: the LUFS timeline and integrated loudness, clip count, silent intervals, the first chroma autocorrelation peak (repetition period), and whether the music swapped within 5 seconds of each observed `audio.scene` time.

- Add `oscillatorNodes` to `WebAudioReport`: the number of OscillatorNodes the oscillator fallback has created since the backend was constructed. The count is cumulative, so an ended tone still counts, and it stays 0 while playback uses decoded samples. The QA audio surface reads it through `report`.

- Publish the packaged `audio/` tree through `exports` (`"./audio/*": "./audio/*"`) so consumers can resolve `audio/music/manifest.json` and `audio/effects/manifest.json` by package subpath instead of reaching into the installed directory.

## 0.7.0

### Minor Changes

- Remove every value copied from Mojang's `sounds.json`. The package no longer ships a vanilla sound-event catalogue or the free-music bank, whose music event table reproduced vanilla event IDs, variant order, weights, volumes, and track names. The package and source tree now contain no data copied from a Mojang distribution. Hosts that want the `sounds.json` path supply their own data to `parseMinecraftSoundsJson`.
  
  Removed runtime exports:
  
  - `MINECRAFT_26_2_SOUNDS_JSON`, `MINECRAFT_26_2_SOUND_EVENT_IDS`, `MINECRAFT_26_2_SOUND_EVENT_GROUPS`, `createMinecraft26_2SoundRegistry`, `missingMinecraft26_2SoundEvents`
  - `MINECRAFT_26_3_SNAPSHOT_9_SOUNDS_JSON`, `MINECRAFT_26_3_SNAPSHOT_9_SOUND_EVENT_IDS`, `MINECRAFT_26_3_SNAPSHOT_9_SOUND_EVENT_GROUPS`, `createMinecraft26_3Snapshot9SoundRegistry`, `missingMinecraft26_3Snapshot9SoundEvents`
  - `FREE_MINECRAFT_MUSIC_TRACKS`, `FREE_MINECRAFT_MUSIC_EVENT_VARIANTS`, `FREE_MUSIC_SAMPLE_RATE`, `FREE_MUSIC_DURATION_SECS`, `createFreeMinecraftMusicManifest`, `createFreeMinecraftMusicPack`, `createFreeMinecraftMusicRegistry`, `generateFreeMusicWav`
  - `AudioBpm`, `AudioNote` (brand constructors used only by the free-music bank)
  
  Removed type exports:
  
  - `Minecraft26_2SoundEventId`, `Minecraft26_2SoundDefinition`, `Minecraft26_2SoundVariantDefinition`
  - `Minecraft26_3Snapshot9SoundEventId`, `Minecraft26_3Snapshot9SoundDefinition`, `Minecraft26_3Snapshot9SoundVariantDefinition`
  - `FreeMusicTrack`, `FreeMusicEventId`, `FreeMusicEventVariant`, `FreeMusicBankFailure`, `FreeMusicBankOptions`, `FreeMinecraftMusicPack`
  - `AudioBpm`, `AudioNote` (brand types)
  
  The `import:minecraft-sounds` and `import:minecraft-26-3-snapshot-9` package scripts are removed with their import scripts.

## 0.6.0

### Minor Changes

- Add licensed cue and scene music manifests, adapter-backed asset loading, event-to-cue mapping, and crossfaded music playback.

- Include licensed cue recordings and generated scene music with reproducible source assets.

- Align the exact kernel dependency to 0.17.0 so consumers share one copy of its branded types across dependent packages.

## 0.5.0

### Minor Changes

- Pin `@nerima-games/mc-kernel` to 0.14.0. `surfaceForBlockType` returns a typed failure for unknown names and non-string values; known blocks without a specialized footstep surface keep the default classification.

## 0.4.0

### Minor Changes

- Move to Effect 4 and mc-kernel 0.9.0. Add branded audio values, result-based validation, and package-owned caption, audio runtime, footstep mapping, and QA APIs. Align weather inputs with `clear`, `rain`, and `thunder`.
  
  Original sample generation now returns `Result` so invalid options, sound IDs, sample rates, and seeds are reported without throwing. Callers must check the result before using a generated WAV or manifest.
  
  See the [0.4.0 migration guide](docs/migration-0.4.md) for the public API changes and consumer instructions.

## 0.3.0

### Minor Changes

- [#30](https://github.com/nerima-games/mc-audio/pull/30) [`eed60b9`](https://github.com/nerima-games/mc-audio/commit/eed60b9e29c7386ba94dda720bf3ef5dd119395e) Thanks [@takeokunn](https://github.com/takeokunn)! - Require `@nerima-games/mc-kernel` 0.8.0. Consumers must align their kernel dependency to 0.8.0 before upgrading
  mc-audio. The audio package has no runtime API migration for the kernel's 0.8.0 changes, but its compile fixture
  keeps the kernel-owned time and block-id brands at the public boundary. Consumers should run their typecheck with
  the package manager's resolved kernel dependency, pass external audio JSON through the parsers as `unknown`, inspect
  `TonePlayback.accepted`, and call `WebAudioBackend.unlock` from a user gesture.

## 0.2.8

### Patch Changes

- [#20](https://github.com/nerima-games/mc-audio/pull/20) [`6d46859`](https://github.com/nerima-games/mc-audio/commit/6d46859b2bb7d7fec034053db49d5fa69be9b81d) Thanks [@takeokunn](https://github.com/takeokunn)! - Pin `@nerima-games/mc-kernel` to `0.7.0` (exact, no caret), up from `^0.4.0`. Checked `footstepCueFor`'s closed `FootstepSurface` vocabulary (`'default' | 'grass' | 'wood' | 'stone'`) against kernel's `FOOTSTEP_MATERIALS`, which is unchanged between `0.4.0` and `0.7.0` — no cue lookup silently goes stale for a real block. No other kernel surface this package touches changed either, so no call sites needed adaptation.

- [#19](https://github.com/nerima-games/mc-audio/pull/19) [`cd2be30`](https://github.com/nerima-games/mc-audio/commit/cd2be30ce980859ee75ca4a43d4c188a41587f87) Thanks [@takeokunn](https://github.com/takeokunn)! - Complete the org toolchain devDependency pin set: knip 6.33.0 (its verify gate arrives in Wave 3; the pin belongs to the Wave 0 table) plus @effect/vitest 0.30.0 where it was missing.

## 0.2.7

### Patch Changes

- [#17](https://github.com/nerima-games/mc-audio/pull/17) [`4e69e28`](https://github.com/nerima-games/mc-audio/commit/4e69e28eeeb2ea7d333d6c4e84f4f00ccb9c5524) Thanks [@takeokunn](https://github.com/takeokunn)! - Toolchain frozen to org pin set (TypeScript 7.0.2, vitest 4.1.11, effect 3.22.1, node 24, pnpm 11.24.0); build switched to tsc emit; release workflow added
