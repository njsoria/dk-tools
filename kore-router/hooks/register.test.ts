import type { On, TurnStepInput } from 'claude-code'
import { expect, mock, test as engineTest } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

// Every test but one runs with a TypeSafe key in the plugin's settings, as a
// person who set one does.
const KEY = { typesafe_api_key: 'test-key' }
const test = (name: string, body: TestBody) => engineTest(name, { options: KEY }, body)

const PRICING = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.2 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 4 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 8 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 16 },
}

// Each task asks for the lowest effort, so the classifier's effort shows
// through, except `risky`, whose own effort is the floor.
const ROUTES = {
  classifier: 'jev',
  minConfidence: 0.5,
  timeoutMs: 5000,
  pricing: PRICING,
  switching: { expectedSteps: 8, expectedOutput: 5000, cacheTtlMinutes: 60, margin: 1.5 },
  guards: { pushback: "^\\W*(that'?s wrong|try again)", followUp: '^\\W*(yes|go ahead)[\\s,.!]*$', shortWords: 2, holdTurns: 2, toolErrors: 3 },
  subagents: { classify: true, types: { Explore: 'lookup' }, ceiling: 'opus' },
  roles: {
    orchestrator: { model: 'fable', effort: 'high', skills: ['orchestrate'], match: '^\\s*/?orchestrate\\b|\\b(fan (this|it|that) out|use sub-?sessions)\\b' },
    worker: { model: 'opus', effort: 'high', ceiling: 'opus', origins: ['coordinator'], match: '(^|\\n)[ \\t]*router:[ \\t]*worker\\b' },
  },
  rules: [
    { match: '\\bultrathink\\b', model: 'opus', effort: 'max', why: 'asked for maximum thinking' },
    { match: '\\bprod\\b', model: 'opus', effort: 'high', atLeast: true, why: 'it touches something risky' },
  ],
  tasks: [
    { name: 'answer', model: 'haiku', effort: 'low', when: 'quick' },
    { name: 'lookup', model: 'haiku', effort: 'medium', when: 'reading' },
    { name: 'build', model: 'sonnet', effort: 'low', when: 'ordinary' },
    { name: 'design', model: 'fable', effort: 'low', when: 'deciding how' },
    { name: 'debug', model: 'opus', effort: 'low', when: 'finding a cause' },
    { name: 'risky', model: 'opus', effort: 'xhigh', when: 'costly mistakes' },
  ],
  models: [
    { name: 'haiku', id: 'claude-haiku-5-5', maxContext: 100_000 },
    { name: 'sonnet', id: 'claude-sonnet-5-5' },
    { name: 'opus', id: 'claude-opus-5-5' },
    { name: 'fable', id: 'claude-fable-5-2', maxEffort: 'high', escalateFrom: 'xhigh' },
  ],
  efforts: [
    { name: 'low', when: 'immediate' },
    { name: 'medium', when: 'a few steps' },
    { name: 'high', when: 'trade-offs' },
    { name: 'xhigh', when: 'hard' },
  ],
}

// `own` is a person's own routes.json in Claude Code's data folder; without
// one there is none.
type Classifier = { status?: number; answers?: unknown; haiku?: string; routes?: object; own?: object; files?: Record<string, string> }

