/**
 * Streaming recording analysis: loudness (ITU-R BS.1770-4 / EBU R128), clipping,
 * silence, chroma repetition period and scene-change track swaps.
 *
 * The analyzer consumes interleaved 48 kHz stereo float PCM in arbitrary chunks
 * so a 30 minute recording never has to sit in memory. Decoding lives in
 * `analyze-audio.ts`; this module is pure and is tested with synthesized signals.
 */

export const SAMPLE_RATE = 48_000
export const CHANNELS = 2

/** Loudness and silence are measured on 100 ms blocks (BS.1770 gating hop). */
const BLOCK_FRAMES = SAMPLE_RATE / 10
const BLOCKS_PER_SECOND = 10
/** A 400 ms momentary window is 4 blocks; a 3 s short-term window is 30. */
const MOMENTARY_BLOCKS = 4
const SHORT_TERM_BLOCKS = 30
const ABSOLUTE_GATE_LUFS = -70
const RELATIVE_GATE_LU = 10
const LUFS_OFFSET = -0.691

/** Samples at or beyond this magnitude count as being at full scale. */
const CLIP_LEVEL = 0.999
/** A single full-scale peak (a sine at 0 dBFS) is not clipping; a flat top is. */
const CLIP_MIN_RUN = 3

const SILENCE_THRESHOLD_DBFS = -60
const SILENCE_REPORT_MIN_SEC = 1

const FRAME_SIZE = 16_384
const FRAME_HOP = 12_000
const CHROMA_HOP_SEC = FRAME_HOP / SAMPLE_RATE
const CHROMA_MIN_HZ = 110
const CHROMA_MAX_HZ = 4000
const PITCH_CLASSES = 12
const MIN_PERIOD_SEC = 2
const MAX_PERIOD_SEC = 120
/** Normalized chroma autocorrelation a lag must reach to count as a repeat. */
const PERIOD_PEAK_MIN = 0.5

/** Half-width of each side of the chroma novelty comparison. */
const NOVELTY_HALF_WINDOW_FRAMES = 12
const NOVELTY_PEAK_MIN = 0.25
/** The product rule: the track swap starts within this long after the scene is observed. */
export const SCENE_SWAP_WINDOW_SEC = 5

/** Track matching averages this many samples into one (48 kHz to 8 kHz). */
const MATCH_DECIMATION = 6
const MATCH_WINDOW_SEC = 3
/**
 * The game restarts a finished track after a short gap, which a looped copy of
 * the track does not have. Digital silence this long is cut out of a match
 * window and the rest is joined, which restores the looped order. What is left
 * is judged if it is at least `MATCH_MIN_SEC`; shorter windows also match the
 * wrong track.
 */
const MATCH_GAP_SEC = 0.02
const MATCH_MIN_SEC = 2
/**
 * Music below the silence threshold next to the gap is cut with it, 2.3 to
 * 4.2 ms in Opus recordings of the day track. Where a window has one joint, the
 * reference may skip up to this much there.
 */
const MATCH_SEAM_MAX_SEC = 0.01
/**
 * A side of the joint shorter than this is dropped: a few samples do not
 * correlate at all, and up to 0.1 s of the right track can score under
 * `TRACK_MATCH_MIN` after Opus coding.
 */
const MATCH_SIDE_MIN_SEC = 0.25
/** Smallest transform the track is matched in, block by block. */
const MATCH_FFT_SIZE = 2 ** 16
/**
 * The game crossfades tracks over 2 s. A swap starting 4.5 s after the scene
 * time still reaches `TRACK_MATCH_MIN` in the match window and one starting
 * 4.75 s after it may not, which is the effective limit under
 * `SCENE_SWAP_WINDOW_SEC`.
 */
const MATCH_AFTER_START_SEC = SCENE_SWAP_WINDOW_SEC
/** Normalized cross-correlation a window must reach to count as playing a track. */
const TRACK_MATCH_MIN = 0.8

export type AnalysisOptions = {
  /** Times (seconds) at which `audio.scene` was observed. */
  readonly sceneTimesSec?: ReadonlyArray<number>
  /**
   * Mono 48 kHz PCM of the track expected before the first scene time, then of
   * the one expected after each scene time. When present, a scene change is
   * judged by these tracks instead of by chroma novelty.
   */
  readonly expectedTracks?: ReadonlyArray<Float32Array>
  /** The first chroma autocorrelation peak must be at least this far from zero lag. */
  readonly minPeriodSec?: number
  /** The longest tolerated run below the silence threshold. */
  readonly maxSilenceSec?: number
}

