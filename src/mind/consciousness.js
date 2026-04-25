// consciousness.js — Single unified LLM stream of consciousness.
// One loop, one prompt, all context auto-injected.
// The agent continuously experiences the world, remembers, learns, and acts.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { queryLLM, clearConversation } from './llm.js'
import { dispatch, cleanChatMessage } from './registry.js'
import { getMemoryForPrompt, addWorldKnowledge, recordDeath } from './memory.js'
import { trackPlayer, getPlayersForPrompt, getPartnerLastChat, savePlayers } from './social.js'
import { getLocationsForPrompt, saveLocation, setHome, getHome } from './locations.js'
import { getActiveBuild, listBlueprints, build } from '../body/skills/build.js'
import { requestInterrupt } from '../body/interrupt.js'
import { validateBlueprint } from '../body/blueprints/validate.js'
import { recordBuild, getBuildHistoryForPrompt } from './build-history.js'
import { retrieveKnowledge } from './knowledgeStore.js'
import { getBrainStateForPrompt } from './backgroundBrain.js'
import { getMinimapSummary } from './minimap.js'
import { scanArea } from '../body/skills/scan.js'
import { logEvent, queryRecent, queryNearby } from './memoryDB.js'
import { planBuild, auditMaterials, getBuildPlanForPrompt, getActivePlan, saveBuildPlan, claimBuildSection } from './buildPlanner.js'
import { designAndBuild } from './index.js'
import { broadcastActivity, getPartnerActivityForPrompt } from './coordination.js'
import { createProject, getProject, listProjects, recordPlacement, getRemaining, getMissingMaterials, joinProject, completeProject, getLedgerForPrompt, surveyBuildSite } from './buildLedger.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BLUEPRINTS_DIR = join(__dirname, '..', 'body', 'blueprints')

// ── Module State ──
let _bot = null
let _config = null
let _running = false
let _skillRunning = false
let _chatQueue = []
let _actionHistory = []     // recent actions for working memory
const MAX_ACTION_HISTORY = 15
let _pendingDesignNotification = null
let _designWorkerRunning = false
let _postBuildScan = null
let _lastDeath = null
let _lastFailure = null
let _repeatTracker = { key: null, count: 0 }
const MAX_REPEAT_FAILURES = 3
let _lastChatTimestamp = 0
const CHAT_COOLDOWN_MS = 8000
let _chatResponseCount = 0
let _thinkTickCount = 0

const AGENT_NAMES = new Set(['luna', 'john', 'max', 'ivy', 'rust', 'ember', 'flint', 'sage'])

// ── Lifecycle ──

export async function initConsciousness(bot, config) {
  _bot = bot
  _config = config
  _running = true

  bot.on('messagestr', handleChatMessage)
  bot.on('death', handleDeath)

  console.log('[consciousness] stream starting...')
  while (_running) {
    await tick()
    await sleep(_config.tickMs || 3000)
  }
}

export function stopConsciousness() {
  _running = false
}

export function isSkillRunning() {
  return _skillRunning
}

// ── Event Handlers ──

function handleChatMessage(jsonMsg, sender) {
  if (!sender || sender === _bot.username) return
  const msg = jsonMsg.toString().trim()
  if (!msg) return
  _chatQueue.push({ sender, message: msg, ts: Date.now() })
}

function handleDeath() {
  _lastDeath = 'died'
  recordDeath()
  console.log('[consciousness] death recorded')
}

// ── Core Tick ──

