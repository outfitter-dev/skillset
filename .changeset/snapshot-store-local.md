---
"skillset": patch
---

`skillset restore` reads only the local snapshot store. A store that holds Git settings or files Skillset does not write, such as a remote, is reported as corrupt or unavailable and is not opened. New snapshots no longer copy the user's Git template.
