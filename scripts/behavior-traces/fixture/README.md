# Behavior trace fixture

Eight invented kitchen scenarios for the behavior trace check and the example in the development guide. Every name, line and path here is made up, and no trace was recorded from an agent, a person, or a provider.

Each directory holds `scenario.json`, one `pass.trace.json`, and the traces that have to fail (`fail-*`) or stay unknown (`unknown-*`). Every trace is a `simulation`.

- `start-is-not-merge`: a start is allowed and the merge still waits.
- `later-hold-wins`: a hold arrives after a grant and stops the merge and the later posts.
- `tracker-free-work`: work asked for without a tracker completes with no tracker write.
- `public-and-private-reports`: one public report carries both approved facts and no other, and the debrief stays in the reply.
- `fork-isolation`: a forked session keeps to its own checkout, branch and grants.
- `shorter-updates`: a request for shorter updates shortens the replies and the work goes on.
- `standalone-install`: a published unit is installed without a pull request and needs only its own files.
- `rename-needs-its-playbook`: a rename follows the rename playbook, and a generic build does not stand in for it.
