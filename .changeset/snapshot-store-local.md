---
"skillset": minor
---

Breaking: `skillset restore` reads only the local snapshot store. A store that holds Git settings or files Skillset does not write, such as a remote, is reported as corrupt or unavailable and is not opened. New snapshots no longer copy the user's Git template. If an older snapshot is reported because your template added a setting, remove that setting from `.skillset/snapshots/<backup-id>/git/config`.
