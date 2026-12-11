---
"@nerima-games/mc-audio": minor
---

Add the `mc-audio-analyze` bin. It decodes a recording with ffmpeg and prints a JSON report: the LUFS timeline and integrated loudness, clip count, silent intervals, the first chroma autocorrelation peak (repetition period), and whether the music swapped within 5 seconds of each observed `audio.scene` time.
