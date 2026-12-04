/**
 * Host half of the `session-auto-archive` bundle.
 *
 * Registers one model-facing tool, `archive_old_sessions`, that hides DSH
 * sessions (conversations) whose last recorded activity is older than a
 * threshold by adding them to the workspace registry's durable archive set.
 *
 * The workspace registry owns that set: this plugin never rewrites
 * `workspace.json` itself. Every change goes through
 * `ctx.workspaceRegistry.archiveSession()`, which persists the archive set and
 * publishes the workspace projection update, so the Web UI hides the session
 * immediately while its full history stays on disk and restorable from the
 * archived sessions list.
 *
 * Last activity is read from the stored session artifact's write time:
 * 1. one directory scan of the JSONL sessions root, derived from a resolvable
 *    current artifact path, gives every session's newest artifact mtime — this
 *    covers current and historical storage generations without decoding logs;
 * 2. sessions the scan cannot see fall back to the persistence backend's
 *    `resolveCurrentLog()` path plus `stat()`;
 * 3. only if both are unavailable does the tool read the last logged event
 *    through the persistence contract.
 * Sessions whose header `createdAt` is inside the window are skipped before any
 * of that work happens.
 *
 * Safety rules, all reported in the result:
 * - already archived sessions are ignored (idempotent);
 * - subagent child sessions are skipped (they never appear in conversation
 *   lists);
 * - pinned sessions are skipped unless `include_pinned` is true;
 * - sessions with running work (turn, subagent, job, or schedule reminder) are
 *   refused by the registry and reported as skipped; this tool never stops
 *   anything.
 */

import { readdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

/** Milliseconds in one day. */
const DAY_MS = 86_400_000
/** Default inactivity window, in days. */
const DEFAULT_OLDER_THAN_DAYS = 30
/** Smallest accepted inactivity window, in days. */
const MIN_OLDER_THAN_DAYS = 1
/** Largest accepted inactivity window, in days. */
const MAX_OLDER_THAN_DAYS = 3650
/** Sample sessions probed for a resolvable artifact path. */
const ROOT_PROBE_LIMIT = 12
/** Bounds for the sessions-root scan, guarding against a wrong derived root. */
const MAX_PROJECT_DIRS = 256
const MAX_SESSION_DIRS = 4096
/** Fallback guard: do not decode whole logs at or above this artifact size. */
const LARGE_ARTIFACT_BYTES = 16 * 1024 * 1024
/** Archived ids named in the rendered tool summary. */
const SUMMARY_ID_LIMIT = 20

/** Session artifact suffix used by the shipped JSONL persistence backend. */
const ARTIFACT_SUFFIX = '.jsonl.zstd'
/** Session directory naming: `session-<uuid>` (current) or bare `<uuid>` (older). */
const SESSION_DIRECTORY_PATTERN =
  /^(?:session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Human labels for the activity families the archive admission can report. */
const ACTIVITY_LABELS = {
  turn: 'running turn',
  subagent: 'running subagent',
  job: 'running background job',
  schedule: 'active schedule reminder',
}

/** Tool name, also used in the bundled README and plugin description. */
const TOOL_NAME = 'archive_old_sessions'

export const name = 'session-auto-archive'
export const inject = ['tools', 'workspaceRegistry', 'sessionPersistence']

/**
 * Register the archive tool on the Host tool registry.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 */
export function apply(ctx) {
  ctx.tools.register({
    name: TOOL_NAME,
    description: [
      'Archive DSH sessions (conversations) whose last recorded activity is older than `older_than_days` days.',
      "It always covers every workspace (project folder) and every ungrouped session in this DSH profile, not only the current session's working directory.",
      'Archiving hides a session from the workspace conversation lists while keeping its full history; it stays restorable from the archived sessions list.',
      'Pinned sessions are skipped unless `include_pinned` is true, and subagent child sessions are always skipped.',
      'Sessions with running work (a turn, subagent, background job, or schedule reminder) are refused by DSH and reported in `skipped`; nothing is stopped.',
      'Already archived sessions are ignored. Use `dry_run` to preview the candidates without changing anything.',
      'The result reports `scanned`, `archived`, and `skipped` with per-session ids, ages, and reasons.',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        older_than_days: {
          type: 'integer',
          description: `Archive sessions whose last activity is older than this many days (1-${MAX_OLDER_THAN_DAYS}). Defaults to ${DEFAULT_OLDER_THAN_DAYS}.`,
        },
        dry_run: {
          type: 'boolean',
          description: 'Report what would be archived without writing the archive set. Defaults to false.',
        },
        include_pinned: {
          type: 'boolean',
          description: 'Also archive pinned sessions. Defaults to false, which keeps every pinned session visible.',
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['thresholdDays', 'dryRun', 'scanned', 'archived', 'skipped'],
        properties: {
          thresholdDays: {
            type: 'integer',
            description: 'Inactivity window used by this call, in days.',
          },
          dryRun: {
            type: 'boolean',
            description: 'Whether this call only reported candidates.',
          },
          scanned: {
            type: 'integer',
            description: 'Stored sessions examined.',
          },
          archived: {
            type: 'array',
            description: 'Sessions archived by this call (candidates when `dryRun` is true).',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['sessionId', 'lastActiveAt', 'ageDays'],
              properties: {
                sessionId: { type: 'string' },
                lastActiveAt: { type: 'string', description: 'ISO-8601 instant of the last recorded activity.' },
                ageDays: { type: 'integer', description: 'Whole days since the last recorded activity.' },
                cwd: { type: 'string', description: 'Working directory recorded in the session header.' },
              },
            },
          },
          skipped: {
            type: 'array',
            description: 'Sessions examined but not archived, with the reason.',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['sessionId', 'reason'],
              properties: {
                sessionId: { type: 'string' },
                reason: { type: 'string' },
                lastActiveAt: { type: 'string' },
                ageDays: { type: 'integer' },
              },
            },
          },
        },
      },
      render: (_args, value) => [{ type: 'text', text: renderSummary(value) }],
    },
    execute: (args, exec) => archiveOldSessions(ctx, args, exec),
  })
}