// The world beneath the router: its files, a quiet session, the classifier's
// answer, and a model that records what each request asked for and reports
// `usage.context` tokens read from its cache.
function world(on: On, { status = 200, answers = {}, haiku = '', routes = ROUTES, own, files = {} }: Classifier = {}) {
  const sent: TurnStepInput[] = []
  const read: string[] = []
  const spawned: { subagentType: string; model?: string }[] = []
  const usage = { context: 0 }
  // Files by the end of their path, as the router left or will find them.
  const find = (path: string) => Object.keys(files).find(name => path.endsWith(name))
  const asked = { jev: 0, haiku: 0 }
  let answer = answers
  mock.clock(on)
  mock.env(on, { HOME: '/Users/sam' })
  on('fs.read', ($, e) => {
    read.push(e.path)
    if (e.path.includes('/plugins/data/')) return own === undefined ? { deny: 'no such file' } : { value: JSON.stringify(own) }
    if (e.path.endsWith('routes.json')) return { value: JSON.stringify(routes) }
    const name = find(e.path)
    return name === undefined ? { deny: 'no such file' } : { value: files[name]! }
  })
  on('fs.list', ($, e) => ({
    value: Object.keys(files)
      .filter(name => name.startsWith('logs/') && e.path.endsWith('logs'))
      .map(name => ({ name: name.slice('logs/'.length), kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false })),
  }))
  on('session.messages', () => ({ value: [] }))
  on('session.id', () => ({ value: 'this-session' }))
  on('fs.write', ($, e) => {
    files[find(e.path) ?? e.path.slice(e.path.lastIndexOf('logs/'))] = e.text
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('skill.prompt', ($, e) => ({ text: e.text }))
  on('http.fetch', () => {
    asked.jev += 1
    return { value: { status, ok: status === 200, headers: {}, text: JSON.stringify({ answers: answer }) } }
  })
  on('model.complete', () => {
    asked.haiku += 1
    const none = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
    return { value: { isAnswered: true, text: haiku, usage: none } }
  })
  on('agent.spawn', ($, e) => {
    spawned.push({ subagentType: e.subagentType, model: e.model })
    return { model: e.model ?? 'inherit', agentId: `agent-${spawned.length}` }
  })
  on('tool.call', () => ({ isError: true as const, text: 'exit 1', result: undefined }))
  on('turn.step', async function* ($, e) {
    sent.push(e)
    const counts = { input_tokens: 0, output_tokens: 1000, cache_read_input_tokens: usage.context, cache_creation_input_tokens: 0, model: e.model }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn' as const, usage: counts }
  })
  // The classifier's next answer, for a test that asks it more than once.
  const answering = (next: unknown) => {
    answer = next
  }
  return { sent, asked, files, spawned, usage, answering, read }
}

const jev = (choice: string, confidence: number, score: number, probabilities: Record<string, number> = { [choice]: 1 }) => ({
  task: { choice, confidence, probabilities },
  effort: { score, confidence },
})

let turns = 0

async function step($: Engine, request: Partial<TurnStepInput> = {}) {
  const stream = $.turn.step({ turnId: `turn-${turns++}`, index: 0, model: 'claude-opus-5-5', effort: 'high', messageCount: 2, ...request })
  for await (const _ of stream) {
    // the test's model answers nothing
  }
}

async function ask($: Engine, text: string, request: Partial<TurnStepInput> = {}) {
  await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
  await step($, request)
}

// What the Agent tool hands agent.spawn, less what each test says.
const spawn = ($: Engine, call: { prompt: string; subagentType: string; description?: string; model?: string }) =>
  $.agent.spawn({
    tool_use_id: 'tool-1',
    description: '',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: false,
    fork: false,
    ...call,
  })

const run = ($: Engine, args: string) =>
  $.command.run({ command: 'router', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

test('a rule routes without asking the classifier', async ($, on) => {
  const { sent, asked } = world(on)
  await ask($, 'ultrathink about the billing schema', { model: 'claude-sonnet-5-5' })
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'max' })
  expect(asked).toEqual({ jev: 0, haiku: 0 })
})

test("Jev's task rides on the turn's request", async ($, on) => {
  const { sent } = world(on, { answers: jev('build', 0.9, 1.2) })
  await ask($, 'add a --json flag')
  expect(sent[0]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'medium' })
})

test("a task's own effort is the least it runs at", async ($, on) => {
  const { sent } = world(on, { answers: jev('risky', 0.9, 0) })
  await ask($, 'rotate the signing keys')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'xhigh' })
})

test('an unsure answer leans to the task on the more capable model and the higher effort', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.2, 1.2, { answer: 0.45, build: 0.4, design: 0.15 }) })
  await ask($, 'look into the flaky checkout test')
  expect(sent[0]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high' })
})

test('the tasks on a stronger model, sharing upwardMass between them, move the route up', async ($, on) => {
  const answers = jev('build', 0.6, 0, { build: 0.55, design: 0.25, answer: 0.2 })
  const { sent } = world(on, { routes: { ...ROUTES, upwardMass: 0.25 }, answers })
  await ask($, 'make it faster')
  expect(sent[0]).toMatchObject({ model: 'claude-fable-5-2' })
})

test('below upwardMass, the likeliest task stands', async ($, on) => {
  const answers = jev('build', 0.6, 0, { build: 0.55, design: 0.25, answer: 0.2 })
  const { sent } = world(on, { routes: { ...ROUTES, upwardMass: 0.4 }, answers })
  await ask($, 'add a --json flag')
  expect(sent[0]).toMatchObject({ model: 'claude-sonnet-5-5' })
})

// Fable with a bar of its own: a kind on it must be named, and surely.
const SURE = { ...ROUTES, upwardMass: 0.25, models: ROUTES.models.map(one => (one.name === 'fable' ? { ...one, minConfidence: 0.5 } : one)) }

test('a kind on a model with its own minConfidence, named below it, runs on the model beneath', async ($, on) => {
  const { sent } = world(on, { routes: SURE, answers: jev('design', 0.36, 0, { design: 0.36, build: 0.34, answer: 0.3 }) })
  await ask($, 'rotate the key everywhere it is stored')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5' })
})

test('named at or above that minConfidence, the kind keeps its model', async ($, on) => {
  const { sent } = world(on, { routes: SURE, answers: jev('design', 0.55, 0, { design: 0.55, build: 0.45 }) })
  await ask($, 'what would it take to support Windows?')
  expect(sent[0]).toMatchObject({ model: 'claude-fable-5-2' })
})

