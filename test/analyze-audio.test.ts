import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { analyzeFile, parseArguments } from '../scripts/analyze-audio.js'
import {
  type AnalysisOptions,
  type AnalysisReport,
  CHANNELS,
  createAnalyzer,
  SAMPLE_RATE,
} from '../scripts/audio-analysis.js'

// Every signal is synthesized here; nothing is read from a fixture file.

/** A mono signal; `render` plays it on both channels. */
type Sample = (timeSec: number) => number

const render = (durationSec: number, sample: Sample): Float32Array => {
  const frames = Math.round(durationSec * SAMPLE_RATE)
  const pcm = new Float32Array(frames * CHANNELS)
  for (let frame = 0; frame < frames; frame += 1) {
    const value = sample(frame / SAMPLE_RATE)
    for (let channel = 0; channel < CHANNELS; channel += 1) {
      pcm[frame * CHANNELS + channel] = value
    }
  }
  return pcm
}

/** Build a long fixture once; the tests only read it. */
const once = <T>(build: () => T): (() => T) => {
  let built: { readonly value: T } | null = null
  return () => {
    built ??= { value: build() }
    return built.value
  }
}

const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12)

const tone = (midi: number | ReadonlyArray<number>, amplitude: number): Sample => {
  const omegas = (typeof midi === 'number' ? [midi] : midi).map((note) => 2 * Math.PI * hz(note))
  return (timeSec) => {
    let sum = 0
    for (const omega of omegas) {
      sum += Math.sin(omega * timeSec)
    }
    return (amplitude * sum) / omegas.length
  }
}

const analyze = (pcm: Float32Array, options: AnalysisOptions = {}): AnalysisReport => {
  const analyzer = createAnalyzer(options)
  analyzer.push(pcm)
  return analyzer.finish()
}

/** A loop of single notes, `noteSec` each, repeated to `durationSec`. */
const loop = (notes: ReadonlyArray<number>, noteSec: number, durationSec: number): Float32Array => {
  const voices = notes.map((note) => tone(note, 0.2))
  return render(durationSec, (timeSec) => voices[Math.floor(timeSec / noteSec) % voices.length]?.(timeSec) ?? 0)
}

const NOTES = [60, 64, 67, 71, 62] // pitch classes 0, 4, 7, 11, 2

/** Chord A until 30 s, chord B after, with a 2 s linear crossfade centred on 30 s. */
const sceneSwap = once((): Float32Array => {
  const chordA = tone([60, 64, 67], 0.2)
  const chordB = tone([66, 70, 73], 0.2)
  return render(60, (timeSec) => {
    const mix = Math.min(1, Math.max(0, (timeSec - 29) / 2))
    return (1 - mix) * chordA(timeSec) + mix * chordB(timeSec)
  })
})

const longLoop = once(() => loop(NOTES, 4, 80))
const shortLoop = once(() => loop(NOTES.slice(0, 4), 2, 80))

describe('loudness', () => {
  it('measures a -20 dBFS stereo 997 Hz sine as -20 LUFS', () => {
    const report = analyze(render(20, (t) => 0.1 * Math.sin(2 * Math.PI * 997 * t)))

    expect(report.durationSec).toBe(20)
    expect(report.loudness.integratedLufs).toBeCloseTo(-20, 1)
    expect(report.loudness.timeline).toHaveLength(20)
    expect(report.loudness.timeline.at(-1)?.momentaryLufs).toBeCloseTo(-20, 1)
    expect(report.loudness.timeline.at(-1)?.shortTermLufs).toBeCloseTo(-20, 1)
  })

  it('leaves the short-term value empty until three seconds have elapsed', () => {
    const report = analyze(render(5, (t) => 0.1 * Math.sin(2 * Math.PI * 997 * t)))

    expect(report.loudness.timeline.map((point) => point.shortTermLufs === null)).toEqual([true, true, false, false, false])
  })

  it('follows a level change in the timeline and gates the quiet part out of the integrated value', () => {
    const report = analyze(render(20, (t) => (t < 10 ? 0.1 : 0.01) * Math.sin(2 * Math.PI * 997 * t)))

    expect(report.loudness.timeline[4]?.momentaryLufs).toBeCloseTo(-20, 1)
    expect(report.loudness.timeline[14]?.momentaryLufs).toBeCloseTo(-40, 1)
    // The -40 LUFS half is more than 10 LU below the loud half, so the relative gate drops it.
    // Windows straddling the step still clear the -30 LUFS gate and pull the mean down by about 0.1 LU.
    expect(report.loudness.integratedLufs).toBeGreaterThan(-20.3)
    expect(report.loudness.integratedLufs).toBeLessThan(-19.95)
  })

  it('reports null for a recording that is entirely silent', () => {
    const report = analyze(new Float32Array(SAMPLE_RATE * CHANNELS * 3))

    expect(report.loudness.integratedLufs).toBeNull()
    expect(report.loudness.timeline.every((point) => point.momentaryLufs === null)).toBe(true)
  })
})

