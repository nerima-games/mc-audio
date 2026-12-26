import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Result } from 'effect'
import { FixedClockLayer } from '@nerima-games/mc-kernel/domain/clock'
import { EpochMillis, MonotonicTimeSecs } from '@nerima-games/mc-kernel/domain/quantities'
import { PositionAxis } from '@nerima-games/mc-kernel/domain/coordinates'
import { AudioBackendPort, makeRecordingBackend } from '../src/domain/backend-port'
import { CaptionStream } from '../src/domain/caption'
import { SOUND_CUE_IDS, SoundCueId, cueDefinition, isSoundCueId } from '../src/domain/cue'
import { makeSoundCueService, planCue } from '../src/domain/engine'
import { footstepCueFor } from '../src/domain/footstep'
import { DEFAULT_VOLUME_SETTINGS } from '../src/domain/volume'

const EXPECTED_CUE_IDS = [
  'blockBreak',
  'blockPlace',
  'playerHurt',
  'entityHit',
  'mobHurt',
  'mobDeath',
  'enchant',
  'inventoryOpen',
  'itemPickup',
  'inventoryClose',
  'footstepDefault',
  'footstepGrass',
  'footstepStone',
  'footstepWood',
  'rainAmbient',
  'thunderClap',
  'levelUp',
  'achievementUnlock',
  'caveAmbient',
] as const

describe('sound cue contract', () => {
  it('maps only classified audible surfaces to spatial footsteps', () => {
    expect(footstepCueFor('grass')).toBe('footstepGrass')
    expect(footstepCueFor('wood')).toBe('footstepWood')
    expect(footstepCueFor('stone')).toBe('footstepStone')
    expect(footstepCueFor('default')).toBe('footstepDefault')
  })

  it('pins the complete reference roster and the unknown-id boundary', () => {
    expect(SOUND_CUE_IDS).toStrictEqual(EXPECTED_CUE_IDS)
    expect(EXPECTED_CUE_IDS.every(isSoundCueId)).toBe(true)
    expect(isSoundCueId('unknownCue')).toBe(false)
    expect(isSoundCueId('BlockBreak')).toBe(false)
  })

  it('rejects an unknown id through the branded constructor', () => {
    // JavaScript callers can bypass the literal TypeScript union.
    const unknownId = JSON.parse('"unknownCue"')
    const result = SoundCueId.result(unknownId)

    expect(Result.isFailure(result)).toBe(true)
  })

  it('keeps in the centre only the cues that Java plays at the player or without a place', () => {
    expect(SOUND_CUE_IDS.filter((cueId) => !cueDefinition(cueId).spatial)).toStrictEqual([
      'playerHurt',
      'inventoryOpen',
      'itemPickup',
      'inventoryClose',
      // The weather controller pans these two itself.
      'rainAmbient',
      'thunderClap',
      'levelUp',
      'achievementUnlock',
    ])
  })

  it.each([
    { cue: 'caveAmbient', x: -6, pan: -0.5 },
    { cue: 'caveAmbient', x: 6, pan: 0.5 },
    { cue: 'enchant', x: -6, pan: -0.5 },
    { cue: 'enchant', x: 6, pan: 0.5 },
  ] as const)('hears $cue from x = $x at pan $pan, in the tone and in the caption', ({ cue, x, pan }) => {
    const { caption, tone } = planCue(SoundCueId(cue), {
      availability: 'ready',
      enabled: true,
      listener: { x: PositionAxis(0), y: PositionAxis(64), z: PositionAxis(0) },
      settings: DEFAULT_VOLUME_SETTINGS,
    }, { position: { x: PositionAxis(x), y: PositionAxis(64), z: PositionAxis(0) } })

    expect(tone?.pan).toBe(pan)
    expect(caption?.pan).toBe(pan)
  })

  it.effect('routes every registered cue through the sound service to the backend', () =>
    Effect.gen(function* () {
      const recorded = yield* makeRecordingBackend('ready')
      const layers = Layer.merge(
        Layer.succeed(AudioBackendPort, recorded.backend),
        Layer.succeed(CaptionStream, { emit: () => Effect.void }),
      )
      const service = yield* makeSoundCueService({
        context: Effect.succeed({
          availability: 'ready' as const,
          enabled: true,
          listener: { x: PositionAxis(0), y: PositionAxis(64), z: PositionAxis(0) },
          settings: DEFAULT_VOLUME_SETTINGS,
        }),
      }).pipe(
        Effect.provide(
          Layer.merge(
            layers,
            FixedClockLayer({
              monotonicSecs: MonotonicTimeSecs(0),
              wallClockEpochMillis: EpochMillis(0),
            }),
          ),
        ),
      )

      for (const cueId of SOUND_CUE_IDS) {
        yield* service.play(cueId, {
          position: { x: PositionAxis(1), y: PositionAxis(64), z: PositionAxis(0) },
        })
      }

      const played = yield* recorded.played
      expect(played).toHaveLength(SOUND_CUE_IDS.length)
      for (const [index, cueId] of SOUND_CUE_IDS.entries()) {
        const request = played[index]
        const definition = cueDefinition(cueId)
        expect(request).toMatchObject({
          durationSecs: definition.durationSecs,
          frequency: definition.frequency,
          loop: false,
          wave: definition.wave,
        })
      }
    }),
  )
})