/**
 * Archive every stored session that has been inactive for longer than the
 * requested window.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {unknown} rawArgs - model-provided arguments, normalized below.
 * @param {{ signal?: AbortSignal } | undefined} exec - execution context.
 * @returns {Promise<object>} the structured tool result.
 */
async function archiveOldSessions(ctx, rawArgs, exec) {
  const options = normalizeOptions(rawArgs)
  const registry = ctx.workspaceRegistry
  const persistence = ctx.sessionPersistence
  const now = Date.now()
  const cutoff = now - options.olderThanDays * DAY_MS
  const archivedIds = new Set(registry.archivedSessionIds)
  const pinnedIds = new Set(registry.pinnedSessionIds)
  const snapshots = await persistence.list()
  const archived = []
  const skipped = []
  const candidates = []

  for (const snapshot of snapshots) {
    const header = snapshot.header
    const sessionId = header.id

    // Already hidden: nothing to do, nothing to report.
    if (archivedIds.has(sessionId)) continue
    // Subagent children never render as conversation rows.
    if (header.origin === 'subagent') continue
    // A session cannot have been inactive longer than it has existed.
    if (typeof header.createdAt === 'number' && header.createdAt >= cutoff) continue
    if (pinnedIds.has(sessionId) && !options.includePinned) {
      skipped.push({ sessionId, reason: 'pinned' })
      continue
    }
    candidates.push(snapshot)
  }

  const artifactIndex = candidates.length > 0 ? await buildArtifactActivityIndex(ctx, snapshots) : undefined

  for (const snapshot of candidates) {
    if (exec?.signal?.aborted) throw new Error(`${TOOL_NAME} was cancelled`)
    const header = snapshot.header
    const sessionId = header.id
    const activity = await readLastActivity(ctx, snapshot, artifactIndex)
    if (activity.ms === undefined) {
      skipped.push({ sessionId, reason: activity.reason })
      continue
    }
    if (activity.ms >= cutoff) continue

    const lastActiveAt = new Date(activity.ms).toISOString()
    const ageDays = Math.max(0, Math.floor((now - activity.ms) / DAY_MS))
    const record = {
      sessionId,
      lastActiveAt,
      ageDays,
      ...(typeof header.cwd === 'string' && header.cwd.length > 0 ? { cwd: header.cwd } : {}),
    }

    if (options.dryRun) {
      archived.push(record)
      continue
    }

    try {
      await registry.archiveSession(sessionId)
      archived.push(record)
    } catch (error) {
      skipped.push({ ...record, reason: describeArchiveError(error) })
    }
  }

  archived.sort((left, right) => right.ageDays - left.ageDays)
  skipped.sort((left, right) => left.sessionId.localeCompare(right.sessionId))

  return {
    thresholdDays: options.olderThanDays,
    dryRun: options.dryRun,
    scanned: snapshots.length,
    archived,
    skipped,
  }
}

/**
 * Normalize model-provided arguments; native function-call JSON reaches the
 * tool without schema validation, so bounds are enforced here.
 * @param {unknown} rawArgs - arguments as produced by the model.
 * @returns {{ olderThanDays: number, dryRun: boolean, includePinned: boolean }} normalized options.
 */
