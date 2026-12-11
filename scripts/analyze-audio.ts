#!/usr/bin/env node
/* oxlint-disable no-console -- the JSON report on stdout is this CLI's output. */
/**
 * Decode a recording (WebM/Opus or anything ffmpeg reads) and print the analysis
 * report as JSON.
 *
 *   mc-audio-analyze <file> [--scenes 12.5,310] [--min-period 16] [--max-silence 5]
 *
 * Exit status is 0 whenever the analysis ran; the verdicts are the `pass` fields
 * of the report. A decode failure or bad arguments exit with status 1.
 */
import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import {
  type AnalysisOptions,
  type AnalysisReport,
  CHANNELS,
  createAnalyzer,
  SAMPLE_RATE,
} from './audio-analysis.js'

const BYTES_PER_FRAME = CHANNELS * Float32Array.BYTES_PER_ELEMENT

export const analyzeFile = (path: string, options: AnalysisOptions = {}): Promise<AnalysisReport> =>
  new Promise((resolve, reject) => {
    const analyzer = createAnalyzer(options)
    const ffmpeg = spawn(
      'ffmpeg',
      ['-v', 'error', '-nostdin', '-i', path, '-vn', '-map', '0:a:0', '-f', 'f32le', '-ac', String(CHANNELS), '-ar', String(SAMPLE_RATE), 'pipe:1'],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    )
    let carry = Buffer.alloc(0)
    let decodedBytes = 0
    const stderr: Array<Buffer> = []
    ffmpeg.stdout.on('data', (chunk: Buffer) => {
      const buffer = Buffer.concat([carry, chunk])
      const whole = buffer.length - (buffer.length % BYTES_PER_FRAME)
      carry = buffer.subarray(whole)
      decodedBytes += whole
      // Copy into a fresh, aligned buffer: a Buffer slice may start at an odd byte offset.
      const aligned = new Uint8Array(buffer.subarray(0, whole))
      analyzer.push(new Float32Array(aligned.buffer, 0, whole / Float32Array.BYTES_PER_ELEMENT))
    })
    ffmpeg.stderr.on('data', (chunk: Buffer) => stderr.push(chunk))
    ffmpeg.on('error', (error) => reject(new Error(`could not run ffmpeg: ${error.message}`)))
    ffmpeg.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg exited with status ${String(code)}: ${Buffer.concat(stderr).toString('utf8').trim()}`))
      } else if (decodedBytes === 0) {
        reject(new Error(`ffmpeg decoded no audio from ${path}`))
      } else {
        resolve(analyzer.finish())
      }
    })
  })

const parseNumber = (flag: string, text: string | undefined): number => {
  const value = Number(text)
  if (text === undefined || text.trim() === '' || !Number.isFinite(value) || value < 0) {
    throw new Error(`${flag} needs a non-negative number, got ${text ?? 'nothing'}`)
  }
  return value
}

const FLAGS: ReadonlySet<string> = new Set(['--scenes', '--min-period', '--max-silence'])

export const parseArguments = (argv: ReadonlyArray<string>): { readonly path: string; readonly options: AnalysisOptions } => {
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
    throw new Error('usage: mc-audio-analyze <file> [--scenes t1,t2,...] [--min-period sec] [--max-silence sec]')
  }
  const scenes = flags.has('--scenes') ? (flags.get('--scenes') ?? '').split(',').map((entry) => parseNumber('--scenes', entry)) : []
  return {
    path,
    options: {
      sceneTimesSec: scenes,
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