describe('clipping', () => {
  it('passes a sine that stays below full scale and one that only touches it', () => {
    expect(analyze(render(2, tone(69, 0.5))).clipping).toEqual({ count: 0, pass: true })
    expect(analyze(render(2, tone(69, 1))).clipping).toEqual({ count: 0, pass: true })
  })

  it('counts one clip per flat-topped half cycle per channel', () => {
    const clipped = render(1, (t) => Math.max(-1, Math.min(1, 2 * Math.sin(2 * Math.PI * 440 * t))))
    const report = analyze(clipped)

    // 440 cycles x 2 half cycles x 2 channels.
    expect(report.clipping).toEqual({ count: 1760, pass: false })
    expect(report.pass).toBe(false)
  })

  it('does not count a lone full-scale sample', () => {
    const pcm = new Float32Array(SAMPLE_RATE * CHANNELS)
    pcm[1000 * CHANNELS] = 1
    pcm[2000 * CHANNELS] = -1

    expect(analyze(pcm).clipping.count).toBe(0)
  })
})

describe('silence', () => {
  const voice = tone(69, 0.2)
  const gap = (gapSec: number): Float32Array =>
    render(6 + gapSec, (t) => (t < 3 || t >= 3 + gapSec ? voice(t) : 0))

  it('reports the silent interval and fails when it is longer than allowed', () => {
    const report = analyze(gap(8))

    expect(report.silence.intervals).toEqual([{ startSec: 3, endSec: 11, durationSec: 8 }])
    expect(report.silence.longestSec).toBe(8)
    expect(report.silence.pass).toBe(false)
  })

  it('passes when the longest gap is within the limit', () => {
    expect(analyze(gap(4)).silence.pass).toBe(true)
    expect(analyze(gap(8), { maxSilenceSec: 8 }).silence.pass).toBe(true)
  })

  it('does not report a gap shorter than one second', () => {
    expect(analyze(gap(0.5)).silence.intervals).toEqual([])
  })

  it('treats a trailing silence as an interval', () => {
    const report = analyze(render(12, (t) => (t < 6 ? tone(69, 0.2)(t) : 0)))

    expect(report.silence.intervals).toEqual([{ startSec: 6, endSec: 12, durationSec: 6 }])
    expect(report.silence.pass).toBe(false)
  })

  it('does not call a quiet but audible passage silent', () => {
    // -50 dBFS RMS is above the -60 dBFS threshold.
    const report = analyze(render(10, (t) => 0.0045 * Math.sin(2 * Math.PI * 440 * t)))

    expect(report.silence.intervals).toEqual([])
  })
})

describe('repetition period', () => {
  it('finds a 20 s loop and passes the 16 s minimum', () => {
    const report = analyze(longLoop())

    expect(report.repetition.periodSec).toBe(20)
    expect(report.repetition.correlation).toBeGreaterThan(0.8)
    expect(report.repetition.pass).toBe(true)
  })

  it('finds an 8 s loop and fails the 16 s minimum', () => {
    const report = analyze(shortLoop())

    expect(report.repetition.periodSec).toBe(8)
    expect(report.repetition.pass).toBe(false)
  })

  it('honours a different minimum', () => {
    expect(analyze(shortLoop(), { minPeriodSec: 8 }).repetition.pass).toBe(true)
  })

  it('finds no period in a single sustained note', () => {
    const report = analyze(render(60, tone(69, 0.2)))

    expect(report.repetition).toEqual({ periodSec: null, correlation: null, minSec: 16, pass: false })
  })

  it('finds no period in a clip too short to hold two minimum lags', () => {
    expect(analyze(loop(NOTES, 1, 3)).repetition.periodSec).toBeNull()
  })
})