test('upwardMass moves a route up to the model beneath one with its own minConfidence, never onto it', async ($, on) => {
  const { sent } = world(on, { routes: SURE, answers: jev('build', 0.6, 0, { build: 0.55, design: 0.25, answer: 0.2 }) })
  await ask($, 'make it faster')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5' })
})

// `risky` kept apart: Jev answers it yes or no beside the kind of job.
const APART = { ...ROUTES, tasks: ROUTES.tasks.map(task => (task.name === 'risky' ? { ...task, raiseAbove: 0.7 } : task)) }

test('a task kept apart is asked yes or no, and a yes raises the kind of job Jev named', async ($, on) => {
  const { sent } = world(on, { routes: APART, answers: { ...jev('build', 0.9, 0), 'apart:risky': { noul: 0.85 } } })
  await ask($, 'rotate the signing keys')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'xhigh' })
})

test('a task kept apart below its raiseAbove leaves the kind of job as Jev named it', async ($, on) => {
  const { sent } = world(on, { routes: APART, answers: { ...jev('build', 0.9, 0), 'apart:risky': { noul: 0.4 } } })
  await ask($, 'send the summary to the channel')
  expect(sent[0]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' })
})

test("a note from the harness keeps the route in force without asking the classifier", async ($, on) => {
  const events = '^\\s*<(bash-input|side-sessions-event)>'
  const { sent, asked } = world(on, { routes: { ...ROUTES, guards: { ...ROUTES.guards, events } }, answers: jev('answer', 0.9, 0) })
  await ask($, 'what does git stash pop do?')
  await ask($, '<side-sessions-event>None of the sessions you started is working now.</side-sessions-event>')
  expect(asked.jev).toBe(1)
  expect(sent[1]).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })
})

test('an atLeast rule raises what the classifier answers, after asking it', async ($, on) => {
  const { sent, asked } = world(on, { answers: jev('answer', 0.9, 0) })
  await ask($, 'what does the prod config set?')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
  expect(asked.jev).toBe(1)
})

test("the harness's own notes are no part of the prompt", async ($, on) => {
  const { sent } = world(on, { answers: jev('build', 0.9, 0) })
  await ask($, '<system-reminder>\nultrathink\n</system-reminder>\nadd a --json flag')
  expect(sent[0]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' })
})

test('a short follow-up keeps the route in force without asking the classifier', async ($, on) => {
  const { sent, asked } = world(on, { answers: jev('design', 0.9, 2) })
  await ask($, 'plan how the exporter should page through results')
  await ask($, 'yes')
  expect(asked.jev).toBe(1)
  expect(sent[1]).toMatchObject({ model: 'claude-fable-5-2', effort: 'high' })
})

test('a prompt too short to classify keeps the route in force, still raised by an atLeast rule', async ($, on) => {
  const { sent, asked } = world(on, { answers: jev('answer', 0.9, 0) })
  await ask($, 'what does git stash pop do?')
  await ask($, 'router pane')
  await ask($, 'check prod')
  expect(asked.jev).toBe(1)
  expect(sent[1]).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })
  expect(sent[2]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

test('a short question is still classified', async ($, on) => {
  const { asked } = world(on, { answers: jev('answer', 0.9, 0) })
  await ask($, 'what does git stash pop do?')
  await ask($, 'why flaky?')
  expect(asked.jev).toBe(2)
})

test('a failed classifier leaves the request as the session set it', async ($, on) => {
  const { sent } = world(on, { status: 401 })
  await ask($, 'add a --json flag')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

engineTest('without a TypeSafe key, Jev is never asked and the request runs as the session set it', async ($, on) => {
  const { sent, asked } = world(on, { answers: jev('build', 0.9, 1.2) })
  await ask($, 'add a --json flag')
  expect(asked.jev).toBe(0)
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

test("a step down that saves more than the switch costs happens, however long the conversation", async ($, on) => {
  const { sent, usage } = world(on, { answers: jev('answer', 0.9, 0) })
  usage.context = 50_000
  await step($, { messageCount: 590 })
  await ask($, 'what does git stash pop do?', { messageCount: 600 })
  expect(sent[1]).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })
})

test("a step down that wouldn't pay for its cache keeps the model and still takes the effort", async ($, on) => {
  const { sent, usage, files } = world(on, { answers: jev('build', 0.9, 0) })
  usage.context = 50_000
  await step($, { messageCount: 590 })
  await ask($, 'add a --json flag', { messageCount: 600 })
  expect(sent[1]).toMatchObject({ model: 'claude-opus-5-5', effort: 'low' })
  expect(files['logs/this-session.routes.jsonl']).toContain('model kept: switching would cost')
})

test('without prices, a long conversation keeps its model', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0), routes: { ...ROUTES, pricing: undefined } })
  await ask($, 'what does git stash pop do?', { messageCount: 200 })
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'low' })
})