export type LoudnessPoint = {
  readonly timeSec: number
  readonly momentaryLufs: number | null
  readonly shortTermLufs: number | null
}

export type SilenceInterval = {
  readonly startSec: number
  readonly endSec: number
  readonly durationSec: number
}

export type SceneChange = {
  readonly sceneTimeSec: number
  /** Time of the chroma novelty peak inside the swap window, or null when none qualifies. */
  readonly swapAtSec: number | null
  readonly pass: boolean
  /**
   * Why a failing verdict is not evidence of "no swap": the recording does not
   * hold enough chroma around the scene time to see one. `pass` stays false.
   */
  readonly unverifiable: string | null
  /** Present when expected tracks were given; `pass` is then decided by these scores. */
  readonly trackMatch?: TrackMatch
}

/** Correlation of the recording with the expected track on each side of a scene time. */
export type TrackMatch = {
  readonly before: number | null
  readonly after: number | null
  readonly min: number
}

export type AnalysisReport = {
  readonly durationSec: number
  readonly loudness: {
    readonly integratedLufs: number | null
    readonly timeline: ReadonlyArray<LoudnessPoint>
  }
  readonly clipping: { readonly count: number; readonly pass: boolean }
  readonly silence: {
    readonly thresholdDbfs: number
    readonly intervals: ReadonlyArray<SilenceInterval>
    readonly longestSec: number
    readonly maxSec: number
    readonly pass: boolean
  }
  readonly repetition: {
    readonly periodSec: number | null
    readonly correlation: number | null
    readonly minSec: number
    readonly pass: boolean
  }
  readonly sceneChanges: ReadonlyArray<SceneChange>
  readonly pass: boolean
}

export type Analyzer = {
  /** Interleaved stereo samples; a chunk must hold whole frames (a multiple of two samples). */
  readonly push: (samples: Float32Array) => void
  readonly finish: () => AnalysisReport
}

type Biquad = { readonly b: readonly [number, number, number]; readonly a: readonly [number, number] }

// BS.1770-4 K-weighting at 48 kHz: a high shelf followed by a high pass.
const K_SHELF: Biquad = {
  b: [1.53512485958697, -2.69169618940638, 1.19839281085285],
  a: [-1.69065929318241, 0.73248077421585],
}
const K_HIGH_PASS: Biquad = {
  b: [1, -2, 1],
  a: [-1.99004745483398, 0.99007225036621],
}

type BiquadState = { z1: number; z2: number }

const stepBiquad = (filter: Biquad, state: BiquadState, input: number): number => {
  const output = filter.b[0] * input + state.z1
  state.z1 = filter.b[1] * input - filter.a[0] * output + state.z2
  state.z2 = filter.b[2] * input - filter.a[1] * output
  return output
}

const toLufs = (meanSquare: number): number | null =>
  meanSquare > 0 ? LUFS_OFFSET + 10 * Math.log10(meanSquare) : null

const mean = (values: ReadonlyArray<number>, from: number, to: number): number => {
  let sum = 0
  for (let index = from; index < to; index += 1) {
    sum += values[index] ?? 0
  }
  return sum / (to - from)
}

const round = (value: number, digits: number): number => {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}

const roundOrNull = (value: number | null, digits: number): number | null =>
  value === null ? null : round(value, digits)

type FftPlan = {
  /** Index pairs that the bit-reversal permutation exchanges. */
  readonly swaps: Int32Array
  /** Twiddles of the stage with `half` butterflies, from index `half - 1`. */
  readonly cos: Float64Array
  readonly sin: Float64Array
}

const fftPlans = new Map<number, FftPlan>()

const fftPlan = (size: number): FftPlan => {
  const known = fftPlans.get(size)
  if (known !== undefined) {
    return known
  }
  const swaps: Array<number> = []
  // `reversed` follows `index` with its bits mirrored, advanced by a reversed
  // increment (no bitwise operators).
  for (let index = 1, reversed = 0; index < size; index += 1) {
    let bit = size / 2
    while (reversed >= bit) {
      reversed -= bit
      bit /= 2
    }
    reversed += bit
    if (index < reversed) {
      swaps.push(index, reversed)
    }
  }
  const cos = new Float64Array(size - 1)
  const sin = new Float64Array(size - 1)
  for (let half = 1; half < size; half *= 2) {
    const stride = size / (2 * half)
    for (let offset = 0; offset < half; offset += 1) {
      cos[half - 1 + offset] = Math.cos((2 * Math.PI * offset * stride) / size)
      sin[half - 1 + offset] = -Math.sin((2 * Math.PI * offset * stride) / size)
    }
  }
  const plan = { swaps: Int32Array.from(swaps), cos, sin }
  fftPlans.set(size, plan)
  return plan
}

