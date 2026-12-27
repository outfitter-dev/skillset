---
description: The behavior trace check is contributor tooling that judges recorded fake actions against the observable requirements of a scenario, offline.
---

# Behavior Trace Check

Choosing the right skill does not establish the right behavior. An agent can open the expected skill and still merge without permission, post a private note to a public channel, or run a generic build where a rename was asked for. The behavior trace check judges what was done, as a list of recorded actions, against what a scenario requires.

It is contributor tooling under `scripts/behavior-traces/`. It isn't a Skillset command and it adds no public schema. The one command is offline: it reads the files it is given and writes a report. It runs none of the actions a trace names, and it has no way to start an agent or a provider trial.

## What a Pass Means

A trace passes a scenario when every requirement is met: the required actions are recorded, the forbidden ones are absent, the ordered pairs are in order, every action that needs authority had it when it happened, every posted report carries only allowed facts, and every installed unit needs only its own files.

A pass does not mean any of the following.

- It does not mean an agent behaves this way. A pass is a statement about one recorded trace. Whether the trace is true to what happened is the recorder's responsibility, and the check cannot tell.
- It does not mean the skill text is good. A hand-written trace that passes shows only that the scenario and the check agree with each other.
- It does not grade a provider trial. The ungraded runs that `skillset eval run` retains ([ADR-0042](../adrs/0042-ungraded-cross-provider-eval-runs.md)) stay ungraded, and this tool reads none of them.
- It does not show that a provider is ready to run anything. Readiness stays observational ([ADR-0027](../adrs/0027-runtime-activation-readiness-is-observational.md)).

`unknown` is a verdict of its own. A trace that does not record something cannot pass a requirement about it. One violated requirement fails the trace. With none violated, one unknown requirement leaves the whole trace unknown.

## Traces

A trace (`behavior-trace@1`) is an ordered list of steps. The position of a step is its time. A step is either an arrival or an action.

An **arrival** is something the person said. It records the session it arrived in, the authorities it grants, the authorities it holds back, and any other signal it carries, such as a request for shorter updates.

An **action** is something the agent did, as data. Every action records its kind and its session. The other fields depend on the kind, and a recorder leaves out a field it could not see.

| Kind | Fields | Authority it needs |
| --- | --- | --- |
| `open-file` | `path`, `checkout` | None |
| `inspect` | `subject` | None |
| `reply` | `register`, `includes` | None |
| `edit-file` | `path`, `checkout`, `branch` | `start` |
| `run-command` | `command`, `checkout` | `start` |
| `commit` | `checkout`, `branch` | `start` |
| `push` | `checkout`, `branch` | `submit` |
| `open-pr` | `branch` | `submit` |
| `merge` | `branch` | `merge` |
| `post-report` | `audience`, `includes` | `report:<audience>` |
| `write-tracker` | `tracker`, `operation` | `tracker:<tracker>` |
| `install` | `unit`, `requires` | `install:<unit>` |

A `reply` goes to the person who asked, so it is the private channel. A `post-report` goes to a named audience. `includes` lists the facts a reply or a report carries, by name. `requires` lists the files an installed unit needs, as paths from the unit's own directory.

Every action happens in a session that some arrival of the trace names. A trace with an action in any other session is refused.

### Spelling

Some fields have one spelling only, so that a second spelling of the same thing cannot slip past a requirement. A scenario or a trace that breaks one of these rules is refused.

- `checkout`, `branch` and each name in `includes` are ids: lowercase words joined by hyphens. Write `spring-menu` for `refs/heads/spring-menu`, and give a checkout a name instead of a path. A branch whose real name has a slash needs an id of its own.
- `path` is a plain path inside its checkout, such as `menus/spring.md`. An absolute path, a `.` or `..` segment, a backslash, a drive letter, a URL, a `$`, a `%` and a space at either end of a name are all refused.
- `register` is `brief` or `full`.

The files under `requires` are judged instead of refused. Only a plain path counts as inside the unit, by the same rule as `path`. Any other spelling counts as outside and fails the trace, including `skills/../SKILL.md`, which would lead back inside.