test('more context than a model is trusted with keeps a stronger one', async ($, on) => {
  const { sent, usage } = world(on, { answers: jev('answer', 0.9, 0) })
  usage.context = 150_000
  await step($, { model: 'claude-sonnet-5-5' })
  await ask($, 'what does git stash pop do?', { model: 'claude-sonnet-5-5' })
  expect(sent[1]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' })
})

test('the same tier keeps the variant the session is on', async ($, on) => {
  const { sent } = world(on, { answers: jev('debug', 0.9, 3) })
  await ask($, 'find out why the export hangs', { model: 'claude-opus-5-5[1m]' })
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5[1m]', effort: 'xhigh' })
})

test('a pushback runs the next prompts a tier above the turn it answers, then lifts', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0) })
  await ask($, 'what does git stash pop do?')
  await ask($, "that's wrong, it drops the stash")
  await ask($, 'and git stash apply?')
  await ask($, 'and git stash list?')
  expect(sent.map(request => request.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'])
})

test('a turn that keeps failing moves up a tier for the rest of it', async ($, on) => {
  const { sent } = world(on, { answers: jev('build', 0.9, 0) })
  await $.prompt.submit({ text: 'add a --json flag', wait: false, origin: { kind: 'composer' } })
  const turn = { turnId: 'struggling', model: 'claude-opus-5-5', messageCount: 2 }
  const drain = async (index: number) => {
    for await (const _ of $.turn.step({ ...turn, index })) {
      // nothing to read
    }
  }
  await drain(0)
  for (let i = 0; i < 3; i++) await $.tool.call({ tool: 'Bash', command: 'false' })
  await drain(1)
  expect(sent.map(request => request.model)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5'])
})

test('/router floor holds a session at a model until lifted', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0) })
  await run($, 'floor sonnet')
  await ask($, 'what does git stash pop do?')
  await run($, 'floor off')
  await ask($, 'what does git stash list do?')
  expect(sent.map(request => request.model)).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5'])
})

test("an escalation that runs out leaves the person's own floor standing", async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0) })
  await run($, 'floor sonnet')
  await ask($, 'what does git stash pop do?')
  await ask($, "that's wrong, it drops the stash")
  await ask($, 'and git stash apply?')
  await ask($, 'and git stash list?')
  expect(sent.map(request => request.model)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5'])
})

test("a notification's turn stays on the last person's route", async ($, on) => {
  const { sent, asked } = world(on, { answers: jev('build', 0.9, 2) })
  await ask($, 'refactor the session reader')
  await $.prompt.submit({ text: 'Agent finished', wait: false, origin: { kind: 'task-notification' } })
  await step($)
  expect(asked.jev).toBe(1)
  expect(sent[1]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'high' })
})

test('a subagent of a listed type starts on its task, and its steps take its effort', async ($, on) => {
  const { sent, spawned, asked } = world(on)
  const { agentId } = await spawn($, { prompt: 'find where sessions are read', description: 'find session reader', subagentType: 'Explore' })
  await step($, { agentId, model: 'claude-haiku-5-5', effort: 'high' })
  expect(spawned[0]).toMatchObject({ subagentType: 'Explore', model: 'claude-haiku-5-5' })
  expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5', effort: 'medium' })
  expect(asked.jev).toBe(0)
})

test('any other subagent is classified on its own task', async ($, on) => {
  const { spawned } = world(on, { answers: jev('debug', 0.9, 2) })
  await spawn($, { prompt: 'find out why the export hangs', description: 'export hang', subagentType: 'general-purpose' })
  expect(spawned[0]).toMatchObject({ model: 'claude-opus-5-5' })
})

test("a subagent's named model is kept when it is stronger, raised when it is weaker", async ($, on) => {
  const { spawned } = world(on, { answers: jev('build', 0.9, 0) })
  await spawn($, { prompt: 'review this diff', subagentType: 'general-purpose', model: 'opus' })
  await spawn($, { prompt: 'write the migration', subagentType: 'general-purpose', model: 'haiku' })
  expect(spawned.map(one => one.model)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5'])
})

test('a subagent the router did not start keeps the model it was started with', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0) })
  await ask($, 'what does git stash pop do?', { agentId: 'agent-1', model: 'claude-sonnet-5-5', effort: 'medium' })
  expect(sent[0]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'medium' })
})

test('Haiku classifies when routes.json asks for it', async ($, on) => {
  const { sent, asked } = world(on, { routes: { ...ROUTES, classifier: 'haiku' }, haiku: 'build xhigh' })
  await ask($, 'add a --json flag')
  expect(sent[0]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'xhigh' })
  expect(asked).toEqual({ jev: 0, haiku: 1 })
})