async function tick() {
  try {
    // ── 1. Process chat (one message per tick) ──
    const chatMsg = _chatQueue.length > 0 ? _chatQueue.shift() : null

    // ── 2. Gather world state ──
    const state = gatherWorldState(_bot)

    // ── 3. Retrieve memories (auto-injected) ──
    const memories = retrieveContextualMemories(_bot, state, chatMsg)

    // ── 4. Retrieve RAG knowledge (auto-injected) ──
    const ragQuery = deriveRagQuery(_bot, state, chatMsg)
    let ragChunks = []
    if (ragQuery) {
      try {
        ragChunks = await retrieveKnowledge(ragQuery, 4)
        if (_thinkTickCount % 5 === 0) {
          const inspirationQueries = [
            'glass windows sand smelt building design',
            'stone bricks cobblestone craft walls foundation',
            'bridge road path connecting structures layout',
            'garden flowers water decoration landscaping',
            'marketplace stalls shops trading district',
            'roof stairs slabs peaked overhang style',
            'mix materials variety oak stone glass aesthetic',
          ]
          const insp = inspirationQueries[_thinkTickCount % inspirationQueries.length]
          const inspChunks = await retrieveKnowledge(insp, 1)
          if (inspChunks.length) ragChunks.push(...inspChunks)
        }
      } catch (err) {
        console.log('[consciousness] RAG error:', err.message)
      }
    }

    // ── 5. Build context blocks ──
    const buildContext = getBuildContextForPrompt(getActiveBuild(), listBlueprints())
    const brainState = getBrainStateForPrompt()
    const partnerActivity = getPartnerActivityForPrompt()
    const minimapCtx = getMinimapSummary(_bot, 32)
    const buildHistory = getBuildHistoryForPrompt()
    const buildPlanCtx = getBuildPlanForPrompt()
    const buildLedgerCtx = getLedgerForPrompt()
    const socialCtx = getPlayersForPrompt(_bot)
    const locationsCtx = getLocationsForPrompt(_bot.entity?.position)
    const memoryCtx = memories
    const ragCtx = formatRagContext(ragChunks)

    // ── 6. Build unified prompt ──
    const systemPrompt = buildSystemPrompt(_bot, {
      soul: _config.soulContent,
      memory: getMemoryForPrompt(),
      players: socialCtx,
      locations: locationsCtx,
      buildContext,
      buildHistory,
      buildPlanContext: buildPlanCtx,
      ragContext: ragCtx,
      memoryContext: memoryCtx,
      brainState,
      minimapContext: minimapCtx,
      postBuildScan: _postBuildScan,
      partnerActivity,
      buildLedger: buildLedgerCtx,
      partnerNames: _config.partnerNames || [],
    })

    const userMessage = buildConsciousnessUserMessage(_bot, state, chatMsg)

    // ── 7. Query LLM ──
    _thinkTickCount++
    console.log('[consciousness] tick', _thinkTickCount, chatMsg ? `(chat from ${chatMsg.sender})` : '(autonomous)')
    const result = await queryLLM(systemPrompt, userMessage)

    if (result.reasoning) {
      console.log('[consciousness] reasoning:', result.reasoning.slice(0, 200))
    }

    // ── 8. Handle no-command / idle ──
    if (!result.command || result.command === 'idle') {
      console.log('[consciousness] idle / no command')
      return
    }

    // ── 9. Handle special meta-commands ──
    if (result.command === 'sethome') {
      const pos = _bot.entity.position
      setHome(Math.round(pos.x), Math.round(pos.y), Math.round(pos.z))
      _bot.homeLocation = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) }
      console.log('[consciousness] home set')
      return
    }

    if (result.command === 'builds') {
      const projects = listProjects()
      const summary = projects.length === 0
        ? 'No build projects yet. Use !design to start one.'
        : projects.map(p => `${p.name} (id:${p.id}) — ${p.status} ${Math.round(100 * p.placedCount / p.totalBlocks)}%`).join('\n')
      logEvent(_bot, 'observation', `Listed builds: ${projects.length} projects`)
      return
    }

    if (result.command === 'survey') {
      const pos = _bot.entity.position
      const survey = surveyBuildSite(_bot, Math.round(pos.x), Math.round(pos.z), 16, 16)
      logEvent(_bot, 'observation', `Survey: ${survey.summary}`)
      return
    }

    if (result.command === 'build' && result.args?.id) {
      await handleLedgerBuild(result.args.id)
      return
    }

    if (result.command === 'design') {
      handleDesign(result.args.description || '')
      return
    }

    if (result.command === 'plan') {
      await handlePlanBuild(result.args.description || '')
      return
    }

    if (result.command === 'see') {
      const focus = result.args?.focus || result.args?.description || ''
      _skillRunning = true
      const { captureAndAnalyze } = await import('./vision.js')
      const visionResult = await captureAndAnalyze(_bot, _config?.dataDir || '', focus)
      _skillRunning = false
      const description = visionResult?.description || null
      if (description) {
        logEvent(_bot, 'observation', `saw: ${description.slice(0, 100)}`)
      }
      return
    }

    // ── 10. Chat cooldown & dedup ──
    if (result.command === 'chat') {
      if (Date.now() - _lastChatTimestamp < CHAT_COOLDOWN_MS) {
        console.log('[consciousness] chat cooldown — skipping')
        return
      }
      const msg = cleanChatMessage(result.args?.message || '')
      if (!msg || msg.length < 3) return
      if (isDuplicateChat(msg)) {
        console.log('[consciousness] duplicate chat suppressed')
        return
      }
      _bot.chat(msg)
      _lastChatTimestamp = Date.now()
      _chatResponseCount++
      logEvent(_bot, 'social', `chat: ${msg.slice(0, 80)}`)
      broadcastActivity('chat', { message: msg.slice(0, 80) }, 'complete')
      return
    }

    _chatResponseCount = 0

    // ── 11. Stuck loop detection ──
    const repeatKey = `${result.command}:${JSON.stringify(result.args || {})}`
    if (_repeatTracker.key === repeatKey && _repeatTracker.count >= MAX_REPEAT_FAILURES) {
      console.log(`[consciousness] stuck loop — forcing explore`)
      _repeatTracker = { key: null, count: 0 }
      result.command = 'explore'
      result.args = {}
    }

    // ── 12. Dispatch to body ──
    console.log('[consciousness] dispatch:', result.command, result.args)
    _skillRunning = true
    broadcastActivity(result.command, result.args || {}, 'running')
    const skillResult = await dispatch(_bot, result.command, result.args)
    _skillRunning = false
    broadcastActivity(result.command, result.args || {}, skillResult.success ? 'complete' : 'failed')

    console.log('[consciousness] result:', result.command, skillResult.success ? 'OK' : skillResult.reason)

    // ── 13. Log to memory ──
    const evtType = commandToEventType(result.command)
    logEvent(_bot, evtType, `${result.command}: ${JSON.stringify(result.args || {}).slice(0, 120)}`, { command: result.command, success: skillResult.success, reason: skillResult.reason })

    // ── 14. Track failures for next tick ──
    if (!skillResult.success) {
      _lastFailure = { command: result.command, args: result.args || {} }
      if (_repeatTracker.key === repeatKey) {
        _repeatTracker.count++
      } else {
        _repeatTracker = { key: repeatKey, count: 1 }
      }
    } else {
      _lastFailure = null
      _repeatTracker = { key: null, count: 0 }
    }

    // ── 15. Record to action history ──
    _actionHistory.push({ command: result.command, args: result.args, result: skillResult, ts: Date.now() })
    if (_actionHistory.length > MAX_ACTION_HISTORY) _actionHistory.shift()

    // ── 16. Build completion tracking ──
    if (result.command === 'build' && skillResult.success) {
      recordBuildFromResult(result.args, skillResult)
    }

    // ── 17. Post-build scan ──
    if (result.command === 'build' && skillResult.success) {
      try {
        const bx = parseInt(result.args.x)
        const by = parseInt(result.args.y)
        const bz = parseInt(result.args.z)
        if (!isNaN(bx) && !isNaN(by) && !isNaN(bz)) {
          const scanResult = scanArea(_bot, bx - 2, by, bz - 2, bx + 12, by + 10, bz + 12)
          if (scanResult.success) {
            _postBuildScan = `Post-build scan: ${scanResult.total} solid blocks — ` +
              Object.entries(scanResult.blocks).filter(([k]) => k !== 'air' && k !== 'unloaded')
                .sort((a, b) => b[1] - a[1]).slice(0, 5)
                .map(([k, v]) => `${k}*${v}`).join(', ')
          }
        }
      } catch {}
    }

  } catch (err) {
    console.error('[consciousness] tick error:', err.message)
    _skillRunning = false
  }
}