describe('scene changes', () => {
  it('passes when the track swaps within five seconds after the scene is observed', () => {
    const [change] = analyze(sceneSwap(), { sceneTimesSec: [28] }).sceneChanges

    expect(change?.pass).toBe(true)
    expect(change?.swapAtSec).toBeGreaterThanOrEqual(28)
    expect(change?.swapAtSec).toBeLessThanOrEqual(33)
  })

  it('fails when the music keeps playing through the scene', () => {
    const report = analyze(sceneSwap(), { sceneTimesSec: [10, 45] })

    expect(report.sceneChanges.map((change) => change.pass)).toEqual([false, false])
    expect(report.sceneChanges.map((change) => change.swapAtSec)).toEqual([null, null])
  })

  it('fails when the swap came before the scene was observed', () => {
    expect(analyze(sceneSwap(), { sceneTimesSec: [36] }).sceneChanges[0]?.pass).toBe(false)
  })

  it('fails when the swap comes more than five seconds late', () => {
    expect(analyze(sceneSwap(), { sceneTimesSec: [20] }).sceneChanges[0]?.pass).toBe(false)
  })

  it('judges each scene time on its own', () => {
    const report = analyze(sceneSwap(), { sceneTimesSec: [28, 45] })

    expect(report.sceneChanges.map((change) => change.pass)).toEqual([true, false])
    expect(report.pass).toBe(false)
  })
})

describe('scene times the recording cannot judge', () => {
  it('fails with a reason when too little chroma follows the scene time', () => {
    const [late] = analyze(sceneSwap(), { sceneTimesSec: [58] }).sceneChanges

    expect(late?.pass).toBe(false)
    expect(late?.swapAtSec).toBeNull()
    expect(late?.unverifiable).toContain('follow')
  })

  it('fails with a reason when too little chroma precedes the scene time', () => {
    const [early] = analyze(sceneSwap(), { sceneTimesSec: [1] }).sceneChanges

    expect(early?.pass).toBe(false)
    expect(early?.unverifiable).toContain('precede')
  })

  it('does not call a judgeable no-swap unverifiable', () => {
    expect(analyze(sceneSwap(), { sceneTimesSec: [10] }).sceneChanges[0]?.unverifiable).toBeNull()
  })

  it('reports a recording too short for any comparison', () => {
    expect(analyze(render(2, tone(69, 0.2)), { sceneTimesSec: [0] }).sceneChanges[0]?.unverifiable).toContain('too short')
  })
})

describe('streaming', () => {
  it('gives the same report however the input is chunked', () => {
    const pcm = sceneSwap()
    const options = { sceneTimesSec: [28] }
    const whole = analyze(pcm, options)
    const analyzer = createAnalyzer(options)
    const chunkSamples = 7777 * CHANNELS
    for (let offset = 0; offset < pcm.length; offset += chunkSamples) {
      analyzer.push(pcm.subarray(offset, offset + chunkSamples))
    }

    expect(analyzer.finish()).toEqual(whole)
  })
})

describe('whole report', () => {
  it('passes every verdict for a clean looping track', () => {
    const report = analyze(longLoop())

    expect(report.pass).toBe(true)
  })

  it('fails as a whole when any single verdict fails', () => {
    expect(analyze(shortLoop()).pass).toBe(false)
  })
})