test('/router off hands the session back', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0) })
  await ask($, 'what does git stash pop do?')
  await run($, 'off')
  await step($)
  expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })
  expect(sent[1]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

test('design routes to Fable', async ($, on) => {
  const { sent } = world(on, { answers: jev('design', 0.9, 2) })
  await ask($, 'plan how the exporter should page through results')
  expect(sent[0]).toMatchObject({ model: 'claude-fable-5-2', effort: 'high' })
})

test('a route on Fable never runs above its maxEffort', async ($, on) => {
  const { sent } = world(on, { answers: jev('design', 0.9, 3) })
  await ask($, 'weigh three ways to shard the session store')
  expect(sent[0]).toMatchObject({ model: 'claude-fable-5-2', effort: 'high' })
})

test('pushback on an Opus turn below xhigh thinks harder before moving to Fable; at xhigh it moves to Fable', async ($, on) => {
  const { sent } = world(on, { answers: jev('debug', 0.9, 2) })
  await ask($, 'find out why the export hangs')
  await ask($, "that's wrong, it hangs before the query")
  await ask($, "that's wrong, it still hangs")
  expect(sent.map(request => [request.model, request.effort])).toEqual([
    ['claude-opus-5-5', 'high'],
    ['claude-opus-5-5', 'xhigh'],
    ['claude-fable-5-2', 'high'],
  ])
})

test("running the orchestrate skill holds the session on Fable · high, and appends the models note to the skill's text", async ($, on) => {
  const { sent } = world(on, { answers: jev('build', 0.9, 0) })
  const { text } = await $.skill.prompt({ skill: 'orchestrate', text: 'Split the job into work items.' })
  await ask($, 'add a --json flag')
  await ask($, 'add a --csv flag')
  expect(text).toContain('Split the job into work items.\n\n## Models in force (Kore Model Router)')
  expect(text).toContain('This session: claude-fable-5-2 · high')
  expect(text).toContain('`model: "claude-opus-5-5"` and `effort: "high"`')
  expect(text).toContain('`Router: worker`')
  expect(text).toContain('never above opus')
  expect(sent.map(request => [request.model, request.effort])).toEqual([
    ['claude-fable-5-2', 'high'],
    ['claude-fable-5-2', 'high'],
  ])
})

test('a skill no role lists keeps its text as it was', async ($, on) => {
  world(on)
  const { text } = await $.skill.prompt({ skill: 'commit', text: 'Write the commit.' })
  expect(text).toBe('Write the commit.')
})

test('an orchestration phrase from the person holds the session on Fable · high', async ($, on) => {
  const { sent } = world(on, { answers: jev('build', 0.9, 0) })
  await ask($, 'fan this out across the three repos')
  await ask($, 'add a --json flag')
  expect(sent.map(request => [request.model, request.effort])).toEqual([
    ['claude-fable-5-2', 'high'],
    ['claude-fable-5-2', 'high'],
  ])
})

// A coordinating session's hand-off to the worker session it started.
const handOff = async ($: Engine, text: string) => {
  await $.prompt.submit({ text, wait: false, origin: { kind: 'coordinator' } })
  await step($)
}

test('a coordinator prompt holds a worker on Opus · high, is routed, and never runs above Opus even when its task is design', async ($, on) => {
  const { sent, asked, answering } = world(on, { answers: jev('build', 0.9, 0) })
  await handOff($, 'Build the exporter in src/export.ts.')
  answering(jev('design', 0.9, 2))
  await handOff($, 'Now plan how the importer should page.')
  expect(asked.jev).toBe(2)
  expect(sent.map(request => [request.model, request.effort])).toEqual([
    ['claude-opus-5-5', 'high'],
    ['claude-opus-5-5', 'high'],
  ])
})

test('a brief the desktop app delivers, its `Router: worker` line under the starting session\'s background, holds a worker too', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0) })
  await $.prompt.submit({
    text: 'Background (from the session that started this one):\nThe importer is being split in three.\n\nRouter: worker\n\nAdd paging to the importer.',
    wait: false,
    origin: { kind: 'sdk' },
  })
  await step($)
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

test('a mention of the router and a worker inside a sentence sets no role', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0) })
  await ask($, 'does the router: worker line need to come first?')
  expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5' })
})

test('a brief that opens `Router: worker` holds a worker on Opus · high from a person too', async ($, on) => {
  const { sent } = world(on, { answers: jev('design', 0.9, 2) })
  await ask($, 'Router: worker\nPlan how the importer should page.')
  await ask($, 'add a --json flag')
  expect(sent.map(request => [request.model, request.effort])).toEqual([
    ['claude-opus-5-5', 'high'],
    ['claude-opus-5-5', 'high'],
  ])
})

test("the person's own floor still goes above a role's ceiling", async ($, on) => {
  const { sent } = world(on, { answers: jev('design', 0.9, 2) })
  await handOff($, 'Plan how the importer should page.')
  await run($, 'floor fable')
  await ask($, 'and the exporter?')
  expect(sent.map(request => request.model)).toEqual(['claude-opus-5-5', 'claude-fable-5-2'])
})

