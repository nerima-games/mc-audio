import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { audioAssetCredits, decodeAudioAssetManifest, type AudioAssetAttribution, type AudioAssetManifest } from '../../src/domain/audio-asset-manifest.js'
import {
  decodeMusicScenePlaylistManifest,
  musicScenePlaylistCredits,
  type MusicScenePlaylistManifest,
} from '../../src/domain/music-scene-playlist.js'
import { Result } from 'effect'

type AudioCreditsInput = {
  readonly effects: AudioAssetManifest
  readonly music: MusicScenePlaylistManifest
}

/** The generated effects the operator allowed as an exception to D6; it covers no other file. */
export const D6_EXCEPTION_FILES: ReadonlyArray<string> = [
  'audio/effects/generated/achievementUnlock.ogg',
  'audio/effects/generated/blockBreak.ogg',
  'audio/effects/generated/blockPlace.ogg',
  'audio/effects/generated/caveAmbient.ogg',
  'audio/effects/generated/enchant.ogg',
  'audio/effects/generated/entityHit.ogg',
  'audio/effects/generated/footstepDefault.ogg',
  'audio/effects/generated/footstepGrass.ogg',
  'audio/effects/generated/footstepStone.ogg',
  'audio/effects/generated/footstepWood.ogg',
  'audio/effects/generated/inventoryClose.ogg',
  'audio/effects/generated/inventoryOpen.ogg',
  'audio/effects/generated/itemPickup.ogg',
  'audio/effects/generated/levelUp.ogg',
  'audio/effects/generated/mobDeath.ogg',
  'audio/effects/generated/mobHurt.ogg',
  'audio/effects/generated/playerHurt.ogg',
  'audio/effects/generated/rainAmbient.ogg',
  'audio/effects/generated/thunderClap.ogg',
]

const attributionKey = (attribution: AudioAssetAttribution): string => {
  if (attribution.type === 'external') {
    return JSON.stringify([
      attribution.type,
      attribution.author,
      attribution.workTitle,
      attribution.sourceUrl,
      attribution.licenseName,
      attribution.licenseUrl,
      attribution.modified,
    ])
  }
  return JSON.stringify([
    attribution.type,
    attribution.generatorScript,
    attribution.licenseSpdx,
    attribution.licenseName,
    attribution.licenseFile,
    attribution.licenseUrl,
  ])
}

const labelFor = (attribution: AudioAssetAttribution): string =>
  attribution.type === 'external'
    ? `${attribution.author}, ${attribution.workTitle}`
    : attribution.generatorScript

const lineFor = (attribution: AudioAssetAttribution, files: ReadonlyArray<string>): string => {
  const source = attribution.type === 'external'
    ? `[${labelFor(attribution)}](${attribution.sourceUrl})`
    : `\`${attribution.generatorScript}\``
  const license = `[${attribution.licenseName}](${attribution.licenseUrl})`
  const terms = attribution.type === 'external'
    ? `${license}; modified: ${attribution.modified ? 'yes' : 'no'}`
    : `${license}; SPDX: \`${attribution.licenseSpdx}\`; license file: \`${attribution.licenseFile}\``
  const paths = [...files].sort().map((file) => `\`${file}\``).join(', ')
  return `| ${source} | ${terms} | ${paths} |`
}

export const renderAudioCredits = (input: AudioCreditsInput): string => {
  const attributions = new Map<string, AudioAssetAttribution>()
  const filesByAttribution = new Map<string, string[]>()
  const register = (attribution: AudioAssetAttribution, file: string): void => {
    const key = attributionKey(attribution)
    attributions.set(key, attribution)
    const files = filesByAttribution.get(key) ?? []
    files.push(file)
    filesByAttribution.set(key, files)
  }

  for (const credit of audioAssetCredits(input.effects)) {
    attributions.set(attributionKey(credit), credit)
  }
  for (const variants of Object.values(input.effects)) {
    for (const variant of variants ?? []) {
      register(variant.attribution, variant.file)
    }
  }
  for (const credit of musicScenePlaylistCredits(input.music)) {
    attributions.set(attributionKey(credit), credit)
  }
  for (const playlist of Object.values(input.music)) {
    for (const track of playlist?.tracks ?? []) {
      register(track.attribution, track.file)
    }
  }

  const rows = [...attributions.entries()]
    .sort((left, right) => labelFor(left[1]).localeCompare(labelFor(right[1]), 'en'))
    .map(([key, attribution]) => lineFor(attribution, filesByAttribution.get(key) ?? []))

  return [
    '# Audio credits',
    '',
    'This file is generated from the cue and music manifests.',
    '',
    '| Source | License | Files |',
    '|---|---|---|',
    ...rows,
    '',
    '## Exception to D6',
    '',
    `Project decision D6 asks for CC0 or CC BY sound effects and ambience. The operator allowed these ${String(D6_EXCEPTION_FILES.length)} generated MIT files as an exception to D6 on 2026-12-26 at 01:43 JST. The exception covers no other file.`,
    '',
    ...D6_EXCEPTION_FILES.map((file) => `- \`${file}\``),
    '',
  ].join('\n')
}

const manifestAt = (path: string): URL => new URL(path, import.meta.url)

const decoded = <Value, Failure>(label: string, result: Result.Result<Value, Failure>): Value => {
  if (Result.isFailure(result)) {
    throw new Error(`${label} could not be decoded`)
  }
  return result.success
}

const readJson = async (url: URL): Promise<unknown> => JSON.parse(await readFile(url, 'utf8')) as unknown

const main = async (): Promise<void> => {
  const effects = decoded(
    'Cue manifest',
    decodeAudioAssetManifest(await readJson(manifestAt('../../audio/effects/manifest.json'))),
  )
  const music = decoded(
    'Music manifest',
    decodeMusicScenePlaylistManifest(await readJson(manifestAt('../../audio/music/manifest.json'))),
  )
  const outputUrl = manifestAt('../../audio/CREDITS.md')
  const output = renderAudioCredits({ effects, music })
  if (process.argv.includes('--check')) {
    const existing = await readFile(outputUrl, 'utf8')
    if (existing !== output) {
      throw new Error('audio/CREDITS.md does not match the manifests')
    }
    process.stdout.write('Audio credits match both manifests.\n')
    return
  }
  await writeFile(outputUrl, output)
  process.stdout.write('Wrote audio/CREDITS.md from both manifests.\n')
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((cause: unknown) => {
    const message = cause instanceof Error ? cause.message : 'Audio credits generation failed'
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
  })
}
