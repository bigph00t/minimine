// modes.js — Emergency-only body tick (300ms).
// The consciousness loop makes all decisions. The body only intervenes for
// immediate survival threats that cannot wait for LLM reasoning.

import { attackTarget, HOSTILE_MOBS } from './skills/combat.js'
import { eatIfHungry, equipBestArmor } from './skills/inventory.js'
import { navigateTo } from './navigate.js'
import { requestInterrupt } from './interrupt.js'
import { Vec3 } from 'vec3'

// ── Constants ──
const TICK_MS = 300
const FIRE_BLOCKS = new Set(['fire', 'soul_fire', 'lava', 'campfire', 'soul_campfire'])
const CRITICAL_FOOD = 4       // eat immediately — starvation damage incoming
const HAZARD_FLEE_HEALTH = 16 // flee fire/lava when below 8 hearts
const COMBAT_RANGE = 4        // only auto-fight hostiles within 4 blocks
const COMBAT_MIN_HEALTH = 6   // never fight below 3 hearts
const STUCK_TICK_THRESHOLD = 30

// ── State ──
let _lastPos = null
let _stuckTicks = 0
let _lastArmorCheck = 0
let _tickBusy = false

function isInHazard(bot) {
  const feetPos = bot.entity.position.floored()
  const feetBlock = bot.blockAt(feetPos)
  if (feetBlock && FIRE_BLOCKS.has(feetBlock.name)) return 'fire'
  const bodyBlock = bot.blockAt(feetPos.offset(0, 1, 0))
  if (bodyBlock && bodyBlock.name === 'lava') return 'lava'
  if (bot.oxygenLevel <= 3) return 'drowning'
  return null
}

async function checkCriticalSurvival(bot, getSkillRunning) {
  // Starvation override — eat even during skills
  if (bot.food <= CRITICAL_FOOD) {
    await eatIfHungry(bot, 20)
    return true
  }

  // Drowning — swim up immediately
  if (bot.entity.isInWater && bot.oxygenLevel < 10) {
    if (getSkillRunning()) requestInterrupt(bot)
    bot.setControlState('jump', true)
    bot.setControlState('forward', true)
    await new Promise(r => setTimeout(r, 3000))
    bot.setControlState('jump', false)
    bot.setControlState('forward', false)
    return true
  }

  // Fire / lava flee
  const hazard = isInHazard(bot)
  if (hazard && bot.health < HAZARD_FLEE_HEALTH) {
    if (getSkillRunning()) requestInterrupt(bot)
    const vel = bot.entity.velocity
    const hasVel = Math.abs(vel.x) + Math.abs(vel.z) > 0.01
    const fleeDir = hasVel
      ? bot.entity.position.offset(-vel.x * 20, 0, -vel.z * 20)
      : bot.entity.position.offset(5, 0, 0)
    await navigateTo(bot, Math.floor(fleeDir.x), Math.floor(fleeDir.y), Math.floor(fleeDir.z), 1, 5000)
    console.log(`[modes] EMERGENCY FLEE from ${hazard}`)
    return true
  }

  return false
}

async function checkEmergencyCombat(bot) {
  if (bot.health < COMBAT_MIN_HEALTH) return false
  const target = bot.nearestEntity(e =>
    e.type === 'mob' &&
    HOSTILE_MOBS.has(e.name) &&
    e.position.distanceTo(bot.entity.position) < COMBAT_RANGE
  )
  if (!target) return false
  await attackTarget(bot, target)
  return true
}

function checkStuck(bot) {
  const pos = bot.entity.position
  const isMoving = bot.pathfinder.isMoving()
  if (!isMoving) {
    _stuckTicks = 0
    _lastPos = null
    return false
  }
  if (_lastPos && pos.distanceTo(_lastPos) < 0.5) {
    _stuckTicks++
    if (_stuckTicks >= STUCK_TICK_THRESHOLD) {
      bot.pathfinder.setGoal(null)
      _stuckTicks = 0
      _lastPos = null
      console.log('[modes] stuck — halting pathfinder')
      return true
    }
  } else {
    _stuckTicks = 0
  }
  _lastPos = pos.clone()
  return false
}

async function bodyTick(bot, getSkillRunning) {
  if (_tickBusy) return
  _tickBusy = true
  try {
    // P0: Critical survival (always, even during skills)
    if (await checkCriticalSurvival(bot, getSkillRunning)) return

    // P1: Armor equip (every 60s, idle only)
    if (!getSkillRunning() && Date.now() - _lastArmorCheck > 60000) {
      _lastArmorCheck = Date.now()
      await equipBestArmor(bot)
    }

    // Below here: only when no skill running
    if (getSkillRunning()) return

    // P2: Emergency combat
    if (await checkEmergencyCombat(bot)) return

    // P3: Unstuck
    if (checkStuck(bot)) return

  } catch (err) {
    console.error('[modes] tick error:', err.message)
  } finally {
    _tickBusy = false
  }
}

export function initModes(bot, getSkillRunning) {
  const intervalId = setInterval(() => bodyTick(bot, getSkillRunning), TICK_MS)
  console.log('[modes] emergency tick started — 300ms')
  return intervalId
}
