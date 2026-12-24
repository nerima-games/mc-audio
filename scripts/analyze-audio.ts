#!/usr/bin/env node
/* oxlint-disable no-console -- the JSON report on stdout is this CLI's output. */
/**
 * Decode a recording (WebM/Opus or anything ffmpeg reads) and print the analysis
 * report as JSON.
 *
 *   mc-audio-analyze <file> [--scenes 12.5,310] [--scene-tracks day,night,day]
 *                    [--min-period 16] [--max-silence 5]
 *
 * Exit status is 0 whenever the analysis ran; the verdicts are the `pass` fields
 * of the report. A decode failure or bad arguments exit with status 1.
 */
import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import {
  type AnalysisOptions,
  type AnalysisReport,
  CHANNELS,
  createAnalyzer,
  SAMPLE_RATE,
} from './audio-analysis.js'

/** Decode the first audio stream to 48 kHz float PCM, handing over whole frames. */
const decode = (path: string, channels: number, onFrames: (samples: Float32Array) => void): Promise<void> =>
  new Promise((resolve, reject) => {
    const bytesPerFrame = channels * Float32Array.BYTES_PER_ELEMENT
    const ffmpeg = spawn(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-i', path, '-vn', '-map', '0:a:0', '-f', 'f32le', '-ac', String(channels), '-ar', String(SAMPLE_RATE), 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let carry = Buffer.alloc(0)
    let decodedBytes = 0
    const stderr: Array<Buffer> = []
    ffmpeg.stdout.on('data', (chunk: Buffer) => {
      const buffer = Buffer.concat([carry, chunk])
      const whole = buffer.length - (buffer.length % bytesPerFrame)
      carry = buffer.subarray(whole)
      decodedBytes += whole
      // Copy into a fresh, aligned buffer: a Buffer slice may start at an odd byte offset.
      const aligned = new Uint8Array(buffer.subarray(0, whole))
      onFrames(new Float32Array(aligned.buffer, 0, whole / Float32Array.BYTES_PER_ELEMENT))
    })
    ffmpeg.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    ffmpeg.on('error', (error) => reject(new Error(`could not run ffmpeg: ${error.message}`)))
    ffmpeg.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg exited with status ${String(code)}: ${Buffer.concat(stderr).toString('utf8').trim()}`))
      } else if (decodedBytes === 0) {
        reject(new Error(`ffmpeg decoded no audio from ${path}`))
      } else {
        resolve()
      }
    })
  })

const decodeTrack = async (name: string): Promise<Float32Array> => {
  const path = createRequire(import.meta.url).resolve(`@nerima-games/mc-audio/audio/music/${name}.ogg`)
  const chunks: Array<Float32Array> = []
  await decode(path, 1, (samples) => chunks.push(samples))
  const track = new Float32Array(chunks.reduce((length, chunk) => length + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    track.set(chunk, offset)
    offset += chunk.length
  }
  return track
}

const bundledTracks = new Map<string, Promise<Float32Array>>()

/** A music track shipped with this package, as mono PCM, decoded once. */
const bundledTrack = (name: string): Promise<Float32Array> => {
  const known = bundledTracks.get(name)
  if (known !== undefined) {
    return known
  }
  const track = decodeTrack(name)
  bundledTracks.set(name, track)
  return track
}

export type FileOptions = AnalysisOptions & {
  /** Bundled track names: the one playing first, then the one after each scene time. */
  readonly sceneTracks?: ReadonlyArray<string>
}

export const analyzeFile = async (path: string, options: FileOptions = {}): Promise<AnalysisReport> => {
  const { sceneTracks, ...analysis } = options
  const names = [...new Set(sceneTracks)]
  const tracks = new Map(await Promise.all(names.map(async (name) => [name, await bundledTrack(name)] as const)))
  const analyzer = createAnalyzer(
    sceneTracks === undefined
      ? analysis
      : { ...analysis, expectedTracks: sceneTracks.map((name) => tracks.get(name) ?? new Float32Array(0)) },
  )
  await decode(path, CHANNELS, analyzer.push)
  return analyzer.finish()
}

const parseNumber = (flag: string, text: string | undefined): number => {
  const value = Number(text)
  if (text === undefined || text.trim() === '' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${flag} needs a non-negative number, got ${text ?? 'nothing'}`)
  }
  return value
}

const FLAGS: ReadonlySet<string> = new Set(['--scenes', '--scene-tracks', '--min-period', '--max-silence'])

const parseTracks = (text: string | undefined, scenes: number): ReadonlyArray<string> => {
  const names = (text ?? '').split(',')
  if (!names.every((name) => /^[a-z]+$/u.test(name))) {
    throw new Error(`--scene-tracks needs track names, got ${text ?? 'nothing'}`)
  }
  if (scenes === 0 || names.length !== scenes + 1) {
    throw new Error('--scene-tracks needs --scenes and one more name than it has times')
  }
  if (names.some((name, index) => name === names[index + 1])) {
    throw new Error('--scene-tracks must change the track at every scene time')
  }
  return names
}

export const parseArguments = (argv: ReadonlyArray<string>): { readonly path: string; readonly options: FileOptions } => {
  const positional: Array<string> = []
  const flags = new Map<string, string | undefined>()
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? ''
    if (!argument.startsWith('--')) {
      positional.push(argument)
    } else if (FLAGS.has(argument)) {
      index += 1
      flags.set(argument, argv[index])
    } else {
      throw new Error(`unexpected argument ${argument}`)
    }
  }
  const [path, extra] = positional
  if (extra !== undefined) {
    throw new Error(`unexpected argument ${extra}`)
  }
  if (path === undefined) {
    throw new Error('usage: mc-audio-analyze <file> [--scenes t1,t2,...] [--scene-tracks first,t1,...] [--min-period sec] [--max-silence sec]')
  }
  const scenes = flags.has('--scenes') ? (flags.get('--scenes') ?? '').split(',').map((entry) => parseNumber('--scenes', entry)) : []
  return {
    path,
    options: {
      sceneTimesSec: scenes,
      ...(flags.has('--scene-tracks') ? { sceneTracks: parseTracks(flags.get('--scene-tracks'), scenes.length) } : {}),
      ...(flags.has('--min-period') ? { minPeriodSec: parseNumber('--min-period', flags.get('--min-period')) } : {}),
      ...(flags.has('--max-silence') ? { maxSilenceSec: parseNumber('--max-silence', flags.get('--max-silence')) } : {}),
    },
  }
}

const isMain = (): boolean => {
  const entry = process.argv[1]
  return entry !== undefined && pathToFileURL(realpathSync(entry)).href === import.meta.url
}

if (isMain()) {
  try {
    const { path, options } = parseArguments(process.argv.slice(2))
    console.log(JSON.stringify(await analyzeFile(path, options), null, 2))
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