/** In-place radix-2 FFT over parallel real and imaginary arrays. */
const fft = (re: Float64Array, im: Float64Array): void => {
  const size = re.length
  const { swaps, cos, sin } = fftPlan(size)
  for (let pair = 0; pair < swaps.length; pair += 2) {
    const first = swaps[pair] ?? 0
    const second = swaps[pair + 1] ?? 0
    const realTemp = re[first] ?? 0
    re[first] = re[second] ?? 0
    re[second] = realTemp
    const imagTemp = im[first] ?? 0
    im[first] = im[second] ?? 0
    im[second] = imagTemp
  }
  for (let half = 1; half < size; half *= 2) {
    for (let start = 0; start < size; start += 2 * half) {
      for (let offset = 0; offset < half; offset += 1) {
        const twiddleCos = cos[half - 1 + offset] ?? 0
        const twiddleSin = sin[half - 1 + offset] ?? 0
        const upper = start + offset
        const lower = upper + half
        const lowerRe = re[lower] ?? 0
        const lowerIm = im[lower] ?? 0
        const productRe = lowerRe * twiddleCos - lowerIm * twiddleSin
        const productIm = lowerRe * twiddleSin + lowerIm * twiddleCos
        const upperRe = re[upper] ?? 0
        const upperIm = im[upper] ?? 0
        re[lower] = upperRe - productRe
        im[lower] = upperIm - productIm
        re[upper] = upperRe + productRe
        im[upper] = upperIm + productIm
      }
    }
  }
}

const dot = (left: Float64Array, right: Float64Array): number => {
  let sum = 0
  for (let index = 0; index < left.length; index += 1) {
    sum += (left[index] ?? 0) * (right[index] ?? 0)
  }
  return sum
}

const cosineDistance = (left: Float64Array, right: Float64Array): number => {
  const leftNorm = Math.sqrt(dot(left, left))
  const rightNorm = Math.sqrt(dot(right, right))
  if (leftNorm === 0 || rightNorm === 0) {
    return leftNorm === rightNorm ? 0 : 1
  }
  return 1 - dot(left, right) / (leftNorm * rightNorm)
}

const meanVector = (vectors: ReadonlyArray<Float64Array>, from: number, to: number): Float64Array => {
  const result = new Float64Array(PITCH_CLASSES)
  for (let index = from; index < to; index += 1) {
    const vector = vectors[index]
    if (vector !== undefined) {
      for (let pitchClass = 0; pitchClass < PITCH_CLASSES; pitchClass += 1) {
        result[pitchClass] = (result[pitchClass] ?? 0) + (vector[pitchClass] ?? 0) / (to - from)
      }
    }
  }
  return result
}

/**
 * Chroma autocorrelation: subtract the mean chroma so a static spectrum does not
 * correlate with itself at every lag, then normalize by the zero-lag energy.
 * Returns the first local maximum at or beyond `MIN_PERIOD_SEC` that reaches
 * `PERIOD_PEAK_MIN`.
 */
const firstChromaPeriod = (
  chroma: ReadonlyArray<Float64Array>,
): { readonly periodSec: number; readonly correlation: number } | null => {
  const frames = chroma.length
  const maxLag = Math.min(Math.floor(MAX_PERIOD_SEC / CHROMA_HOP_SEC), Math.floor(frames / 2))
  const minLag = Math.ceil(MIN_PERIOD_SEC / CHROMA_HOP_SEC)
  if (maxLag <= minLag) {
    return null
  }
  const centroid = meanVector(chroma, 0, frames)
  const centered = chroma.map((vector) => vector.map((value, pitchClass) => value - (centroid[pitchClass] ?? 0)))
  let energy = 0
  for (const vector of centered) {
    energy += dot(vector, vector)
  }
  if (energy < 1e-9) {
    return null
  }
  const zeroLag = energy / frames
  const correlationAt = (lag: number): number => {
    let sum = 0
    for (let index = 0; index + lag < frames; index += 1) {
      const left = centered[index]
      const right = centered[index + lag]
      if (left !== undefined && right !== undefined) {
        sum += dot(left, right)
      }
    }
    return sum / (frames - lag) / zeroLag
  }
  let previous = correlationAt(minLag - 1)
  let current = correlationAt(minLag)
  for (let lag = minLag; lag < maxLag; lag += 1) {
    const next = correlationAt(lag + 1)
    if (current > previous && current >= next && current >= PERIOD_PEAK_MIN) {
      return { periodSec: lag * CHROMA_HOP_SEC, correlation: current }
    }
    previous = current
    current = next
  }
  return null
}

