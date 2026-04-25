// start.js -- v2 entry point: config -> bot -> memory -> social -> locations -> mind -> modes

import { createBot } from './src/body/bot.js'
import { loadAgentConfig } from './src/mind/config.js'
import { initMemory, loadMemory, periodicSave } from './src/mind/memory.js'
import { initSocial, savePlayers } from './src/mind/social.js'
import { initLocations, getHome, saveLocations } from './src/mind/locations.js'
import { initConsciousness, isSkillRunning } from './src/mind/consciousness.js'
import { initModes } from './src/body/modes.js'
import { initBuild } from './src/body/skills/build.js'
import { initChestMemory } from './src/body/skills/chest.js'
import { initBuildHistory, loadBuildHistory, saveBuildHistory } from './src/mind/build-history.js'
import { initBuildPlanner } from './src/mind/buildPlanner.js'
import { initTaskRegistry } from './src/mind/taskRegistry.js'
import { initCoordination } from './src/mind/coordination.js'
import { initKnowledge, loadKnowledge } from './src/mind/knowledge.js'
import { initKnowledgeStore } from './src/mind/knowledgeStore.js'
import { initBackgroundBrain } from './src/mind/backgroundBrain.js'
import { initMemoryDB } from './src/mind/memoryDB.js'
import { initBuildLedger, saveLedger } from './src/mind/buildLedger.js'

async function main() {
  console.log('[minimine] v2 starting...')

  // 1. Load per-agent config (SOUL file, data dir, partner)
  const config = loadAgentConfig()
  console.log('[minimine] agent:', config.name, '| partner:', config.partnerName || 'none', '| soul:', config.soulContent ? 'loaded' : 'generic')

  // 2. Create bot with agent's MC username
  const bot = await createBot({ username: config.mcUsername })
  console.log('[minimine] bot spawned as', bot.username, 'at', bot.entity.position)

  // 3. Init data subsystems (must happen before initMind)
  initMemory(config)
  loadMemory()
  initMemoryDB(config)
  console.log('[minimine] memory DB initialized')
  initSocial(config)
  initLocations(config)

  // 3.5. Init chest memory + build state
  initChestMemory(config.name)
  initBuild(config)
  initBuildHistory(config)
  loadBuildHistory()
  initBuildPlanner(config)
  initBuildLedger(config)
  console.log('[minimine] build planner + ledger initialized')

  // 3.6a. Init multi-agent coordination (Phase 21 — COO-01/COO-04)
  initTaskRegistry(config)
  initCoordination(config)
  console.log('[minimine] coordination initialized')

  // 3.6. Init knowledge corpus (build all chunks at startup)
  initKnowledge(config)
  const knowledgeChunks = loadKnowledge()

  // 3.7. Build retrieval indexes — BM25 + vector
  // If pre-built index exists on disk (from `node mind/knowledgeStore.js`), loads in ~1s.
  // Otherwise embeds all chunks (~30-60s) — run pre-embed first to avoid timeout.
  await initKnowledgeStore(knowledgeChunks)

  // 4. Set bot.homeLocation for body/modes.js night shelter (mind/body boundary: property on bot, not import)
  const home = getHome()
  if (home) {
    bot.homeLocation = home
    console.log('[minimine] home loaded:', home.x, home.y, home.z)
  }

  // 5. Init consciousness stream with config (SOUL, memory, social, locations auto-injected every tick)
  initConsciousness(bot, config)
  console.log('[minimine] consciousness stream initialized -- agent is live')

  // 5.5. Init background brain — secondary LLM for planning/reflection (Phase 15)
  initBackgroundBrain(bot, config)
  console.log('[minimine] background brain initialized')

  // 6. Start body tick
  initModes(bot, isSkillRunning)
  console.log('[minimine] body modes started -- survival tick active')

  // 7. Periodic save every 60s — saves memory, players, locations, build history to disk
  setInterval(() => {
    periodicSave()
    savePlayers()
    saveLocations()
    saveBuildHistory()
    saveLedger()
  }, 60000)

  // ── Graceful shutdown — save all state before exit ──
  // Handles SIGTERM (kill, orchestrator stop) and SIGINT (Ctrl+C).
  // Guard flag prevents double-shutdown on some environments.
  let _shuttingDown = false
  function gracefulShutdown(signal) {
    if (_shuttingDown) return
    _shuttingDown = true
    console.log(`[minimine] ${signal} received — saving state and exiting`)
    periodicSave()
    savePlayers()
    saveLocations()
    saveBuildHistory()
    saveLedger()
    process.exit(0)
  }
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
  process.on('SIGINT',  () => gracefulShutdown('SIGINT'))

  // ── Scheduled restart for ONNX memory leak mitigation (transformers.js issue #860) ──
  // Exit code 42 = scheduled restart — launch-duo.sh while-loop continues immediately on 42.
  const RESTART_INTERVAL_MS = parseInt(process.env.RESTART_INTERVAL_MS || '43200000', 10)  // 12h default
  if (RESTART_INTERVAL_MS > 0) {
    function scheduleRestart() {
      if (isSkillRunning()) {
        setTimeout(scheduleRestart, 30000)  // defer if skill active — avoid mid-build exit
        return
      }
      console.log('[minimine] scheduled restart — saving state')
      periodicSave()
      savePlayers()
      saveLocations()
      saveBuildHistory()
      saveLedger()
      process.exit(42)
    }
    setTimeout(scheduleRestart, RESTART_INTERVAL_MS)
    console.log(`[minimine] scheduled restart in ${(RESTART_INTERVAL_MS / 3600000).toFixed(1)}h`)
  }

  // Global error handlers — keep the process alive on unexpected errors.
  // The bot loop is resilient enough to recover from most failures.
  process.on('uncaughtException', (err) => {
    console.error('[minimine] uncaught exception:', err.message)
    try { periodicSave() } catch {}  // best-effort save on crash
    // Don't exit — let the agent recover
  })
  process.on('unhandledRejection', (err) => {
    console.error('[minimine] unhandled rejection:', err?.message || err)
  })
}

main().catch(err => { console.error('[minimine] fatal:', err.message); process.exit(1) })