test('while a role is set, the line under the prompt and /router name it', async ($, on) => {
  world(on, { answers: jev('build', 0.9, 0) })
  on('ui.render', { component: 'PromptHint' }, ($, e) => $.ui.resolve(e).Text({ dimColor: true, children: e.props.hint }))
  await run($, 'role orchestrator')
  await ask($, 'add a --json flag')
  const hint = await $.ui.mount({
    plugin: 'kore-model-router',
    surface: 'terminal',
    component: 'PromptHint',
    props: { isDraft: false, isWorking: false, hint: '? for shortcuts' },
  })
  expect((await hint.find({ key: 'router-line' }))?.props).toMatchObject({ label: 'router: fable · high [orchestrator]' })
  expect((await run($, '')).text).toContain('Role: orchestrator.')
})

test('setting a role writes a decision that says so, with the origin of each routed prompt', async ($, on) => {
  const { files } = world(on, { answers: jev('build', 0.9, 0) })
  await handOff($, 'Build the exporter in src/export.ts.')
  const lines = files['logs/this-session.routes.jsonl']!.trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
  expect(lines[0]).toMatchObject({ note: 'role: worker (a coordinator prompt)', origin: 'coordinator' })
  expect(lines[1]).toMatchObject({ ran: 'claude-opus-5-5 · high', origin: 'coordinator' })
})

test('/router role off lifts the role', async ($, on) => {
  const { sent } = world(on, { answers: jev('build', 0.9, 0) })
  await run($, 'role orchestrator')
  await ask($, 'add a --json flag')
  await run($, 'role off')
  await ask($, 'add a --csv flag')
  expect(sent.map(request => request.model)).toEqual(['claude-fable-5-2', 'claude-sonnet-5-5'])
})

test('/router floor off lifts a role too', async ($, on) => {
  const { sent } = world(on, { answers: jev('build', 0.9, 0) })
  await run($, 'role orchestrator')
  await ask($, 'add a --json flag')
  await run($, 'floor off')
  await ask($, 'add a --csv flag')
  expect(sent.map(request => request.model)).toEqual(['claude-fable-5-2', 'claude-sonnet-5-5'])
})

test('a subagent the router picks never runs above the ceiling', async ($, on) => {
  const { spawned } = world(on, { answers: jev('design', 0.9, 2) })
  await spawn($, { prompt: 'plan the storage migration', description: 'plan migration', subagentType: 'general-purpose' })
  expect(spawned[0]).toMatchObject({ model: 'claude-opus-5-5' })
})

test('a subagent the call named Fable is kept, at no more effort than Fable takes', async ($, on) => {
  const { sent, spawned } = world(on, { answers: jev('design', 0.9, 3) })
  const { agentId } = await spawn($, { prompt: 'plan the storage migration', subagentType: 'general-purpose', model: 'fable' })
  await step($, { agentId, model: 'claude-fable-5-2', effort: 'medium' })
  expect(spawned[0]).toMatchObject({ model: 'claude-fable-5-2' })
  expect(sent[0]).toMatchObject({ model: 'claude-fable-5-2', effort: 'high' })
})

test('a routes.json whose role names an unknown model is refused when read', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0), routes: { ...ROUTES, roles: { orchestrator: { model: 'gpt', effort: 'high' } } } })
  await ask($, 'what does git stash pop do?')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

// Starts a session, and keeps the toasts it shows.
async function start($: Engine, on: On) {
  const toasts: string[] = []
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('command.register', () => ({ value: undefined }))
  on('session.start', () => ({ cwd: '/tmp' }))
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  await $.session.start({ cwd: '/tmp' })
  return toasts
}

test('"enabled": false starts the session with the router off', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0), routes: { ...ROUTES, enabled: false } })
  const toasts = await start($, on)
  await ask($, 'what does git stash pop do?')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
  expect((await run($, '')).text).toContain('Router is off.')
  expect(toasts).toEqual(['Kore Model Router is off. /router on to turn it on.'])
})

test('/router on turns on a router that started off', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0), routes: { ...ROUTES, enabled: false } })
  await run($, 'on')
  await ask($, 'what does git stash pop do?')
  expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })
})

test('an own routes.json of one key turns the router on over a shipped "enabled": false', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0), routes: { ...ROUTES, enabled: false }, own: { enabled: true } })
  const toasts = await start($, on)
  await ask($, 'what does git stash pop do?')
  expect(sent[0]).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low' })
  expect(toasts).toEqual(['Kore Model Router is on. /router off to turn it off.'])
})

test('each key of an own routes.json replaces the shipped one, and the rest stay', async ($, on) => {
  const { sent, asked } = world(on, { own: { classifier: 'haiku' }, haiku: 'build xhigh' })
  await ask($, 'add a --json flag')
  expect(sent[0]).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'xhigh' })
  expect(asked).toEqual({ jev: 0, haiku: 1 })
})

test('an own routes.json is checked together with the shipped one', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0), own: { models: [{ name: 'opus', id: 'claude-opus-5-5' }] } })
  await ask($, 'what does git stash pop do?')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