describe('arguments', () => {
  it('parses the file and every option', () => {
    expect(parseArguments(['rec.webm', '--scenes', '1.5,30', '--min-period', '16', '--max-silence', '3'])).toEqual({
      path: 'rec.webm',
      options: { sceneTimesSec: [1.5, 30], minPeriodSec: 16, maxSilenceSec: 3 },
    })
    expect(parseArguments(['rec.webm'])).toEqual({ path: 'rec.webm', options: { sceneTimesSec: [] } })
    expect(parseArguments(['rec.webm', '--scenes', '30', '--scene-tracks', 'day,night'])).toEqual({
      path: 'rec.webm',
      options: { sceneTimesSec: [30], sceneTracks: ['day', 'night'] },
    })
  })

  it.each([
    [[], 'usage'],
    [['a.webm', 'b.webm'], 'unexpected argument b.webm'],
    [['a.webm', '--scenes', '1,x'], '--scenes needs a non-negative number'],
    [['a.webm', '--scenes'], '--scenes needs a non-negative number'],
    [['a.webm', '--min-period', '-1'], '--min-period needs a non-negative number'],
    [['a.webm', '--bogus'], 'unexpected argument --bogus'],
    [['a.webm', '--scene-tracks', 'day'], '--scene-tracks needs --scenes'],
    [['a.webm', '--scenes', '30', '--scene-tracks', 'day'], '--scene-tracks needs --scenes'],
    [['a.webm', '--scenes', '30', '--scene-tracks', 'day,../x'], '--scene-tracks needs track names'],
    [['a.webm', '--scenes', '30', '--scene-tracks', 'day,day'], 'must change the track'],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArguments(argv)).toThrow(message)
  })
})

