import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { MUSIC_SCENES } from '../src/domain/music-scene-playlist.js'

// Consumers reach the shipped assets by package specifier, so the resolver that
// applies here must be the one a consumer uses: Node's package exports map.
const require = createRequire(import.meta.url)

const resolveAsset = (subpath: string): string => require.resolve(`@nerima-games/mc-audio/${subpath}`)

const readAssetJson = async (subpath: string): Promise<unknown> =>
  JSON.parse(await readFile(resolveAsset(subpath), 'utf8'))

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

describe('package exports', () => {
  it('exposes the music manifest to package consumers', async () => {
    const manifest = await readAssetJson('audio/music/manifest.json')

    expect(resolveAsset('audio/music/manifest.json')).toMatch(/audio\/music\/manifest\.json$/u)
    if (!isRecord(manifest)) {
      throw new Error('the music manifest is not an object')
    }
    expect(Object.keys(manifest).sort()).toEqual([...MUSIC_SCENES].sort())
  })

  it('exposes the effects manifest to package consumers', async () => {
    const manifest = await readAssetJson('audio/effects/manifest.json')

    expect(resolveAsset('audio/effects/manifest.json')).toMatch(/audio\/effects\/manifest\.json$/u)
    if (!isRecord(manifest)) {
      throw new Error('the effects manifest is not an object')
    }
    expect(Object.keys(manifest).length).toBeGreaterThan(0)
  })
})