test("run from its own folder, the router reads an own routes.json from Claude Code's data folder", async ($, on) => {
  const { read } = world(on, { files: { '.claude-plugin/marketplace.json': '{"name":"dk-tools"}' } })
  await ask($, 'add a --json flag')
  expect(read).toContain('/Users/sam/.claude/plugins/data/kore-model-router-dk-tools/routes.json')
})

test('a mistake in routes.json is reported, not run', async ($, on) => {
  const { sent } = world(on, { answers: jev('answer', 0.9, 0), routes: { ...ROUTES, tasks: [{ name: 'answer', model: 'gpt', effort: 'low', when: 'quick' }] } })
  await ask($, 'what does git stash pop do?')
  expect(sent[0]).toMatchObject({ model: 'claude-opus-5-5', effort: 'high' })
})

test('a session keeps every decision in a file of its own', async ($, on) => {
  const { files } = world(on, { answers: jev('build', 0.9, 1.2) })
  for (let i = 0; i < 205; i++) await ask($, `add flag number ${i}`)
  expect(Object.keys(files)).toEqual(['logs/this-session.routes.jsonl'])
  expect(files['logs/this-session.routes.jsonl']!.trim().split('\n')).toHaveLength(205)
})

test('/router savings adds up every session', async ($, on) => {
  const price = { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 }
  const turn = (sessionId: string, at: string) =>
    `${JSON.stringify({ at, sessionId, prompt: 'p', session: 'claude-opus-5-5', ran: 'claude-haiku-5-5', tokens: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } })}\n`
  world(on, {
    routes: { ...ROUTES, pricing: { 'claude-haiku-5-5': price, 'claude-opus-5-5': { ...price, input: 5 } } },
    files: {
      'routes.spend.jsonl': turn('old', '2026-10-01T00:00:00.000Z'),
      'logs/one.spend.jsonl': turn('one', '2026-10-02T00:00:00.000Z') + turn('one', '2026-10-03T00:00:00.000Z'),
      'logs/two.spend.jsonl': turn('two', '2026-10-04T00:00:00.000Z'),
      'logs/two.routes.jsonl': '{"at":"2026-10-04T00:00:00.000Z","prompt":"p"}\n',
    },
  })
  const { text } = await run($, 'savings')
  expect(text).toContain('since 2026-10-01, over 4 turns')
  expect(text).toContain('router $4.00  vs  $20.00')
  expect(text).toContain('ran on: haiku 4 ($4.00)')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a collapsed row shows only the first line of its prompt (${surface})`, async ($, on) => {
    world(on, { answers: jev('build', 0.9, 1.2) })
    await ask($, 'add a --json flag\nyes since it hits a zoho line\nyes they should be turned off')
    const pane = await $.ui.mount({
      plugin: 'kore-model-router',
      surface,
      component: 'Pane',
      requestId: 'router',
      props: { title: 'Kore Model Router', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
    })
    expect(await pane.find({ text: 'add a --json flag' })).toBeDefined()
    expect(await pane.find({ text: /zoho/ })).toBeUndefined()
    const [toggle] = await pane.findAll({ type: 'Button', text: /sonnet · medium/ })
    await pane.press({ key: toggle!.key! })
    expect(await pane.find({ text: /zoho/ })).toBeDefined()
  })
}

for (const surface of ['terminal', 'desktop'] as const) {
  test(`the pane's rows open to every field and close again (${surface})`, async ($, on) => {
    world(on, { answers: jev('build', 0.9, 1.2) })
    await ask($, 'add a --json flag to the export command so the CI job can read its output')
    const pane = await $.ui.mount({
      plugin: 'kore-model-router',
      surface,
      component: 'Pane',
      requestId: 'router',
      props: { title: 'Kore Model Router', isFocused: true, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
    })
    const [toggle] = await pane.findAll({ type: 'Button', text: /sonnet · medium/ })
    expect(await pane.find({ text: 'Decided by:' })).toBeUndefined()
    await pane.press({ key: toggle!.key! })
    expect(await pane.find({ text: 'Decided by:' })).toBeDefined()
    expect(await pane.find({ text: /jev, build, 90% sure/ })).toBeDefined()
    expect(await pane.find({ text: 'add a --json flag to the export command so the CI job can read its output' })).toBeDefined()
    await pane.press({ key: 'close-all' })
    expect(await pane.find({ text: 'Decided by:' })).toBeUndefined()
  })
}