describe('decoding a WebM/Opus recording through ffmpeg', () => {
  let directory = ''

  const encodeWebm = async (name: string, pcm: Float32Array): Promise<string> => {
    const raw = join(directory, `${name}.f32`)
    const output = join(directory, `${name}.webm`)
    await writeFile(raw, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength))
    const result = spawnSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'f32le', '-ar', String(SAMPLE_RATE), '-ac', String(CHANNELS), '-i', raw,
      '-c:a', 'libopus', '-b:a', '128k', output,
    ])
    if (result.status !== 0) {
      throw new Error(`ffmpeg could not encode ${output}: ${result.stderr.toString()}`)
    }
    return output
  }

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'mc-audio-analyze-'))
  })

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  it('analyzes the decoded recording', async () => {
    const webm = await encodeWebm('sine', render(12, (t) => 0.1 * Math.sin(2 * Math.PI * 997 * t)))
    const report = await analyzeFile(webm, { sceneTimesSec: [] })

    expect(report.durationSec).toBeGreaterThan(11.9)
    expect(report.durationSec).toBeLessThan(12.2)
    expect(report.loudness.integratedLufs).toBeGreaterThan(-20.5)
    expect(report.loudness.integratedLufs).toBeLessThan(-19.5)
    expect(report.clipping.pass).toBe(true)
  })

  it('rejects a file ffmpeg cannot decode', async () => {
    const garbage = join(directory, 'garbage.webm')
    await writeFile(garbage, 'not audio')

    await expect(analyzeFile(garbage)).rejects.toThrow('ffmpeg exited with status')
  })

  describe('scene changes against the bundled tracks', () => {
    const bundled = (path: string): Float32Array => {
      const result = spawnSync(
        'ffmpeg',
        ['-v', 'error', '-i', fileURLToPath(new URL(`../audio/${path}.ogg`, import.meta.url)), '-f', 'f32le', '-ac', '1', '-ar', String(SAMPLE_RATE), 'pipe:1'],
        { maxBuffer: 64 * 1024 * 1024 },
      )
      if (result.status !== 0) {
        throw new Error(`ffmpeg could not decode ${path}: ${result.stderr.toString()}`)
      }
      return new Float32Array(new Uint8Array(result.stdout).buffer)
    }
    let day: Float32Array = new Float32Array(0)
    let night: Float32Array = new Float32Array(0)
    let rain: Float32Array = new Float32Array(0)
    let swapped = ''
    let kept = ''

    const at = (track: Float32Array, frame: number): number => track[frame % track.length] ?? 0

    /**
     * 30 s under rain at its cue gain. Day music crossfades into `next` over the
     * game's 2 s, starting at 16 s.
     */
    const underRain = (next: Float32Array): Float32Array =>
      render(30, (timeSec) => {
        const frame = Math.round(timeSec * SAMPLE_RATE)
        const mix = Math.min(1, Math.max(0, (timeSec - 16) / 2))
        return (1 - mix) * at(day, frame) + mix * at(next, frame) + 0.16 * at(rain, frame)
      })

    beforeAll(async () => {
      day = bundled('music/day')
      night = bundled('music/night')
      rain = bundled('effects/generated/rainAmbient')
      swapped = await encodeWebm('swapped', underRain(night))
      kept = await encodeWebm('kept', underRain(day))
    })

    const judge = async (webm: string, sceneTimeSec: number, sceneTracks: ReadonlyArray<string>) => {
      const report = await analyzeFile(webm, { sceneTimesSec: [sceneTimeSec], sceneTracks })
      return report.sceneChanges[0]
    }

    it('passes a swap that starts just inside five seconds', async () => {
      expect((await judge(swapped, 11.5, ['day', 'night']))?.pass).toBe(true)
    })

    it('passes the expected swap', async () => {
      const change = await judge(swapped, 15, ['day', 'night'])

      expect(change?.pass).toBe(true)
      expect(change?.trackMatch?.before).toBeGreaterThan(0.9)
      expect(change?.trackMatch?.after).toBeGreaterThan(0.9)
    })

    // The match window before 15 s is 12 to 15 s; 13.45 s puts the gap in its middle.
    it.each([14.25, 13.45].flatMap((restartSec) => [0, 0.05, 0.1, 0.15].map((gapSec) => [restartSec, gapSec] as const)))(
      'passes the expected swap when the first track restarts at %f s after a %f s gap', async (restartSec, gapSec) => {
      const frameAt = (timeSec: number): number => Math.round(timeSec * SAMPLE_RATE)
      const webm = await encodeWebm(`restart-${String(restartSec)}-${String(gapSec)}`, render(30, (timeSec) => {
        const mix = Math.min(1, Math.max(0, (timeSec - 15) / 2))
        const first = timeSec < restartSec
          ? at(day, day.length - (frameAt(restartSec) - frameAt(timeSec)))
          : timeSec < restartSec + gapSec ? 0 : at(day, frameAt(timeSec - restartSec - gapSec))
        return (1 - mix) * first + mix * at(night, frameAt(timeSec))
      }))
      const change = await judge(webm, 15, ['day', 'night'])

      expect(change?.pass).toBe(true)
      expect(change?.trackMatch?.before).toBeGreaterThan(0.9)
      expect((await judge(webm, 15, ['night', 'day']))?.pass).toBe(false)
    })

    // The window before 15 s starts at 12 s: these leave 10 ms of it before the gap, or 30 ms after.
    it.each([['night', 12.01], ['creative', 14.87]])(
      'passes the expected swap when %s restarts at %f s, leaving a sliver at one edge', async (name, restartSec) => {
        const first = bundled(`music/${name}`)
        const frameAt = (timeSec: number): number => Math.round(timeSec * SAMPLE_RATE)
        const webm = await encodeWebm(`sliver-${name}`, render(30, (timeSec) => {
          const mix = Math.min(1, Math.max(0, (timeSec - 15) / 2))
          const playing = timeSec < restartSec
            ? at(first, first.length - (frameAt(restartSec) - frameAt(timeSec)))
            : timeSec < restartSec + 0.1 ? 0 : at(first, frameAt(timeSec - restartSec - 0.1))
          // The reported level: a mono mix at 0.8 loses 3 dB in the upmix to stereo.
          return 0.8 * Math.SQRT1_2 * ((1 - mix) * playing + mix * at(day, frameAt(timeSec)))
        }))

        const change = await judge(webm, 15, [name, 'day'])
        expect(change?.trackMatch?.before).toBeGreaterThan(0.8)
        expect(change?.pass).toBe(true)
      })

    it.each([
      ['resumes 50 ms into the track', 'day', 0.05],
      ['resumes as another track', 'night', 0],
    ])('does not match the window when the restart %s', async (_, resumed, skipSec) => {
      const restartSec = 13.45
      const frameAt = (timeSec: number): number => Math.round(timeSec * SAMPLE_RATE)
      const next = resumed === 'day' ? day : night
      const webm = await encodeWebm(`broken-restart-${resumed}`, render(30, (timeSec) => {
        const mix = Math.min(1, Math.max(0, (timeSec - 15) / 2))
        const first = timeSec < restartSec
          ? at(day, day.length - (frameAt(restartSec) - frameAt(timeSec)))
          : timeSec < restartSec + 0.1 ? 0 : at(next, frameAt(timeSec - restartSec - 0.1 + skipSec))
        return (1 - mix) * first + mix * at(night, frameAt(timeSec))
      }))
      const change = await judge(webm, 15, ['day', 'night'])

      expect(change?.trackMatch?.before).toBeLessThan(0.8)
      expect(change?.pass).toBe(false)
    })

    it('does not judge a window that gaps leave less than 2 s of', async () => {
      const webm = await encodeWebm('choppy', render(30, (timeSec) =>
        timeSec % 0.2 < 0.1 ? 0 : at(day, Math.round(timeSec * SAMPLE_RATE))))
      const change = await judge(webm, 15, ['day', 'night'])

      expect(change?.trackMatch?.before).toBe(0)
      expect(change?.pass).toBe(false)
    })

    const names = ['cave', 'combat', 'creative', 'day', 'end', 'nether', 'night', 'title', 'underwater']
    const pairs = names.flatMap((playing) =>
      names.filter((expected) => expected !== playing).map((expected) => [playing, expected] as const))

    it.each(pairs)('does not take %s, restarting inside the window, for %s', (playing, expected) => {
      const track = bundled(`music/${playing}`)
      const other = bundled(`music/${expected}`)
      // Both match windows (0 to 3 s and 8 to 11 s) hold a 0.1 s restart gap in their middle.
      const analyzer = createAnalyzer({ sceneTimesSec: [3], expectedTracks: [other, other] })
      analyzer.push(render(11, (timeSec) => {
        const sinceRestart = (timeSec % 8) - 1.45
        if (sinceRestart >= 0 && sinceRestart < 0.1) {
          return 0
        }
        const frame = Math.round((sinceRestart < 0 ? sinceRestart : sinceRestart - 0.1) * SAMPLE_RATE)
        return at(track, frame < 0 ? track.length + frame : frame)
      }))
      const match = analyzer.finish().sceneChanges[0]?.trackMatch

      expect(match?.before).toBeGreaterThan(0)
      expect(match?.before).toBeLessThan(0.8)
      expect(match?.after).toBeLessThan(0.8)
    })

    it('fails the reverse tracks', async () => {
      expect((await judge(swapped, 15, ['night', 'day']))?.pass).toBe(false)
    })

    it('fails a recording that never switches, in either direction', async () => {
      expect((await judge(kept, 15, ['day', 'night']))?.pass).toBe(false)
      expect((await judge(kept, 15, ['night', 'day']))?.pass).toBe(false)
    })

    it('fails a swap that comes more than five seconds late', async () => {
      expect((await judge(swapped, 10, ['day', 'night']))?.pass).toBe(false)
    })

    it('fails a swap that was over before the scene was observed', async () => {
      expect((await judge(swapped, 20, ['day', 'night']))?.pass).toBe(false)
    })

    it.each([1, 28])('says why it cannot judge a scene time at %i s, too close to an end', async (sceneTimeSec) => {
      const change = await judge(swapped, sceneTimeSec, ['day', 'night'])

      expect(change?.pass).toBe(false)
      expect(change?.unverifiable).toContain('does not cover')
    })

    it('rejects a track the package does not ship', async () => {
      await expect(judge(swapped, 15, ['day', 'dusk'])).rejects.toThrow('dusk.ogg')
    })
  })

  it('rejects a path that does not exist', async () => {
    await expect(analyzeFile(join(directory, 'missing.webm'))).rejects.toThrow('ffmpeg exited with status')
  })
})