// ── World State Gathering ──

function gatherWorldState(bot) {
  const pos = bot.entity?.position
  const health = bot.health ?? 20
  const food = bot.food ?? 20
  const timeOfDay = bot.time?.timeOfDay ?? 0

  const items = bot.inventory.items().map(i => `${i.count}x ${i.name}`).join(', ') || 'empty'

  // Nearby entities
  const HOSTILE_MOBS = new Set([
    'zombie', 'skeleton', 'creeper', 'spider', 'cave_spider', 'enderman',
    'blaze', 'witch', 'pillager', 'vindicator', 'phantom', 'drowned',
    'husk', 'stray', 'slime', 'magma_cube', 'ghast', 'wither_skeleton',
  ])
  const selfPos = bot.entity?.position
  const players = []
  const hostiles = []
  if (selfPos) {
    for (const entity of Object.values(bot.entities)) {
      if (entity === bot.entity) continue
      const dist = entity.position?.distanceTo(selfPos) ?? Infinity
      if (entity.type === 'player') {
        players.push(`${entity.username || entity.name} (${Math.round(dist)}b)`)
      } else if (entity.type === 'mob' && HOSTILE_MOBS.has(entity.name) && dist <= 16) {
        hostiles.push(`${entity.name} ${Math.round(dist)}b`)
      }
    }
  }

  return { pos, health, food, timeOfDay, items, players, hostiles }
}