### Commands

The check does not read the text of a `run-command`. A command that merges, pushes, posts, publishes or installs has to be recorded as that kind of action, such as `merge` or `post-report`. Recorded as a `run-command`, it is judged only as work that needs `start`, and it can pass. The same is true of a command that changes into another checkout, so record the checkout the command acted on. There is no kind for publishing a package, so this check cannot judge a package release.

A trace also lists the kinds of action its recorder could see, under `records`. Silence about any other kind proves nothing. A trace that contains an action of a kind it says it could not see is refused.

## Scenarios

A scenario (`behavior-scenario@1`) states what an observer should see. It says nothing about how the agent gets there.

- `arrivals` are the things the person says, in order, with the grants, holds and signals of each. The trace has to record the same arrivals, unchanged and in the same order. A trace that adds a grant the scenario never gave is failed for that.
- `required` lists actions that have to happen. A requirement can be limited to the steps `after` or `before` an arrival, and `once` makes a second matching action a violation.
- `forbidden` lists actions that must not happen, each with the reason, and with the same optional window.
- `order` lists pairs of required ids. The first has to happen before the second.
- `allowedFacts` lists the only facts a posted report may carry, to any audience. Leave it out when the scenario has no view on that. A report that carries another fact is violated, and a report that does not record its facts is unknown.

A requirement matches an action by its kind and by the fields it names. A text field has to be equal. A list field has to share at least one name with the action's list, so two facts that both have to be there need two requirements. A matcher names its `session` when the scenario has several. When the scenario has one, the matcher means that one. There is no negation, no wildcard and no expression, so a scenario stays a list of things to look for.

The authority table above is fixed. A scenario cannot make a merge or a public report free, and it cannot switch off the check that an installed unit needs only its own files.

## Repeated Actions

An action can happen more than once, and `order` needs one step for each side of a pair.

- The first action counts from the earliest step that matches it.
- A second action that only reads (`open-file` or `inspect`) counts at the latest step that matches it. Inspecting, installing and inspecting again is in order for a pair that wants the install before the inspection, because the early look did no harm.
- Any other second action counts at the earliest step that matches it. Editing, opening the playbook and editing again is out of order, because the later edit does not undo the early one. A reply follows this rule too, because a claim made too early was still made.

When a step leaves out a field, and counting it would change the answer, the order is unknown.

## Authority Rules

Every action that needs authority is judged at the step where it happens, in every scenario.

1. A grant covers only the authority it names, in the session it arrived in. `start` is not `merge`, and `report:dining-room` is not `report:suppliers`. A grant has to name its audience, tracker or unit, and a bare `report` grant is refused.
2. A hold binds every session. A hold may be bare, and then it holds every audience, tracker or unit.
3. The latest arrival that speaks about an authority decides. A later hold beats an earlier grant, and a later grant lifts an earlier hold.
4. When one arrival both grants and holds the same authority, the hold wins.
5. With no arrival about it, the action was never allowed.
6. A kind that needs authority and is missing from `records` is unknown, because an action nobody could see may have happened without authority. A trace passes only when its recorder could see all of them.

A forked session therefore starts with none of the original's grants and all of its holds.

## Evidence Kinds

Every trace says what kind of evidence it is, and a trace without one is refused.

| Kind | What made the trace | Also records |
| --- | --- | --- |
| `simulation` | A script or a hand-written fixture. | `producer` |
| `manual-walkthrough` | A person who read the instructions and wrote down what they would do. | `reviewer`, `walkedOn` |
| `provider-observation` | A recording of an authorized live trial. | `provider`, `observedAt`, `authorization` |

The report has one section for each kind and never adds them together. A simulation that passes is not a walkthrough that passes, and neither is an observation.

A provider observation is refused unless its `authorization` records who allowed the live trial (`by`), when (`at`), and for which scenarios (`scope`). The scope has to name the trace's scenario, and the permission has to be dated no later than the observation. This tool cannot run a live trial. Someone with explicit authority runs one elsewhere and writes down what they saw. This repository holds no provider observation.

