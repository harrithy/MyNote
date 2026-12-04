/**
 * Offline harness for the session-auto-archive host plugin: builds a fake
 * Cordis context, captures the registered tool definition, and exercises the
 * archive decision table without a running DSH host.
 */
import { mkdir, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from './session-auto-archive/index.js'

const DAY = 86_400_000
const now = Date.now()
const root = join(tmpdir(), `dsh-auto-archive-test-${now}`)
await mkdir(root, { recursive: true })
// Keep the plugin's DSH_HOME fallback away from the real installation.
process.env.DSH_HOME = join(root, 'dsh-home')

/** Create one fake stored-session artifact and set its last-write time. */
async function artifact(id, ageDays) {
  const path = join(root, `${id}.jsonl.zstd`)
  await writeFile(path, 'artifact')
  const when = new Date(now - ageDays * DAY)
  await utimes(path, when, when)
  return path
}

const oldArtifact = await artifact('session-old', 40)
const recentArtifact = await artifact('session-recent', 2)
const pinnedArtifact = await artifact('session-pinned', 45)
const busyArtifact = await artifact('session-busy', 45)
const alreadyArtifact = await artifact('session-already', 60)

const snapshots = [
  { header: { id: 'session-old', createdAt: now - 100 * DAY, cwd: 'D:\\proj' } },
  { header: { id: 'session-recent', createdAt: now - 40 * DAY, cwd: 'D:\\proj' } },
  { header: { id: 'session-new', createdAt: now - 5 * DAY, cwd: 'D:\\proj' } },
  { header: { id: 'session-pinned', createdAt: now - 100 * DAY } },
  { header: { id: 'session-busy', createdAt: now - 100 * DAY } },
  { header: { id: 'session-already', createdAt: now - 100 * DAY } },
  { header: { id: 'session-child', createdAt: now - 100 * DAY, origin: 'subagent' } },
]
const paths = new Map([
  ['session-old', oldArtifact],
  ['session-recent', recentArtifact],
  ['session-pinned', pinnedArtifact],
  ['session-busy', busyArtifact],
  ['session-already', alreadyArtifact],
])

/** Build a fake plugin context and return the registered tool definition. */
function fakeContext(overrides = {}) {
  const tools = []
  const archiveCalls = []
  const archived = new Set(['session-already'])
  const ctx = {
    tools: {
      register(definition) {
        tools.push(definition)
        return () => {}
      },
    },
    workspaceRegistry: {
      get archivedSessionIds() {
        return [...archived]
      },
      get pinnedSessionIds() {
        return ['session-pinned']
      },
      async archiveSession(id) {
        if (id === 'session-busy') {
          const error = new Error('still running')
          error.name = 'WorkspaceActiveSessionError'
          error.activity = [{ kind: 'turn' }, { kind: 'schedule', items: [{ id: 's1' }] }]
          throw error
        }
        archiveCalls.push(id)
        archived.add(id)
      },
    },
    sessionPersistence: {
      async list() {
        return snapshots
      },
      async resolveCurrentLog(id) {
        return paths.get(id)
      },
      async open() {
        throw new Error('open must not be reached while resolveCurrentLog answers')
      },
    },
    ...overrides,
  }
  apply(ctx, {})
  const [tool] = tools
  if (tool === undefined) throw new Error('plugin did not register a tool')
  return { tool, archiveCalls, archived }
}

const { tool, archiveCalls, archived } = fakeContext()
const run = (args) => tool.execute(args, { signal: undefined })

// 1) Dry run reports candidates without touching the archive set.
const dry = await run({ dry_run: true })
const dryCandidateIds = dry.archived.map((entry) => entry.sessionId).sort()
if (dryCandidateIds.join(',') !== 'session-busy,session-old') {
  throw new Error(`dry run candidates mismatch: ${dryCandidateIds.join(',')}`)
}
if (archiveCalls.length !== 0) throw new Error('dry run must not archive')
if (!dry.archived.every((entry) => entry.ageDays >= 40)) throw new Error('dry run ages wrong')

// 2) Real run archives only the eligible session; busy/pinned are skipped.
const real = await run({})
if (JSON.stringify(archiveCalls) !== JSON.stringify(['session-old'])) {
  throw new Error(`unexpected archive calls: ${archiveCalls.join(',')}`)
}
const realArchived = real.archived.map((entry) => entry.sessionId)
if (realArchived.join(',') !== 'session-old') throw new Error(`unexpected archived: ${realArchived.join(',')}`)
const skipped = new Map(real.skipped.map((entry) => [entry.sessionId, entry.reason]))
if (skipped.get('session-pinned') !== 'pinned') throw new Error('pinned session was not skipped as pinned')
if (!String(skipped.get('session-busy')).startsWith('active: running turn')) {
  throw new Error(`busy session reason wrong: ${skipped.get('session-busy')}`)
}
if (real.scanned !== snapshots.length) throw new Error('scanned count wrong')
if (typeof real.archived[0].lastActiveAt !== 'string') throw new Error('lastActiveAt missing')
if (real.archived[0].cwd !== 'D:\\proj') throw new Error('cwd should be reported')
if (!archived.has('session-old')) throw new Error('fake archive set not updated')

// 3) Pinned inclusion is opt-in.
const includePinned = await run({ include_pinned: true, dry_run: true })
const includeIds = includePinned.archived.map((entry) => entry.sessionId)
if (!includeIds.includes('session-pinned')) throw new Error('include_pinned did not include pinned session')

// 4) Idempotence: an already archived session never appears.
if (dry.archived.some((entry) => entry.sessionId === 'session-already')) {
  throw new Error('already archived session was reported')
}

// 5) Fallback path: no resolveCurrentLog -> read the last logged event.
const fallbackCtx = fakeContext({
  sessionPersistence: {
    async list() {
      return [{ header: { id: 'session-log-time', createdAt: now - 90 * DAY } }]
    },
    async open() {
      return {
        async read() {
          return { events: [{ seq: 0, time: now - 50 * DAY, type: 'x', data: {} }, { seq: 1, time: now - 48 * DAY, type: 'y', data: {} }] }
        },
        async close() {},
      }
    },
  },
})
const fallback = await fallbackCtx.tool.execute({}, {})
if (fallback.archived.map((entry) => entry.sessionId).join(',') !== 'session-log-time') {
  throw new Error('fallback last-event read failed')
}
if (fallback.archived[0].ageDays !== 48) throw new Error(`fallback age wrong: ${fallback.archived[0].ageDays}`)

// 6) Argument validation.
let invalidRejected = false
try {
  await run({ older_than_days: 0 })
} catch (error) {
  invalidRejected = /older_than_days/.test(String(error.message))
}
if (!invalidRejected) throw new Error('invalid older_than_days was not rejected')

// 7) A session created within the window is never read or archived.
const youngCtx = fakeContext({
  sessionPersistence: {
    async list() {
      return [{ header: { id: 'session-young', createdAt: now - DAY } }]
    },
    async resolveCurrentLog() {
      throw new Error('must not resolve a young session')
    },
  },
})
const young = await youngCtx.tool.execute({}, {})
if (young.archived.length !== 0) throw new Error('young session wrongly archived')

// 8) Historical-generation sessions: the root scan supplies activity without
//    decoding the log, even when resolveCurrentLog cannot name their artifact.
const layoutHome = join(root, 'layout-home')
const layoutUuid = '11111111-1111-4111-8111-111111111111'
const layoutId = `session-${layoutUuid}`
const layoutProject = join(layoutHome, 'sessions', '--D-yin-proj--')
const layoutSessionDir = join(layoutProject, `session-${layoutUuid}`)
await mkdir(layoutSessionDir, { recursive: true })
const layoutArtifact = join(layoutSessionDir, 'session.jsonl.zstd')
await writeFile(layoutArtifact, 'historical artifact')
await utimes(layoutArtifact, new Date(now - 50 * DAY), new Date(now - 50 * DAY))
const resolveCalls = []
const layoutCtx = fakeContext({
  sessionPersistence: {
    async list() {
      return [{ header: { id: layoutId, createdAt: now - 120 * DAY, cwd: 'D:\\proj' } }]
    },
    async resolveCurrentLog(id) {
      resolveCalls.push(id)
      // Only the root probe resolves; the candidate's own artifact path must
      // never be requested because the scan already answered.
      return id === layoutId && resolveCalls.length > 1 ? undefined : layoutArtifact
    },
    async open() {
      throw new Error('index hit must avoid decoding the session log')
    },
  },
})
const layout = await layoutCtx.tool.execute({})
if (layout.archived.map((entry) => entry.sessionId).join(',') !== layoutId) {
  throw new Error(`root-scan activity failed: ${JSON.stringify(layout)}`)
}
if (layout.archived[0].ageDays !== 50) throw new Error(`root-scan age wrong: ${layout.archived[0].ageDays}`)
if (resolveCalls.length !== 1) throw new Error(`expected one root probe, saw ${resolveCalls.length} resolve calls`)

console.log('all session-auto-archive harness checks passed')
console.log('dry-run summary:', JSON.stringify(dry.archived.map(({ sessionId, ageDays }) => ({ sessionId, ageDays }))))
console.log('real-run summary:', JSON.stringify({ archived: realArchived, skipped: Object.fromEntries(skipped) }))
