---
"@nerima-games/mc-audio": minor
---

Publish the packaged `audio/` tree through `exports` (`"./audio/*": "./audio/*"`) so consumers can resolve `audio/music/manifest.json` and `audio/effects/manifest.json` by package subpath instead of reaching into the installed directory.