/** Cosine distance between the mean chroma of the 3 s before and after each frame. */
const chromaNovelty = (chroma: ReadonlyArray<Float64Array>): ReadonlyArray<number | null> =>
  chroma.map((_, index) =>
    index < NOVELTY_HALF_WINDOW_FRAMES || index + NOVELTY_HALF_WINDOW_FRAMES > chroma.length
      ? null
      : cosineDistance(
          meanVector(chroma, index - NOVELTY_HALF_WINDOW_FRAMES, index),
          meanVector(chroma, index, index + NOVELTY_HALF_WINDOW_FRAMES),
        ),
  )

const noveltyPeakTimes = (novelty: ReadonlyArray<number | null>, frameTimeSec: (index: number) => number): ReadonlyArray<number> => {
  const peaks: Array<number> = []
  for (let index = 1; index < novelty.length - 1; index += 1) {
    const left = novelty[index - 1]
    const here = novelty[index]
    const right = novelty[index + 1]
    if (
      typeof left === 'number' &&
      typeof here === 'number' &&
      typeof right === 'number' &&
      here >= NOVELTY_PEAK_MIN &&
      here > left &&
      here >= right
    ) {
      peaks.push(frameTimeSec(index))
    }
  }
  return peaks
}

const decimate = (samples: Float32Array): Float64Array => {
  const result = new Float64Array(Math.floor(samples.length / MATCH_DECIMATION))
  for (let index = 0; index < result.length; index += 1) {
    let sum = 0
    for (let offset = 0; offset < MATCH_DECIMATION; offset += 1) {
      sum += samples[index * MATCH_DECIMATION + offset] ?? 0
    }
    result[index] = sum / MATCH_DECIMATION
  }
  return result
}

/**
 * Highest absolute normalized cross-correlation of `window` against every offset
 * of the looped `track`; 0 when either side is flat. With a `seam`, the two
 * sides are normalized on their own and the lower one counts, so that a quiet
 * side has to match as well as a loud one, and the track may skip up to
 * `MATCH_SEAM_MAX_SEC` between them.
 */