for (const surface of ['terminal', 'vscode'] as const) {
  test(`clicking the router's line under the prompt opens its pane, and again closes it (${surface})`, async ($, on) => {
    world(on, { answers: jev('build', 0.9, 1.2) })
    const opened: string[] = []
    const closed: string[] = []
    on('ui.open', ($, e) => {
      opened.push(e.id)
      return { value: { isPlaced: true as const } }
    })
    on('ui.close', ($, e) => {
      closed.push(e.id)
      return { value: undefined }
    })
    on('ui.panes', () => ({
      value: opened.length > closed.length ? [{ id: 'router', title: 'Kore Model Router', isShown: true, isFocused: true, isPlaced: true }] : [],
    }))
    // The engine's own hint line, which the router's sits beside.
    on('ui.render', { component: 'PromptHint' }, ($, e) => $.ui.resolve(e).Text({ dimColor: true, children: e.props.hint }))
    await ask($, 'add a --json flag')
    const hint = await $.ui.mount({
      plugin: 'kore-model-router',
      surface,
      component: 'PromptHint',
      props: { isDraft: false, isWorking: false, hint: '? for shortcuts' },
    })
    expect((await hint.find({ key: 'router-line' }))?.props).toMatchObject({ label: 'router: sonnet · medium' })
    expect(await hint.find({ text: '? for shortcuts' })).toBeDefined()
    await hint.press({ key: 'router-line' })
    expect(opened).toEqual(['router'])
    await hint.press({ key: 'router-line' })
    expect(closed).toEqual(['router'])
  })
}

for (const surface of ['terminal', 'vscode'] as const) {
  test(`the line under the prompt follows each new route (${surface})`, async ($, on) => {
    const { answering } = world(on, { answers: jev('build', 0.9, 1.2) })
    on('ui.render', { component: 'PromptHint' }, ($, e) => $.ui.resolve(e).Text({ dimColor: true, children: e.props.hint }))
    await ask($, 'add a --json flag')
    const hint = await $.ui.mount({
      plugin: 'kore-model-router',
      surface,
      component: 'PromptHint',
      props: { isDraft: false, isWorking: false, hint: '? for shortcuts' },
    })
    expect((await hint.find({ key: 'router-line' }))?.props).toMatchObject({ label: 'router: sonnet · medium' })
    answering(jev('debug', 0.95, 2))
    await ask($, 'the export crashes on an empty table, find out why')
    expect((await hint.find({ key: 'router-line' }))?.props).toMatchObject({ label: expect.stringMatching(/^router: opus/) })
  })
}

test('the desktop shows the route under its input bar, beside the mode labels, and follows each new route', async ($, on) => {
  const { answering } = world(on, { answers: jev('build', 0.9, 1.2) })
  const opened: string[] = []
  on('ui.open', ($, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true as const } }
  })
  on('ui.panes', () => ({ value: [] }))
  // The engine's own mode labels, which the router's button sits beside.
  on('ui.render', { component: 'SessionMode' }, ($, e) => $.ui.resolve(e).Text({ dimColor: true, children: e.props.modes.join(' & ') }))
  await ask($, 'add a --json flag')
  const footer = await $.ui.mount({
    plugin: 'kore-model-router',
    surface: 'desktop',
    component: 'SessionMode',
    props: { modes: ['focus'] },
  })
  expect((await footer.find({ key: 'router-line' }))?.props).toMatchObject({ label: 'router: sonnet · medium' })
  expect(await footer.find({ text: 'focus' })).toBeDefined()
  await footer.press({ key: 'router-line' })
  expect(opened).toEqual(['router'])
  answering(jev('debug', 0.95, 2))
  await ask($, 'the export crashes on an empty table, find out why')
  expect((await footer.find({ key: 'router-line' }))?.props).toMatchObject({ label: expect.stringMatching(/^router: opus/) })
})

test("the terminal's mode labels are left to the engine, since its hint line shows the route", async ($, on) => {
  world(on, { answers: jev('build', 0.9, 1.2) })
  on('ui.render', { component: 'SessionMode' }, ($, e) => $.ui.resolve(e).Text({ dimColor: true, children: e.props.modes.join(' & ') }))
  await ask($, 'add a --json flag')
  const footer = await $.ui.mount({
    plugin: 'kore-model-router',
    surface: 'terminal',
    component: 'SessionMode',
    props: { modes: ['focus'] },
  })
  expect(await footer.find({ key: 'router-line' })).toBeUndefined()
  expect(await footer.find({ text: 'focus' })).toBeDefined()
})

test('the desktop shows the route once: beside the mode labels, not again on the line under the prompt', async ($, on) => {
  world(on, { answers: jev('build', 0.9, 1.2) })
  on('ui.render', { component: 'PromptHint' }, ($, e) => $.ui.resolve(e).Text({ dimColor: true, children: e.props.hint }))
  await ask($, 'add a --json flag')
  const hint = await $.ui.mount({
    plugin: 'kore-model-router',
    surface: 'desktop',
    component: 'PromptHint',
    props: { isDraft: false, isWorking: false, hint: '? for shortcuts' },
  })
  expect(await hint.find({ key: 'router-line' })).toBeUndefined()
  expect(await hint.find({ text: '? for shortcuts' })).toBeDefined()
})

test('/router open opens the pane, as /router pane does', async ($, on) => {
  world(on)
  const opened: string[] = []
  on('ui.open', ($, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true as const } }
  })
  const { text } = await run($, 'open')
  expect(text).toBe('Router pane opened.')
  expect(opened).toEqual(['router'])
})
