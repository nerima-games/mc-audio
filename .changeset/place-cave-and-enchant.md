---
'@nerima-games/mc-audio': patch
---

Play the `caveAmbient` and `enchant` cues from where they happen. Both ignored the `position` passed to `play` and came from the centre at full volume. They now pan and fade with distance like the block and mob cues, and their captions carry the direction. Without a `position` they still play in the centre.