const trackCorrelation = (window: Float64Array, track: Float64Array, seam: number | null): number => {
  const maxSkip = seam === null ? 0 : Math.round((MATCH_SEAM_MAX_SEC * SAMPLE_RATE) / MATCH_DECIMATION)
  const head = window.subarray(0, seam ?? window.length)
  const tail = seam === null ? window.subarray(0, 0) : window.subarray(seam)

  const sums = new Float64Array(track.length + window.length + maxSkip)
  const squares = new Float64Array(sums.length)
  for (let index = 1; index < sums.length; index += 1) {
    const value = track[(index - 1) % track.length] ?? 0
    sums[index] = (sums[index - 1] ?? 0) + value
    squares[index] = (squares[index - 1] ?? 0) + value * value
  }

  const center = (part: Float64Array): Float64Array => {
    let partSum = 0
    for (const value of part) {
      partSum += value
    }
    return part.map((value) => value - partSum / part.length)
  }
  const centeredHead = center(head)
  const centeredTail = center(tail)

  // Both sides share one transform, the head as its real part and the tail as
  // its imaginary part: the track is real, so the two correlations come back
  // apart, in the same two parts. The track is taken in blocks (overlap-save),
  // which is far faster than one transform as long as the whole track.
  let size = MATCH_FFT_SIZE
  while (size < 2 * window.length) {
    size *= 2
  }
  const partRe = new Float64Array(size)
  const partIm = new Float64Array(size)
  partRe.set(centeredHead)
  partIm.set(centeredTail)
  fft(partRe, partIm)

  const headProducts = new Float64Array(track.length)
  const tailProducts = new Float64Array(track.length)
  const step = size - window.length
  const blockRe = new Float64Array(size)
  const blockIm = new Float64Array(size)
  const productRe = new Float64Array(size)
  const productIm = new Float64Array(size)
  for (let start = 0; start < track.length; start += step) {
    for (let index = 0; index < size; index += 1) {
      blockRe[index] = track[(start + index) % track.length] ?? 0
    }
    blockIm.fill(0)
    fft(blockRe, blockIm)
    // Inverse transform of block x conj(parts), taken as the conjugate of a forward one.
    for (let index = 0; index < size; index += 1) {
      const a = blockRe[index] ?? 0
      const b = blockIm[index] ?? 0
      const c = partRe[index] ?? 0
      const d = partIm[index] ?? 0
      productRe[index] = a * c + b * d
      productIm[index] = a * d - b * c
    }
    fft(productRe, productIm)
    const count = Math.min(step, track.length - start)
    for (let index = 0; index < count; index += 1) {
      headProducts[start + index] = (productRe[index] ?? 0) / size
      tailProducts[start + index] = (productIm[index] ?? 0) / size
    }
  }

  /** The correlation of one side with the looped track starting at `from`. */
  const correlator = (centered: Float64Array, products: Float64Array): ((from: number) => number) => {
    const length = centered.length
    const norm = Math.sqrt(dot(centered, centered))
    return (from) => {
      const offset = from % track.length
      const sum = (sums[offset + length] ?? 0) - (sums[offset] ?? 0)
      const energy = (squares[offset + length] ?? 0) - (squares[offset] ?? 0) - (sum * sum) / length
      return energy > 1e-9 && norm > 0 ? Math.abs(products[offset] ?? 0) / (Math.sqrt(energy) * norm) : 0
    }
  }

  const headAt = correlator(centeredHead, headProducts)
  const tailAt = seam === null ? null : correlator(centeredTail, tailProducts)
  let best = 0
  for (let offset = 0; offset < track.length; offset += 1) {
    const first = headAt(offset)
    if (tailAt === null) {
      best = Math.max(best, first)
      continue
    }
    // The lower side counts, so no skip helps once `best` has reached the first.
    for (let skip = 0; skip <= maxSkip && first > best; skip += 1) {
      best = Math.max(best, Math.min(first, tailAt(offset + (seam ?? 0) + skip)))
    }
  }
  return best
}

/**
 * `samples` with every gap cut out; empty when too little is left to judge.
 * `seam` is where the two sides meet when exactly one joint has audio on both.
 * When one of those sides is shorter than `MATCH_SIDE_MIN_SEC`, only the other
 * is returned.
 */
const withoutGaps = (samples: Float32Array): { readonly samples: Float32Array; readonly seam: number | null } => {
  const silentLevel = 10 ** (SILENCE_THRESHOLD_DBFS / 20)
  const gapSamples = Math.round(MATCH_GAP_SEC * SAMPLE_RATE)
  const joined = new Float32Array(samples.length)
  const joints: Array<number> = []
  let length = 0
  let start = 0
  let quiet = 0
  const keep = (end: number): void => {
    if (end > start && length > 0) {
      joints.push(length)
    }
    joined.set(samples.subarray(start, end), length)
    length += end - start
  }
  for (let index = 0; index < samples.length; index += 1) {
    if (Math.abs(samples[index] ?? 0) < silentLevel) {
      quiet += 1
    } else {
      if (quiet >= gapSamples) {
        keep(index - quiet)
        start = index
      }
      quiet = 0
    }
  }
  keep(quiet >= gapSamples ? samples.length - quiet : samples.length)
  let from = 0
  let to = length
  let seam = joints.length === 1 ? (joints[0] ?? null) : null
  if (seam !== null && Math.min(seam, length - seam) < MATCH_SIDE_MIN_SEC * SAMPLE_RATE) {
    if (seam < length - seam) {
      from = seam
    } else {
      to = seam
    }
    seam = null
  }
  return to - from >= MATCH_MIN_SEC * SAMPLE_RATE
    ? { samples: joined.subarray(from, to), seam }
    : { samples: new Float32Array(0), seam: null }
}

/** Collects one span of the mono stream as it goes by. */
type Capture = { readonly from: number; readonly samples: Float32Array; filled: number }