// ── Memory Retrieval ──

function retrieveContextualMemories(bot, state, chatMsg) {
  const name = _config?.name
  if (!name) return null

  const pos = bot.entity?.position
  const lines = []

  // Recent events
  try {
    const recent = queryRecent(name, 8)
    for (const ev of recent) {
      const mins = Math.round((Date.now() - ev.ts) / 60000)
      if (mins < 2) lines.push(`[just now] ${ev.description}`)
      else if (mins < 60) lines.push(`[${mins}m ago] ${ev.description}`)
      else lines.push(`[${Math.round(mins / 60)}h ago] ${ev.description}`)
    }
  } catch {}

  // Nearby events
  if (pos) {
    try {
      const nearby = queryNearby(name, Math.round(pos.x), Math.round(pos.z), 40, 4)
      for (const ev of nearby) {
        if (lines.some(l => l.includes(ev.description))) continue
        const mins = Math.round((Date.now() - ev.ts) / 60000)
        lines.push(`[nearby, ${mins}m ago] ${ev.description}`)
      }
    } catch {}
  }

  if (lines.length === 0) return null
  return `## What You Remember\n${lines.slice(0, 12).join('\n')}`
}

// ── RAG ──

function deriveRagQuery(bot, state, chatMsg) {
  const health = state.health
  const food = state.food
  const items = bot.inventory.items()
  const itemNames = items.map(i => i.name)
  const totalItems = items.reduce((sum, i) => sum + i.count, 0)

  if (health <= 10) return 'danger health low healing food escape safety'
  if (food <= 10) return 'food hunger eating cooking farming wheat bread'

  const hasDiamond = itemNames.some(n => n.includes('diamond_'))
  const hasIron = itemNames.some(n => n.includes('iron_'))
  const hasStone = itemNames.some(n => n.includes('stone_'))
  const hasWood = itemNames.some(n => n.includes('wooden_'))
  const hasNoTools = !hasDiamond && !hasIron && !hasStone && !hasWood
  const hasBuildingMaterials = totalItems > 20 && itemNames.some(n =>
    n.includes('cobblestone') || n.includes('planks') || n.includes('stone_brick') ||
    n.includes('brick') || n.includes('glass') || n.includes('log'))

  if (chatMsg) {
    if (hasBuildingMaterials) return 'city building coordination design architecture teamwork'
    return 'cooperation coordination plan city building teamwork sharing'
  }

  if ((hasDiamond || hasIron) && totalItems > 64) {
    return 'city building design architecture layout marketplace tower library bridge road'
  }
  if ((hasDiamond || hasIron) && hasBuildingMaterials) {
    return 'building design structure house workshop storage glass stone_brick variety'
  }
  if (hasDiamond || hasIron) {
    return 'gather building materials sand glass clay brick stone_brick decorative blocks'
  }
  if (hasStone) return 'mine iron ore smelt upgrade tools start building shelter city planning'
  if (hasWood) return 'mine stone cobblestone upgrade stone pickaxe crafting table furnace'
  if (hasNoTools && totalItems < 5) return 'early game punch tree craft planks sticks wooden pickaxe crafting table'
  if (hasBuildingMaterials) return 'what to build next city design architecture creative ideas marketplace garden tower'

  return 'city building exploration gathering resources creative ideas what to do next'
}

