![Kore Model Router: one prompt in, four models out, one route chosen](assets/logo.svg)

# Kore Model Router

A Claude Code plugin that sends each prompt, and each subagent, to the model
and effort its job deserves. Leave your session on your strongest model and
stop paying for it on small jobs, without risking the big ones.

For every prompt you type and every subagent the session starts, the router
picks a model (Haiku, Sonnet, Opus or Fable) and an effort level and applies
them to that turn's requests. Fable 5.2 designs and coordinates, Opus 5.5 does
the heavy work, and Sonnet and Haiku take the rest. Your session's own setting
is untouched, and `/router off` hands it straight back.

It runs in the Claude Code CLI and the desktop app, and was built and tested
on Claude Code 2.1.285. Its pane draws with elements every Claude Code surface
has, so the IDE extensions should show it too, though that is untested.

## Install

```bash
/plugin marketplace add njsoria/dk-tools
/plugin install kore-model-router@dk-tools
```

Then start a new session. The router starts off (`"enabled": false` in
`routes.json`); `/router on` turns it on for that session, and
`{ "enabled": true }` in your own `routes.json` (see
[Configuration](#configuration)) starts every session with it on. When it is on it says
so with a toast, and `router: on` appears under the prompt. Open its pane with `/router pane` or by
clicking `router: on` (set `"openPane": true` in `routes.json` to open it with
every session).

To classify with Jev (the default), give the plugin a TypeSafe API key.
Claude Code asks for it when you enable the plugin and keeps it in secure
storage; change it later under `/config`, in the plugin's
`typesafe_api_key` field.

Without a key, set `"classifier": "haiku"` in `routes.json` to classify on
your own Claude login instead. With neither, prompts run as your session set
them.

To run a copy you are working on, point Claude Code at its folder:

```bash
claude --plugin-dir path/to/kore-router
```

## How it picks

1. **Rules first.** Each entry in `rules` is a regular expression, tried
   case-insensitively. A plain rule decides the route with no classifier call:
   `ultrathink` goes to Opus at max effort, and `typo`, `rename` or `format` at
   the start of a prompt is a `mechanical` task. A rule marked `atLeast` only
   raises what the classifier answers: anything that mentions security,
   secrets, auth, payments or charges, migrations, production, deploys or
   concurrency never runs below Opus at high effort.
2. **A short follow-up keeps the route in force.** "yes", "go ahead",
   "continue" and the like carry on the job under way, so no classifier call
   is made. So does a prompt of two words or fewer with no question mark
   (`guards.shortWords`), which is too thin to classify; an `atLeast` rule
   still raises it. A note the harness wrote rather than you (a `!` command's
   output, a side session's or background task's note: `guards.events`)
   keeps the route in force the same way.
3. **Otherwise a classifier names the task.** It reads the prompt and the last
   few lines of the conversation (so "ok, do it" is judged by the job under
   way) against the `when` (and `not`) of each task: `design`, `debug`,
   `review`, `build`, `lookup`, `answer` or `mechanical`. Each task has the
   least model and effort it runs on, and the classifier's effort can raise
   that, never lower it. `design` (architecture, a plan, weighing approaches,
   planning a job with several parts and splitting it across agents or
   sessions) runs on Fable at high effort; `debug` and `risky` run on Opus.
   - **Jev** (the default) is TypeSafe's classifier. One request asks three
     things at once: which kind of job it is (a Choice), how much thinking it
     needs (a Score), and, on its own, whether a mistake in it would be costly
     or hard to undo (a Noul, yes or no). A yes at or above `raiseAbove` (0.5)
     raises whatever kind was named to `risky`, Opus at extra-high effort.
     Stakes cut across the kinds (a `build` can be risky), so they are a
     separate judgment rather than one more option to pick between. It
     answers in about 0.1 seconds (p95 under 0.2s), and at $0.042 per million
     input tokens a routed prompt costs a few thousandths of a cent.
     `jevModel` pins the release (`jev-1.14.0`), so a new one can't move the
     routes until the eval has run on it, and each decision logs the release
     that answered.
   - **Haiku** (`"classifier": "haiku"`) runs on your own Claude login, so it
     needs no key. It is slower: a full model call per prompt. It picks `risky`
     as one more kind of job.
4. **Unsure means more capable.** Below `minConfidence`, the router takes
   whichever of the two likeliest tasks runs on the stronger model, and rounds
   the effort up. And when the tasks on a stronger model together hold
   `upwardMass` (0.4) of Jev's probability, the route takes that model even if
   a cheaper task was the likeliest one: a route too low costs quality, one too
   high only money, so moving up needs less than winning does.
5. **Fable is earned, not rounded up to.** A model with its own
   `minConfidence` (Fable's is 0.5) keeps a kind of job only when Jev names
   that kind and is at least that sure of it. Otherwise the kind runs on the
   model beneath, so an unsure `design` runs on Opus, as it did before Fable,
   and neither doubt nor `upwardMass` moves a route onto Fable.

The harness's own `<system-reminder>` notes are stripped first, so they
neither trip a rule nor sway the classifier.

A role, when the session plays one, then holds the route at its floor and
under its ceiling (see [Roles](#roles)). Last, no model runs above its
`maxEffort`: Fable's is high, so a route that asks for Fable at extra-high
effort runs at high.

### Why classify at all

The classifier is how the router tells "what does `git stash pop` do?" (Haiku,
low effort) from "the checkout test fails one run in ten" (Opus, high effort).
Rules alone catch only the obvious cases, and without a route every prompt
runs on whatever the session has selected. The cost is a short wait before the
turn starts: the classifier's answer, plus a few milliseconds of rules. The
router keeps the last lines of the conversation in memory rather than reading
the transcript each time, and gives up after `timeoutMs` (2 seconds), leaving
the route in force. Each decision logs `classifyMs` and `routeMs`, and the
pane shows both, so you can see what routing costs in your own sessions.

## Roles

A role is a part the session plays. It holds the session on at least its model
and effort from when it is set until it is lifted, and with a `ceiling` keeps
it from going above that model. Two ship in `routes.json`:

- **orchestrator**: Fable at high effort. For a session that plans a large job,
  hands its parts to subagents and worker sessions, and checks what comes
  back.
- **worker**: Opus at high effort, and never above Opus. For a session another
  session started to do one part of the job. Without it, a worker started on
  Opus would classify its brief as `build` and step down to Sonnet.

A role is set when:

- a prompt you send matches its `match`: `/orchestrate`, "fan this out", "use
  sub-sessions" or "split this across agents" for the orchestrator, and a brief
  with a line that starts `Router: worker` for the worker. The desktop app's
  `start_session` delivers a brief as an `sdk` prompt with the starting
  session's background above it, so the line counts wherever it starts a line;
- a prompt arrives whose origin kind is in its `origins`. A coordinating
  session's hand-off to a worker session has the kind `coordinator`, which
  sets the worker. Such a prompt is routed as yours is, so a risky brief can
  still raise the effort above the worker's floor. Other notifications are not
  routed;
- a skill in its `skills` runs: the `orchestrate` skill sets the orchestrator.
  The router then adds a short "Models in force" note to the skill's text: the
  model and effort the session is held on, the `model` and `effort` to start
  write sessions with, the `Router: worker` line to open each brief with, and
  that subagents are best left with no `model` named;
- you run `/router role <name>`.

A new role replaces the one before. `/router role off` lifts it, and so does
`/router floor off`. Roles are tried in the order listed, and the first that
matches wins.

The ceiling applies after the floors and the context guard. Only your own
floor goes above it: `/router floor fable` in a worker session runs Fable.
While a role is set, the line under the prompt ends with its name
(`router: opus · high [worker]`), and setting or lifting one is a row
of its own in the pane.

## Subagents

When the session starts a subagent, the router picks its model too:

- A type listed under `subagents.types` gets its task with no classifier call
  (`Explore` is a `lookup`, `Plan` is a `design`).
- Any other type is classified on its own description and prompt, without the
  main conversation.
- The router's own pick never goes above `subagents.ceiling` (Opus): a
  `design` subagent, such as a `Plan` agent, runs on Opus at high effort, not
  Fable.
- If the Agent call named a model, it is kept when it is at least as strong as
  the router's pick, and raised to it when it is weaker. A call that names
  `fable` gets Fable.
- The subagent's requests then take the task's effort, no higher than the
  model's `maxEffort`.

Forks (which must share their parent's model), teammates and a workflow's
agents are left alone. A subagent starts with an empty cache, so moving it to
a cheaper model costs nothing: this is where routing saves the most.

## Quality guards

The router raises a turn when in doubt and never lowers one:

- **Task floors.** A task never runs below its own model and effort, and an
  `atLeast` rule raises any task whose words mark it risky.
- **Pushback escalates.** A prompt that matches `guards.pushback` ("that's
  wrong", "still failing", "no, the other one"...) runs a tier above the turn it
  answers, and so do the next `holdTurns - 1` prompts. At the top tier it
  thinks a level harder instead. Below a model with `escalateFrom` (Fable's is
  extra-high) it is effort before model: an Opus turn below extra-high runs on
  Opus a level harder, and only an Opus turn already at extra-high moves to
  Fable. Blunt openers ("no", "wrong", "revert") count
  only at the start of the prompt. Softer corrections and frustration ("I'm
  talking about...", "I said...", "I meant...", "I don't need you to...",
  "it still doesn't work", "that's wrong") count at the start of any sentence
  or line, after at most two interjections ("ok,", "sorry,", "try again,"), so
  they are caught after a first sentence too. A few phrases ("you're confusing
  me", "as I said", "do what I'm saying") count anywhere. An instruction like
  "I need you to add a flag" is not a correction and does not escalate, and
  neither does a bare "try again" or "check again", which may only mean refresh
  a report or re-run a search.
- **A struggling turn moves up.** After `guards.toolErrors` failed tool calls
  in one turn below the top model, the rest of the turn runs a tier up, and the
  floor holds for the next few prompts.
- **Effort limits.** A model's `maxEffort` is the most effort it runs at; past
  it, it costs more for uneven gain. Fable's is high. A route, an escalation or
  a subagent that asks for more runs at that.
- **Context limits.** A model's `maxContext` is the most conversation it is
  trusted with. Past it (Haiku's is 100K tokens, where its price also rises
  fivefold) the router keeps a stronger model, whatever the task.
- **Your own floor.** `/router floor sonnet` keeps the session at Sonnet or
  above until `/router floor off`. An escalation running out doesn't lift it,
  and a role's ceiling doesn't hold it down.
- **Failures fall back.** If routing fails for any reason (no key, a timeout, a
  mistake in `routes.json`), the prompt runs on the route already in force, or
  as the session set it. The router is never the reason a prompt fails.

Every escalation, floor and hold is logged with its reason and shown in the
pane.

## Stepping down

Caches are kept per model. Switching to a cheaper model makes it write the
whole conversation into its own cache, and switching back may make the
stronger one write it again. The router steps down only when the turn saves at
least `switching.margin` (1.5) times what the switch costs, worked out from:

- the size of the last request (the conversation the switch rewrites),
- the prices in `routes.json`, including Haiku's dearer rates above 100K,
- this session's median requests and output tokens per turn
  (`expectedSteps` and `expectedOutput` until there are turns to measure),
- whether the stronger model's cache will still be warm on the way back: two
  of the session's median gaps between prompts against `cacheTtlMinutes`.

At current prices a step from Opus to Haiku pays at almost any length under
100K. A step from Opus to Sonnet almost never pays once there is a
conversation: Sonnet 5.5's cache reads are half the price of Opus 5.5's ($0.10
against $0.20 per million), which is small beside the $4 per million Sonnet
charges to write the conversation into its own cache. The router keeps Opus and
still lowers the effort. Changing effort alone doesn't rewrite the cache. Fable
5.2's cache reads cost the same as Opus 5.5's, so a session that has moved to
Fable tends to stay there at a lower effort.

A model not in `pricing` falls back to a plain rule: no step down past
`fallbackMessages` (30) messages.

A turn keeps the route it began on, so a prompt typed mid-turn doesn't switch
models under it. The one exception is a struggling turn, as above.

## The pane

The pane lists this session's last 30 decisions, newest first, one line each:
the time, the model and effort the turn ran on, and marks for a subagent, a
hold or a guard that changed the route (`*`). A collapsed row shows the first line of the prompt. Click a line (or focus it
and press Enter) to open it and see everything the router logged for it: the full
prompt, what the classifier asked for, what ran, why, what the session had
selected, the message count and how long routing took. **Open all** and
**Close all** do every row at once.

The route in force shows under the prompt (`router: sonnet · medium`, with the
reason when a guard changed it). In the CLI it leads the hint line under the
prompt. In the desktop app it sits in the footer under the input bar, beside
the model picker and the session's mode labels, and only there: the desktop
app now draws the hint line too, and the router leaves it out of that line so
the route shows once. A long one is cut short, with the rest in its tooltip. Click it in either to open the pane,
and again to close it, or run `/router pane`. Other surfaces don't show it yet.

## Commands

| Command | What it does |
| --- | --- |
| `/router` | Shows whether the router is on, the last route, any floor and the role |
| `/router on`, `/router off` | Turn it on, or hand the session back to its own model |
| `/router pane`, `/router open` | Open the pane |
| `/router floor <model>` | Never run below this model until `/router floor off` |
| `/router floor off` | Lift your floor, any escalation and any role |
| `/router role` | Show the role in force, or the roles there are |
| `/router role <name>` | Play a role from `routes.json` (`orchestrator`, `worker`) until lifted |
| `/router role off` | Lift the role |
| `/router savings` | Price what the router saved against your baseline model |
| `/router savings sonnet` | The same, against another model from `routes.json` |
| `/router savings session` | Against whatever model you had selected for each turn |
| `/router <a prompt>` | Show the route a prompt would get, without sending it |

## Savings

Each routed turn, yours or a subagent's, adds a line to its session's spend
file with the model you (or the subagent's parent) had selected, the model the
router ran and the turn's token counts. `/router savings` prices those same
tokens on both models, reports the difference, and breaks it down by the model
that ran.

The baseline defaults to `{ "model": "opus", "effort": "xhigh" }`. Prices sit
beside it in `routes.json`, in dollars per million tokens. Cache writes are
priced at the 1-hour rate (2x input), which Claude Code sessions use. Check the
prices against Anthropic's current pricing.

What the figure leaves out:

- It prices the model, not the effort, and uses the same tokens on both sides.
  A lower effort also thinks less, so the real saving is probably somewhat
  larger.
- The classifier's own cost isn't counted.
- It prices a turn's tokens at one rate, so Haiku's dearer rate above 100K
  isn't applied.
- A turn that moved up a tier partway is priced wholly on the stronger model.

## Accuracy

`eval/cases.json` holds 78 labelled prompts. The first 47 are plain, everyday
asks. The other 31 are deliberately hard: debugging phrased as a question,
risky work phrased as a quick fix, risky work with none of the risky rule's
words (so Jev alone has to see the stakes), routine actions that sound
consequential (merging, archiving, moving files), pasted stack traces, two
jobs in one prompt, bare follow-ups like "make it faster", and near-misses
for orchestration (a build that mentions a plan, a question about the
orchestrate skill, a single search subagent). `eval/run.ts`
sends each through the same code the plugin runs before a turn (rules,
classifier, task floors) and scores the model it lands on:

```bash
npx -y tsx@4.19.2 eval/run.ts --runs 5
npx -y tsx@4.19.2 eval/run.ts --runs 3 --order reverse
```

Jev can lean toward the option it is offered first, so `--order reverse`
offers the tasks the other way round: a route that moves with the order is one
to tighten in `routes.json`.

Latest result, `jev-1.14.0`, 78 cases:

| Measure | 5 runs, listed order | 3 runs, reversed |
| --- | --- | --- |
| Right model | 100% (plain 100%, hard 100%) | 100% |
| Under-routed (the quality risk) | 0% | 0% |
| Over-routed (the cost) | 0% | 0% |
| Right task | 96% (90% the exact label) | 97% (94%) |
| Same route on every run | 90% | 96% |
| Latency | p50 142 ms, p95 201 ms | p50 142 ms, p95 198 ms |

The routes that vary between runs vary in effort or between two tasks on the
same model, not in model. Without Fable's `minConfidence` the same suite gets
96% right, 3% over-routed and 1% under-routed: "rotate the TypeSafe API key
and update every place it's stored" lands on Fable on every run, as a `design`
Jev is 25 to 40% sure of. Every true design case in the suite scores 51% or
more.

Treat these as a floor test, not a promise. The cases were written alongside
the routing rules, and several rounds of tuning came from misses this suite
found. When the pane shows a misroute, add it to `cases.json` with the task it
should have had, and fix `routes.json` until the suite passes again.

The eval needs `TYPESAFE_API_KEY` and makes one Jev call per case per run. It
writes every answer to `eval/results/`, which git ignores.

### Your own traffic

The suite says whether routes are right; `eval/replay.ts` says what a change
does to the prompts you actually send. It takes a sample of the prompts in
your decision logs, routes each through `routes.json` and, with `--against`,
through another routes file, and counts where they land and what moved:

```bash
git show HEAD:kore-router/routes.json > /tmp/before.json
npx -y tsx@4.19.2 eval/replay.ts --sample 400 --against /tmp/before.json
```

The logs keep each prompt but not the conversation before it, so each is
classified on its own. It makes one Jev call per prompt per routes file, and
writes every prompt and route to `eval/results/`, which git ignores: it holds
your prompts. On 400 of the author's prompts, splitting out the stakes and
keeping harness notes on the route in force took Opus from 47% of them to 33%,
mostly merges, archiving, PR chores and `!` command output moving to Haiku or
Sonnet. Moving `design` to Fable in 0.8.0 sent 17 of 400 (4%) to Fable, all of
them from Opus; before Fable had a `minConfidence` it was 41, and 18 of those
were a `design` Jev was less than 50% sure of.

The pushback guard has its own offline check, with no key or API call. It tests
`guards.pushback` against the corrections and near-misses under `pushback` in
`cases.json` and exits non-zero on a miss:

```bash
npx -y tsx@4.19.2 eval/pushback.ts
```

## Configuration

All of it is in [`routes.json`](routes.json).

Don't edit that file for your own settings: an installed plugin runs a copy
that each update replaces, and a plugin run from its folder would put them in
git. Put them in Claude Code's data folder for the plugin,
`~/.claude/plugins/data/kore-model-router-<marketplace>/routes.json` (for this
repository, `kore-model-router-dk-tools`; for `--plugin-dir`, `-inline`). The
router reads it there whether it runs from an installed copy or from its own
folder, and lays it over the shipped `routes.json`: each top-level key in your
file replaces the shipped one, and the keys you leave out stay as shipped. So

```json
{ "enabled": true }
```

on its own starts every session with the router on. A key you do set replaces
the whole of it (your `tasks` is every task), and the two files are checked
together when they are read.

| Key | Meaning |
| --- | --- |
| `classifier` | `jev` or `haiku` |
| `jevModel` | The Jev release to ask (`jev-1.14.0`). Bump it, run the eval, then ship |
| `minConfidence` | Below this, take the more capable choice (0 to 1) |
| `upwardMass` | When the tasks on a stronger model share this much of the probability, take that model (0 to 1) |
| `timeoutMs` | How long to wait for the classifier |
| `enabled` | Whether a session starts with the router on. Shipped as `false`: sessions start with it off, and `/router on` turns it on for that session. Leave it out for on |
| `openPane` | Open the pane when a session starts (`true`), or leave it to `/router pane` |
| `baseline` | What `/router savings` compares against by default |
| `pricing` | Dollars per million tokens, by model id, with an optional `longContext` rate above a token count |
| `switching` | `expectedSteps`, `expectedOutput`, `cacheTtlMinutes`, `margin`, `fallbackMessages`: when a step down pays |
| `guards` | `pushback`, `followUp` and `events` (regexes), `shortWords`, `holdTurns`, `toolErrors` |
| `subagents` | `classify` (other types), `types`: agent type to task, and `ceiling`: the strongest model the router picks for a subagent |
| `roles` | Each role's least `model` and `effort`, an optional `ceiling` model, and what sets it: `match` (a regex on your prompt), `origins` (prompt origin kinds, such as `coordinator`) and `skills` (skill names). Tried in the order listed |
| `rules` | `match` (regex), then a `task` or a `model` and `effort`, a `why`, and `atLeast` to raise rather than decide |
| `tasks` | `name`, the least `model` and `effort` it runs on, a `when` the classifier reads, an optional `not` that marks where the task ends, and an optional `raiseAbove` that asks about it on its own, yes or no. Jev leans slightly toward the option listed first, so list the costly tasks first |
| `models` | `name`, `id`, optional `maxContext`, `maxEffort` (the most effort it runs at), `minConfidence` (how sure the classifier must be of a kind of job for it to run on this model rather than the one beneath) and `escalateFrom` (the effort the model beneath reaches before a pushback or struggling turn moves up to this one). Order them weakest to strongest |
| `efforts` | Levels, weakest to strongest, each with a `when` |

The `when` of each task is the router's whole idea of your work. Edit it to
describe the jobs you'd send to each model, then run the eval. A mistake in
`routes.json` (a task naming a model that isn't listed, say) is caught when the
file is read, and the prompt runs as the session set it.

## Development

```bash
claude plugin test kore-router
```

runs `hooks/register.test.ts`, 73 tests that read as the router's
specification: each test name states one behaviour, from "a rule routes
without asking the classifier" to "a step down that wouldn't pay for its
cache keeps the model". They run against a mocked engine, with no network and
no model calls. `hooks/config.test.ts` adds 11 for where the router keeps its
logs and your `routes.json`, and for what its check refuses.

The CLI and the desktop app each carry their own copy of the engine, and the
two are not always the same version: the desktop app's can offer hook fields
the CLI's does not have yet (`agent.spawn`'s `isTeammate` and `workflow`, for
example). Keep the CLI current (`brew upgrade --cask claude-code`, or
`claude update`), and write against fields every supported version has, or
read the newer ones defensively, as `register.tsx` does. Claude Code writes the
API types of the engine that last loaded the plugin into
`.claude-plugin/types/`, so type-check after running it in each.

Claude Code's plugin host follows `$`, the engine handle, only into functions
declared in the hooks module itself. So everything that touches the engine
lives in `register.tsx`, and the decisions are pure functions in the modules
beside it.

## Files

- `hooks/register.tsx`: the hooks, and everything that touches the engine.
- `hooks/decide.ts`: rules, floors, roles, escalation and the step-down sum.
- `hooks/classify.ts`: what Jev and Haiku are asked, and how their answers are read.
- `hooks/config.ts`: the types of `routes.json`, and its check.
- `hooks/ledger.ts`: the log lines, and `/router savings`.
- `hooks/pane.ts`: what the pane says about each decision.
- `hooks/register.test.ts`, `hooks/config.test.ts`: the tests.
- `eval/`: the labelled prompts, the accuracy runner, the pushback check, and
  the replay of your own logged prompts.
- `routes.json`: all configuration.
- `logs/<session id>.routes.jsonl`: every decision of one session, which its
  pane reads.
- `logs/<session id>.spend.jsonl`: one line per routed turn of one session,
  with tokens. `/router savings` adds up every session's file.

`logs/` sits beside the plugin when it runs from its own folder, and in
Claude Code's data folder for the plugin
(`~/.claude/plugins/data/kore-model-router-<marketplace>/logs/`) when it is
installed, so an update keeps it. Each session writes only its own files, so
sessions running side by side can't overwrite each other. `logs/` is
git-ignored and never trimmed. Logs an earlier installed version left in its
own folder, and a `routes.spend.jsonl` from before each session had its own
file, still count.

## Privacy

The plugin runs on your machine and sends nothing to Kore. With the default
classifier, the prompt and the last few messages go to TypeSafe to be sorted;
set `"classifier": "haiku"` to keep that on your own Claude login. Its logs
stay on your machine, in `logs/`. The detail is in [PRIVACY.md](PRIVACY.md).

## License

MIT. See [LICENSE](LICENSE).