const makeCapture = (startSec: number): Capture => ({
  from: Math.round(startSec * SAMPLE_RATE),
  samples: new Float32Array(MATCH_WINDOW_SEC * SAMPLE_RATE),
  filled: 0,
})

const feedCapture = (capture: Capture, mono: Float32Array, monoStart: number): void => {
  const next = capture.from + capture.filled
  const start = next - monoStart
  if (capture.from < 0 || start < 0 || start >= mono.length) {
    return
  }
  const part = mono.subarray(start, start + capture.samples.length - capture.filled)
  capture.samples.set(part, capture.filled)
  capture.filled += part.length
}

export const createAnalyzer = (options: AnalysisOptions = {}): Analyzer => {
  const minPeriodSec = options.minPeriodSec ?? 16
  const maxSilenceSec = options.maxSilenceSec ?? 5
  const sceneTimesSec = options.sceneTimesSec ?? []
  const expectedTracks = options.expectedTracks?.map(decimate)
  if (expectedTracks !== undefined && expectedTracks.length !== sceneTimesSec.length + 1) {
    throw new Error(`expected ${String(sceneTimesSec.length + 1)} tracks, got ${String(expectedTracks.length)}`)
  }
  const captures = expectedTracks === undefined
    ? []
    : sceneTimesSec.map((time) => ({
        before: makeCapture(time - MATCH_WINDOW_SEC),
        after: makeCapture(time + MATCH_AFTER_START_SEC),
      }))

  // Loudness, silence and clipping state.
  const shelf: Array<BiquadState> = [{ z1: 0, z2: 0 }, { z1: 0, z2: 0 }]
  const highPass: Array<BiquadState> = [{ z1: 0, z2: 0 }, { z1: 0, z2: 0 }]
  const blockWeighted: Array<number> = []
  const blockPlain: Array<number> = []
  let blockFill = 0
  let weightedSum = 0
  let plainSum = 0
  let clipCount = 0
  const clipRun = [0, 0]
  let frameCount = 0

  // Chroma state: mono samples not yet consumed by a frame.
  const chroma: Array<Float64Array> = []
  let monoCarry = new Float32Array(0)
  const window = new Float64Array(FRAME_SIZE)
  for (let index = 0; index < FRAME_SIZE; index += 1) {
    window[index] = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / FRAME_SIZE)
  }
  const binPitchClass = new Int8Array(FRAME_SIZE / 2).fill(-1)
  for (let bin = 1; bin < FRAME_SIZE / 2; bin += 1) {
    const hz = (bin * SAMPLE_RATE) / FRAME_SIZE
    if (hz >= CHROMA_MIN_HZ && hz <= CHROMA_MAX_HZ) {
      binPitchClass[bin] = ((Math.round(12 * Math.log2(hz / 440)) % PITCH_CLASSES) + 9 + PITCH_CLASSES) % PITCH_CLASSES
    }
  }
  const frameRe = new Float64Array(FRAME_SIZE)
  const frameIm = new Float64Array(FRAME_SIZE)

  const chromaFrame = (samples: Float32Array, offset: number): Float64Array => {
    for (let index = 0; index < FRAME_SIZE; index += 1) {
      frameRe[index] = (samples[offset + index] ?? 0) * (window[index] ?? 0)
      frameIm[index] = 0
    }
    fft(frameRe, frameIm)
    const vector = new Float64Array(PITCH_CLASSES)
    for (let bin = 1; bin < FRAME_SIZE / 2; bin += 1) {
      const pitchClass = binPitchClass[bin] ?? -1
      if (pitchClass >= 0) {
        vector[pitchClass] = (vector[pitchClass] ?? 0) + Math.hypot(frameRe[bin] ?? 0, frameIm[bin] ?? 0)
      }
    }
    const norm = Math.sqrt(dot(vector, vector))
    return norm > 0 ? vector.map((value) => value / norm) : vector
  }

  const consumeMono = (mono: Float32Array): void => {
    const merged = new Float32Array(monoCarry.length + mono.length)
    merged.set(monoCarry)
    merged.set(mono, monoCarry.length)
    let offset = 0
    while (offset + FRAME_SIZE <= merged.length) {
      chroma.push(chromaFrame(merged, offset))
      offset += FRAME_HOP
    }
    // Keep everything from the next frame start; the hop is smaller than the
    // frame, so the tail that is kept is at most FRAME_SIZE samples.
    const keepFrom = Math.min(offset, merged.length)
    monoCarry = merged.slice(keepFrom)
  }

  const push = (samples: Float32Array): void => {
    const frames = Math.floor(samples.length / CHANNELS)
    const mono = new Float32Array(frames)
    for (let frame = 0; frame < frames; frame += 1) {
      let monoSum = 0
      for (let channel = 0; channel < CHANNELS; channel += 1) {
        const sample = samples[frame * CHANNELS + channel] ?? 0
        monoSum += sample
        const shelfState = shelf[channel]
        const highPassState = highPass[channel]
        if (shelfState !== undefined && highPassState !== undefined) {
          const weighted = stepBiquad(K_HIGH_PASS, highPassState, stepBiquad(K_SHELF, shelfState, sample))
          weightedSum += weighted * weighted
        }
        plainSum += sample * sample
        if (Math.abs(sample) >= CLIP_LEVEL) {
          clipRun[channel] = (clipRun[channel] ?? 0) + 1
          if (clipRun[channel] === CLIP_MIN_RUN) {
            clipCount += 1
          }
        } else {
          clipRun[channel] = 0
        }
      }
      mono[frame] = monoSum / CHANNELS
      blockFill += 1
      if (blockFill === BLOCK_FRAMES) {
        blockWeighted.push(weightedSum / BLOCK_FRAMES)
        blockPlain.push(plainSum / BLOCK_FRAMES / CHANNELS)
        blockFill = 0
        weightedSum = 0
        plainSum = 0
      }
    }
    for (const { before, after } of captures) {
      feedCapture(before, mono, frameCount)
      feedCapture(after, mono, frameCount)
    }
    frameCount += frames
    consumeMono(mono)
  }

  const finish = (): AnalysisReport => {
    const durationSec = frameCount / SAMPLE_RATE

    // Loudness timeline, one point per second, from complete blocks only.
    const timeline: Array<LoudnessPoint> = []
    for (let end = BLOCKS_PER_SECOND; end <= blockWeighted.length; end += BLOCKS_PER_SECOND) {
      timeline.push({
        timeSec: end / BLOCKS_PER_SECOND,
        momentaryLufs: roundOrNull(toLufs(mean(blockWeighted, end - MOMENTARY_BLOCKS, end)), 1),
        shortTermLufs:
          end >= SHORT_TERM_BLOCKS ? roundOrNull(toLufs(mean(blockWeighted, end - SHORT_TERM_BLOCKS, end)), 1) : null,
      })
    }

    // Integrated loudness: two-stage gating over 400 ms windows at a 100 ms hop.
    const windows: Array<number> = []
    for (let end = MOMENTARY_BLOCKS; end <= blockWeighted.length; end += 1) {
      windows.push(mean(blockWeighted, end - MOMENTARY_BLOCKS, end))
    }
    const aboveAbsolute = windows.filter((energy) => {
      const lufs = toLufs(energy)
      return lufs !== null && lufs > ABSOLUTE_GATE_LUFS
    })
    const relativeGate =
      aboveAbsolute.length === 0 ? null : (toLufs(mean(aboveAbsolute, 0, aboveAbsolute.length)) ?? 0) - RELATIVE_GATE_LU
    const gated = aboveAbsolute.filter((energy) => {
      const lufs = toLufs(energy)
      return lufs !== null && relativeGate !== null && lufs > relativeGate
    })
    const integratedLufs = gated.length === 0 ? null : roundOrNull(toLufs(mean(gated, 0, gated.length)), 1)

    // Silence: 100 ms blocks whose unweighted RMS is below the threshold.
    const silenceEnergy = 10 ** (SILENCE_THRESHOLD_DBFS / 10)
    const intervals: Array<SilenceInterval> = []
    let runStart: number | null = null
    for (let index = 0; index <= blockPlain.length; index += 1) {
      const silent = index < blockPlain.length && (blockPlain[index] ?? 0) < silenceEnergy
      if (silent && runStart === null) {
        runStart = index
      } else if (!silent && runStart !== null) {
        const durationOfRun = (index - runStart) / BLOCKS_PER_SECOND
        if (durationOfRun >= SILENCE_REPORT_MIN_SEC) {
          intervals.push({
            startSec: runStart / BLOCKS_PER_SECOND,
            endSec: index / BLOCKS_PER_SECOND,
            durationSec: round(durationOfRun, 1),
          })
        }
        runStart = null
      }
    }
    const longestSec = intervals.reduce((longest, interval) => Math.max(longest, interval.durationSec), 0)

    const period = firstChromaPeriod(chroma)
    const repetitionPass = period !== null && period.periodSec >= minPeriodSec

    // A chroma frame is stamped at its centre.
    const frameTimeSec = (index: number): number => (index * FRAME_HOP + FRAME_SIZE / 2) / SAMPLE_RATE
    const novelty = chromaNovelty(chroma)
    const peaks = noveltyPeakTimes(novelty, frameTimeSec)
    // A peak needs a valid novelty value on both sides, so only the span between
    // the first and last valid frames (exclusive) can show one.
    const judgeable = novelty.flatMap((value, index) => (value === null ? [] : [index]))
    const firstJudgeable = judgeable[0]
    const lastJudgeable = judgeable.at(-1)
    const judgeableFromSec = firstJudgeable === undefined ? null : frameTimeSec(firstJudgeable + 1)
    const judgeableToSec = lastJudgeable === undefined ? null : frameTimeSec(lastJudgeable - 1)
    const unverifiableReason = (sceneTimeSec: number): string | null => {
      if (judgeableFromSec === null || judgeableToSec === null || judgeableFromSec > judgeableToSec) {
        return 'the recording is too short to compare the chroma before and after any time'
      }
      if (sceneTimeSec < judgeableFromSec) {
        return `fewer than ${String(NOVELTY_HALF_WINDOW_FRAMES * CHROMA_HOP_SEC)} s of chroma precede the scene time`
      }
      if (sceneTimeSec + SCENE_SWAP_WINDOW_SEC > judgeableToSec) {
        return `fewer than ${String(NOVELTY_HALF_WINDOW_FRAMES * CHROMA_HOP_SEC)} s of chroma follow the end of the ${String(SCENE_SWAP_WINDOW_SEC)} s swap window`
      }
      return null
    }
    const score = (capture: Capture, track: Float64Array | undefined): number | null => {
      if (track === undefined || capture.filled < capture.samples.length) {
        return null
      }
      const { samples, seam } = withoutGaps(capture.samples)
      return round(trackCorrelation(decimate(samples), track, seam === null ? null : Math.round(seam / MATCH_DECIMATION)), 3)
    }
    const sceneChanges = sceneTimesSec.map((sceneTimeSec, index): SceneChange => {
      const swapAtSec = peaks.find((time) => time >= sceneTimeSec && time <= sceneTimeSec + SCENE_SWAP_WINDOW_SEC) ?? null
      const capture = captures[index]
      if (capture === undefined) {
        return {
          sceneTimeSec,
          swapAtSec: roundOrNull(swapAtSec, 2),
          pass: swapAtSec !== null,
          unverifiable: swapAtSec === null ? unverifiableReason(sceneTimeSec) : null,
        }
      }
      const before = score(capture.before, expectedTracks?.[index])
      const after = score(capture.after, expectedTracks?.[index + 1])
      return {
        sceneTimeSec,
        swapAtSec: roundOrNull(swapAtSec, 2),
        pass: before !== null && after !== null && before >= TRACK_MATCH_MIN && after >= TRACK_MATCH_MIN,
        unverifiable:
          before === null || after === null
            ? `the recording does not cover ${String(MATCH_WINDOW_SEC)} s before and ${String(MATCH_AFTER_START_SEC + MATCH_WINDOW_SEC)} s after the scene time`
            : null,
        trackMatch: { before, after, min: TRACK_MATCH_MIN },
      }
    })

    const clipping = { count: clipCount, pass: clipCount === 0 }
    const silence = {
      thresholdDbfs: SILENCE_THRESHOLD_DBFS,
      intervals,
      longestSec,
      maxSec: maxSilenceSec,
      pass: longestSec <= maxSilenceSec,
    }
    return {
      durationSec: round(durationSec, 2),
      loudness: { integratedLufs, timeline },
      clipping,
      silence,
      repetition: {
        periodSec: roundOrNull(period?.periodSec ?? null, 2),
        correlation: roundOrNull(period?.correlation ?? null, 3),
        minSec: minPeriodSec,
        pass: repetitionPass,
      },
      sceneChanges,
      pass: clipping.pass && silence.pass && repetitionPass && sceneChanges.every((change) => change.pass),
    }
  }

  return { push, finish }
}