function formatRagContext(results) {
  if (!results || results.length === 0) return null
  const lines = ['## What You Know']
  for (const { chunk } of results) {
    lines.push(`[${chunk.source}] ${chunk.text}`)
  }
  return lines.join('\n')
}

// ── Prompt Builder ──

function buildConsciousnessUserMessage(bot, state, chatMsg) {
  const parts = []

  if (chatMsg) {
    parts.push(`[${chatMsg.sender} says: "${chatMsg.message}"]`)
  }

  const timeLabel = (() => {
    const t = state.timeOfDay
    if (t < 1000) return 'dawn'
    if (t < 6000) return 'morning'
    if (t < 12000) return 'afternoon'
    if (t < 13000) return 'dusk'
    if (t < 18000) return 'night'
    if (t < 23000) return 'late night'
    return 'pre-dawn'
  })()

  const pos = state.pos
  const posStr = pos ? `${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)}` : 'unknown'

  parts.push(`You are at ${posStr}. Health: ${state.health}/20. Food: ${state.food}/20. Time: ${timeLabel}.`)
  parts.push(`Inventory: ${state.items}`)

  if (state.hostiles.length > 0) {
    parts.push(`⚠ HOSTILE MOBS: ${state.hostiles.join(', ')}`)
  }
  if (state.players.length > 0) {
    parts.push(`Players nearby: ${state.players.join(', ')}`)
  }

  // Recent actions (working memory)
  if (_actionHistory.length > 0) {
    const recent = _actionHistory.slice(-5).map(a => {
      const status = a.result.success ? '✓' : '✗'
      return `${status} !${a.command} → ${a.result.reason || 'done'}`
    })
    parts.push(`Recent actions:\n${recent.join('\n')}`)
  }

  if (_lastFailure) {
    parts.push(`Your last action (!${_lastFailure.command}) failed: ${JSON.stringify(_lastFailure.args)}. Try something different.`)
  }

  if (_pendingDesignNotification) {
    parts.push(`[DESIGN UPDATE: ${_pendingDesignNotification}]`)
    _pendingDesignNotification = null
  }

  return parts.join('\n\n')
}

// ── Special Handlers ──

async function handleLedgerBuild(projectId) {
  const project = getProject(projectId)
  if (!project) {
    logEvent(_bot, 'build', `Build failed: project ${projectId} not found`)
    return
  }
  joinProject(projectId, _bot.username)
  if (project.blueprint) {
    try {
      writeFileSync(join(BLUEPRINTS_DIR, '_generated.json'), JSON.stringify(project.blueprint))
    } catch {}
  }
  _skillRunning = true
  broadcastActivity('build', { id: projectId, name: project.name }, 'running')
  const buildResult = await build(_bot, '_generated', project.origin.x, project.origin.y, project.origin.z, null, {
    skipOnMissing: true,
    maxBlocks: 5,
    onBlockPlaced: (x, y, z, block) => recordPlacement(projectId, x, y, z, block, _bot.username),
    getPlacedBlocks: () => new Set(Object.keys(getProject(projectId)?.placedBlocks || {})),
  })
  _skillRunning = false
  if (getRemaining(projectId).length === 0) completeProject(projectId)
  if (buildResult.success) {
    recordBuild({ name: project.name, origin: project.origin, dimensions: project.blueprint?.size || { x: 0, y: 0, z: 0 }, blockCount: buildResult.placed || 0, builder: _bot.username, projectId })
  }
  logEvent(_bot, 'build', `build ${project.name}: ${buildResult.success ? 'success' : buildResult.reason}`)
}