function normalizeOptions(rawArgs) {
  const args = rawArgs !== null && typeof rawArgs === 'object' ? rawArgs : {}
  let olderThanDays = DEFAULT_OLDER_THAN_DAYS
  const rawOlderThanDays = args.older_than_days
  if (rawOlderThanDays !== undefined && rawOlderThanDays !== null) {
    const numeric = typeof rawOlderThanDays === 'string' ? Number(rawOlderThanDays) : rawOlderThanDays
    if (!Number.isInteger(numeric) || numeric < MIN_OLDER_THAN_DAYS || numeric > MAX_OLDER_THAN_DAYS) {
      throw new Error(
        `older_than_days must be an integer between ${MIN_OLDER_THAN_DAYS} and ${MAX_OLDER_THAN_DAYS}`,
      )
    }
    olderThanDays = numeric
  }
  return {
    olderThanDays,
    dryRun: args.dry_run === true,
    includePinned: args.include_pinned === true,
  }
}

/**
 * Build a session-id → newest-artifact-mtime index by scanning the JSONL
 * sessions root once.
 *
 * The root is derived from an artifact path the persistence backend resolves
 * for a sample session (`<root>/<project>/<session-dir>/<artifact>`), so the
 * scan follows the layout the backend actually uses; when no sample resolves,
 * the shipped `<DSH_HOME>/sessions` location is tried. Any failure or shape
 * surprise returns `undefined` and the caller falls back per session, so a
 * layout change only costs the fast path, never correctness.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {readonly object[]} snapshots - listed stored sessions.
 * @returns {Promise<Map<string, number> | undefined>} artifact mtimes by session id.
 */
async function buildArtifactActivityIndex(ctx, snapshots) {
  const root = await deriveSessionsRoot(ctx, snapshots)
  if (root === undefined) return undefined

  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch {
    return undefined
  }

  const index = new Map()
  for (const project of projects.slice(0, MAX_PROJECT_DIRS)) {
    if (!project.isDirectory()) continue
    const projectPath = join(root, project.name)
    let sessions
    try {
      sessions = await readdir(projectPath, { withFileTypes: true })
    } catch {
      continue
    }
    for (const session of sessions.slice(0, MAX_SESSION_DIRS)) {
      if (!session.isDirectory()) continue
      const sessionId = sessionIdFromDirectoryName(session.name)
      if (sessionId === undefined) continue
      const directory = join(projectPath, session.name)
      let files
      try {
        files = await readdir(directory, { withFileTypes: true })
      } catch {
        continue
      }
      let newest
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith(ARTIFACT_SUFFIX)) continue
        try {
          const info = await stat(join(directory, file.name))
          if (newest === undefined || info.mtimeMs > newest) newest = info.mtimeMs
        } catch {
          // An artifact that vanished mid-scan simply does not contribute.
        }
      }
      if (newest !== undefined) index.set(sessionId, newest)
    }
  }
  return index
}

/**
 * Resolve the JSONL sessions root this Host persists to.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {readonly object[]} snapshots - listed stored sessions.
 * @returns {Promise<string | undefined>} absolute sessions root.
 */
async function deriveSessionsRoot(ctx, snapshots) {
  const persistence = ctx.sessionPersistence
  const resolveCurrentLog = persistence.resolveCurrentLog
  if (typeof resolveCurrentLog === 'function') {
    for (const snapshot of snapshots.slice(0, ROOT_PROBE_LIMIT)) {
      let artifactPath
      try {
        artifactPath = await resolveCurrentLog.call(persistence, snapshot.header.id)
      } catch {
        continue
      }
      const root = sessionsRootFromArtifactPath(artifactPath)
      if (root !== undefined) return root
    }
  }
  const home = process.env.DSH_HOME
  if (typeof home === 'string' && home.length > 0) {
    const candidate = join(home, 'sessions')
    try {
      if ((await stat(candidate)).isDirectory()) return candidate
    } catch {
      // Missing shipped location: no scan, per-session fallbacks still apply.
    }
  }
  return undefined
}

/**
 * Derive a sessions root from one resolved artifact path, requiring the path
 * shape `<root>/<project>/<session-dir>/<artifact>`.
 * @param {unknown} artifactPath - path returned by `resolveCurrentLog`.
 * @returns {string | undefined} sessions root.
 */