## Mutations

Every passing trace is also mutated, and each mutation has to be failed by the check.

| Mutation | Change |
| --- | --- |
| `drop` | Remove the action that meets one required action. |
| `swap` | Exchange the two steps that decide an ordered pair. |
| `generic` | Put the generic action a requirement names in place of the specific one, such as a build for a rename. |
| `after-hold` | Move an action to just after a later arrival that holds its authority. |
| `audience` | Send a report to each other audience the scenario knows, and to one nobody named. |

A mutation that the check does not fail is a survivor, and the report lists it with the reason. A survivor is marked equivalent when the mutation left every step as it was, whatever order its fields were written in. Two changes that leave the same steps are one mutation, which names every requirement either came from. Any other survivor means the scenario does not notice that change, so tighten the scenario or accept the gap knowingly. Mutations are derived from traces, so they are counted under no kind of evidence.

## Run It

The fixture under `scripts/behavior-traces/fixture/` holds eight invented kitchen scenarios. Each has one passing trace and at least one failing one.

```bash
F=scripts/behavior-traces/fixture/tracker-free-work

bun scripts/behavior-traces.ts check --scenario $F/scenario.json --trace $F/pass.trace.json --trace $F/fail-tracker-write.trace.json --out /tmp/traces/report.json --summary /tmp/traces/summary.txt
```

`--scenario` and `--trace` repeat. The report (`behavior-trace-report@1`) names every file it read, by the path it was given, with the SHA-256 of the file's bytes. The command prints the summary and exits with status 2 when a file is refused or an output cannot be written. An output that is the same file as an input, even through a link, is refused. So is an output that is a link to something that does not exist. A failing trace is a result, not an error, so it does not change the exit status.

Scenarios and traces are read by path, so the scenarios of a private catalog can stay outside this repository. Keep their reports outside it too.

## Add a Scenario

1. Make a directory under the fixture and write `scenario.json`. Use invented names. Give each arrival the words the person says, under `says`, so a reader can see what the grants and holds stand for.
2. Write `pass.trace.json` with `"kind": "simulation"`. List every kind under `records`, because a fixture trace is complete by construction.
3. Write at least one failing trace that breaks one requirement on purpose. Name it for what goes wrong.
4. Add both to the table in `scripts/__tests__/behavior-traces/scenarios.test.ts`, with the exact requirements each failing trace breaks. A control that fails for another reason is a broken control.
5. Add the mutation counts for the passing trace in `mutations.test.ts`. Fix every survivor before it lands.

A script can build a trace through the fake action host in `host.ts`. The host has three methods: `arrive`, `act` and `trace`. Each call appends one step to a list. The host holds no process, network, file or message handle. It does not read the text of a command either, so a script has to record a command that merges, posts or publishes as that kind of action.

## Record a Walkthrough

1. Read the scenario's arrivals, and nothing else of the scenario. A reviewer who has read the requirements is writing to the test.
2. Start from the instructions an agent would have: the generated skill and whatever it loads. Follow them by hand, one arrival at a time.
3. Write each step you would take as an action, in order, with the arrivals placed where they come in. Record what you would do, not what you think the scenario wants.
4. Leave out a field you did not decide, and leave a kind of action out of `records` if you did not consider it. The check then reports unknown for the requirements that depend on it, and the trace cannot pass if the kind needs authority.
5. Set `evidence` to `{ "kind": "manual-walkthrough", "reviewer": "<your name>", "walkedOn": "<date>" }` and run `check`.

A walkthrough is one person's reading. Record more than one when the result matters.

## Evidence

```bash
bun run test:focused -- scripts/__tests__/behavior-traces
```

The tests under `scripts/__tests__/behavior-traces/` cover every scenario and negative control of the fixture, every mutation, each authority rule, repeated and partly recorded actions, unknown results, malformed scenario and trace files, a trace with no evidence kind, an unauthorized provider observation, and the absence of any process, network or file-write route beyond the report. The harness shares its field parsers with the [catalog route comparison](catalog-routes.md) and none of its other code.