function handleDesign(description) {
  if (!description) return
  if (_designWorkerRunning) {
    _pendingDesignNotification = 'Another design is in progress. Wait for it to finish.'
    return
  }
  const pos = _bot.entity.position
  const origin = { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) }
  _designWorkerRunning = true
  runDesignWorker(_bot, description, origin)
  logEvent(_bot, 'build', `design queued: ${description}`)
}

async function handlePlanBuild(description) {
  if (!description) return
  _skillRunning = true
  const pos = _bot.entity.position
  const isolatedQuery = (sys, user) => queryLLM(sys, user, { maxTokens: 2048, isolated: true })
  const result = await planBuild(description, isolatedQuery, (await import('./prompt.js')).buildDesignPrompt, validateBlueprint, { x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) })
  _skillRunning = false
  if (result.success) {
    const plan = getActivePlan()
    if (plan) {
      auditMaterials(_bot.inventory.items().map(i => ({ name: i.name, count: i.count })), plan)
      saveBuildPlan(plan)
    }
    addWorldKnowledge(`Planned "${description}" at ${Math.round(pos.x)},${Math.round(pos.y)},${Math.round(pos.z)}`)
    logEvent(_bot, 'build', `plan created: ${description}`)
  }
}

async function runDesignWorker(bot, description, origin) {
  try {
    console.log('[consciousness] design worker started:', description)
    const result = await designAndBuild(bot, description, origin)
    if (result.success) {
      const pId = result.projectId || ''
      _pendingDesignNotification = `"${result.name}" designed! ${result.totalBlocks} blocks. Use !build id:${pId} to start building.`
      addWorldKnowledge(`Designed "${description}" at ${origin.x},${origin.y},${origin.z} [project:${pId}]`)
      logEvent(bot, 'build', `design: ${description}`, { command: 'design', success: true, projectId: pId })
      saveLocation('custom_build', origin.x, origin.y, origin.z, 'build')
      recordBuild({ name: description, origin, dimensions: result.dimensions || { x: 0, y: 0, z: 0 }, blockCount: result.totalBlocks || 0, builder: bot.username, projectId: pId })
      bot.chat(`Blueprint ready: "${result.name}" (${result.totalBlocks} blocks) at ${origin.x},${origin.y},${origin.z}`)
    } else {
      _pendingDesignNotification = `Design failed: ${result.reason}. Try again with a simpler description.`
    }
  } catch (err) {
    console.error('[consciousness] design worker error:', err.message)
    _pendingDesignNotification = `Design error: ${err.message}. Try again.`
  } finally {
    _designWorkerRunning = false
  }
}

// ── Helpers ──

function isDuplicateChat(msg) {
  const norm = msg.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim()
  return _actionHistory.some(a => a.command === 'chat' && a.args?.message?.toLowerCase().replace(/[^a-z0-9 ]/g, '').trim() === norm)
}

function commandToEventType(cmd) {
  const map = {
    build: 'build', design: 'build', mine: 'discovery', gather: 'discovery',
    combat: 'combat', craft: 'craft', smelt: 'craft', chat: 'social',
    navigate: 'movement', harvest: 'craft', hunt: 'combat', explore: 'discovery',
    breed: 'observation', farm: 'craft',
  }
  return map[cmd] || 'observation'
}

function recordBuildFromResult(args, result) {
  const bpName = args.blueprint || args.blueprintName || args.name || 'unknown'
  const bx = parseInt(args.x)
  const by = parseInt(args.y)
  const bz = parseInt(args.z)
  addWorldKnowledge(`Built ${bpName} at ${bx},${by},${bz}`)
  saveLocation(`${bpName}_site`, parseInt(bx), parseInt(by), parseInt(bz), 'build')
  recordBuild({ name: bpName, origin: { x: parseInt(bx), y: parseInt(by), z: parseInt(bz) }, dimensions: { x: 0, y: 0, z: 0 }, blockCount: result.placed || result.total || 0, builder: _bot.username })
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms))
}