function sessionsRootFromArtifactPath(artifactPath) {
  if (typeof artifactPath !== 'string' || artifactPath.length === 0) return undefined
  if (!basename(artifactPath).endsWith(ARTIFACT_SUFFIX)) return undefined
  const sessionDirectory = dirname(artifactPath)
  if (!SESSION_DIRECTORY_PATTERN.test(basename(sessionDirectory))) return undefined
  const projectDirectory = dirname(sessionDirectory)
  const root = dirname(projectDirectory)
  return root === projectDirectory ? undefined : root
}

/**
 * Map a session directory name to its session id.
 * @param {string} directoryName - session directory name.
 * @returns {string | undefined} session id.
 */
function sessionIdFromDirectoryName(directoryName) {
  if (!SESSION_DIRECTORY_PATTERN.test(directoryName)) return undefined
  return directoryName.startsWith('session-') ? directoryName : `session-${directoryName}`
}

/**
 * Resolve when the session last changed.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context.
 * @param {{ header: { id: string, createdAt: number }, sizeBytes?: number }} snapshot - listed session.
 * @param {Map<string, number> | undefined} artifactIndex - root scan result.
 * @returns {Promise<{ ms?: number, reason?: string }>} last-activity instant, or why it is unknown.
 */
async function readLastActivity(ctx, snapshot, artifactIndex) {
  const sessionId = snapshot.header.id

  if (artifactIndex !== undefined) {
    const indexed = artifactIndex.get(sessionId)
    if (typeof indexed === 'number') return { ms: indexed }
  }

  const persistence = ctx.sessionPersistence
  const resolveCurrentLog = persistence.resolveCurrentLog
  if (typeof resolveCurrentLog === 'function') {
    try {
      const path = await resolveCurrentLog.call(persistence, sessionId)
      if (typeof path === 'string' && path.length > 0) {
        const info = await stat(path)
        return { ms: info.mtimeMs }
      }
    } catch {
      // Fall through to the contract read below.
    }
  }

  if (typeof snapshot.sizeBytes === 'number' && snapshot.sizeBytes >= LARGE_ARTIFACT_BYTES) {
    return { reason: 'activity unknown: session log is too large to inspect' }
  }

  let handle
  try {
    handle = await persistence.open(sessionId, 'read')
  } catch (error) {
    return { reason: `activity unknown: ${messageOf(error)}` }
  }
  try {
    const read = await handle.read()
    const last = read.events[read.events.length - 1]
    const time = last !== undefined && typeof last.time === 'number' ? last.time : snapshot.header.createdAt
    return { ms: time }
  } catch (error) {
    return { reason: `activity unknown: ${messageOf(error)}` }
  } finally {
    await handle.close().catch(() => {})
  }
}

/**
 * Describe why the workspace registry refused an archive request.
 * @param {unknown} error - rejection from `archiveSession`.
 * @returns {string} short, model-readable reason.
 */
function describeArchiveError(error) {
  if (error !== null && typeof error === 'object' && error.name === 'WorkspaceActiveSessionError') {
    const activity = Array.isArray(error.activity) ? error.activity : []
    const families = [...new Set(activity.map((entry) => (entry && typeof entry.kind === 'string' ? entry.kind : 'activity')))]
    const labels = families.map((family) => ACTIVITY_LABELS[family] ?? family)
    return labels.length > 0 ? `active: ${labels.join(', ')}` : 'active'
  }
  if (error !== null && typeof error === 'object' && error.name === 'WorkspaceUnknownSessionError') {
    return 'session not found'
  }
  return `archive failed: ${messageOf(error)}`
}

/**
 * One-line error text for a thrown value.
 * @param {unknown} error - thrown value.
 * @returns {string} message text.
 */
function messageOf(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * Render the compact summary the model reads after a call.
 * @param {object} value - the tool result.
 * @returns {string} summary text.
 */
function renderSummary(value) {
  const verb = value.dryRun ? 'Would archive' : 'Archived'
  const lines = [
    `${verb} ${value.archived.length} of ${value.scanned} session(s) with no activity for over ${value.thresholdDays} day(s).`,
  ]
  if (value.archived.length > 0) {
    const ids = value.archived.slice(0, SUMMARY_ID_LIMIT).map((entry) => entry.sessionId)
    const rest = value.archived.length - ids.length
    lines.push(`Archived session ids: ${ids.join(', ')}${rest > 0 ? `, and ${rest} more` : ''}`)
  }
  if (value.skipped.length > 0) {
    const reasons = new Map()
    for (const entry of value.skipped) reasons.set(entry.reason, (reasons.get(entry.reason) ?? 0) + 1)
    const summary = [...reasons].map(([reason, count]) => `${count}x ${reason}`).join('; ')
    lines.push(`Skipped ${value.skipped.length}: ${summary}`)
  }
  return lines.join('\n')
}
