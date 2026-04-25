#!/usr/bin/env bash
# launch-agents.sh — Launch N Mineflayer agents in tmux (MiniMine)
# Usage: ./launch-agents.sh [num_agents] [server_host] [server_port]
# Default: 2 agents (luna + john), localhost, 25565
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── Agent roster ──
AGENT_NAMES=(luna john max ivy rust ember flint sage)

# ── Arguments ──
NUM_AGENTS="${1:-2}"
MC_HOST="${2:-localhost}"
MC_PORT="${3:-25565}"

MAX_AGENTS="${#AGENT_NAMES[@]}"
if [ "$NUM_AGENTS" -gt "$MAX_AGENTS" ]; then
    echo "[launch] Clamping to $MAX_AGENTS agents"
    NUM_AGENTS="$MAX_AGENTS"
fi
if [ "$NUM_AGENTS" -lt 1 ]; then
    echo "ERROR: num_agents must be at least 1"
    exit 1
fi

# ── Load env ──
if [ -f "$SCRIPT_DIR/.env" ]; then
    set -a
    source "$SCRIPT_DIR/.env"
    set +a
    echo "[launch] Loaded env from $SCRIPT_DIR/.env"
fi

# ── Env defaults ──
LLM_URL="${LLM_URL:-https://api.minimax.io/v1}"
LLM_API_KEY="${LLM_API_KEY:-not-needed}"
LLM_MODEL="${LLM_MODEL:-MiniMax-M2.7}"
BACKGROUND_LLM_URL="${BACKGROUND_LLM_URL:-$LLM_URL}"
BACKGROUND_LLM_MODEL="${BACKGROUND_LLM_MODEL:-MiniMax-M2}"
TICK_MS="${TICK_MS:-6000}"
TEMPERATURE="${TEMPERATURE:-0.6}"
MAX_TOKENS="${MAX_TOKENS:-1536}"

echo "============================================"
echo "  MiniMine — ${NUM_AGENTS} of ${MAX_AGENTS} agents"
echo "============================================"
echo "  Agents:    ${AGENT_NAMES[*]:0:$NUM_AGENTS}"
echo "  Server:    $MC_HOST:$MC_PORT"
echo "  Model:     $LLM_MODEL"
echo "  LLM URL:   $LLM_URL"
echo "  Tick:      ${TICK_MS}ms"
echo "============================================"
echo ""

SESSION="minimine"
tmux kill-session -t "$SESSION" 2>/dev/null || true
sleep 1

FIRST_AGENT="${AGENT_NAMES[0]}"
tmux new-session -d -s "$SESSION" -n "$FIRST_AGENT"

for i in $(seq 0 $((NUM_AGENTS - 1))); do
    AGENT_NAME="${AGENT_NAMES[$i]}"
    if [ "$i" -gt 0 ]; then
        tmux new-window -t "$SESSION" -n "$AGENT_NAME"
    fi

    AGENT_CMD="$(cat <<'HEREDOC'
echo '=== AGENT_NAME_PLACEHOLDER — starting ==='
sleep 2
while true; do
    AGENT_NAME='AGENT_NAME_PLACEHOLDER' \
    MC_USERNAME='AGENT_NAME_PLACEHOLDER' \
    MC_HOST='MC_HOST_PLACEHOLDER' \
    MC_PORT='MC_PORT_PLACEHOLDER' \
    LLM_URL='LLM_URL_PLACEHOLDER' \
    LLM_API_KEY='LLM_API_KEY_PLACEHOLDER' \
    LLM_MODEL='LLM_MODEL_PLACEHOLDER' \
    BACKGROUND_LLM_URL='BG_URL_PLACEHOLDER' \
    BACKGROUND_LLM_MODEL='BG_MODEL_PLACEHOLDER' \
    AGENT_MODE='open_ended' \
    TICK_MS='TICK_MS_PLACEHOLDER' \
    TEMPERATURE='TEMPERATURE_PLACEHOLDER' \
    MAX_TOKENS='MAX_TOKENS_PLACEHOLDER' \
        node SCRIPT_DIR_PLACEHOLDER/start.js
    CODE=$?
    [ $CODE -eq 0 ] && break
    echo "[!] AGENT_NAME_PLACEHOLDER crashed (exit $CODE) — restarting in 5s..."
    sleep 5
done
HEREDOC
)"

    AGENT_CMD="${AGENT_CMD//AGENT_NAME_PLACEHOLDER/$AGENT_NAME}"
    AGENT_CMD="${AGENT_CMD//MC_HOST_PLACEHOLDER/$MC_HOST}"
    AGENT_CMD="${AGENT_CMD//MC_PORT_PLACEHOLDER/$MC_PORT}"
    AGENT_CMD="${AGENT_CMD//LLM_URL_PLACEHOLDER/$LLM_URL}"
    AGENT_CMD="${AGENT_CMD//LLM_API_KEY_PLACEHOLDER/$LLM_API_KEY}"
    AGENT_CMD="${AGENT_CMD//LLM_MODEL_PLACEHOLDER/$LLM_MODEL}"
    AGENT_CMD="${AGENT_CMD//BG_URL_PLACEHOLDER/$BACKGROUND_LLM_URL}"
    AGENT_CMD="${AGENT_CMD//BG_MODEL_PLACEHOLDER/$BACKGROUND_LLM_MODEL}"
    AGENT_CMD="${AGENT_CMD//TICK_MS_PLACEHOLDER/$TICK_MS}"
    AGENT_CMD="${AGENT_CMD//TEMPERATURE_PLACEHOLDER/$TEMPERATURE}"
    AGENT_CMD="${AGENT_CMD//MAX_TOKENS_PLACEHOLDER/$MAX_TOKENS}"
    AGENT_CMD="${AGENT_CMD//SCRIPT_DIR_PLACEHOLDER/$SCRIPT_DIR}"

    tmux send-keys -t "$SESSION:$AGENT_NAME" "$AGENT_CMD" Enter

    if [ "$i" -lt $((NUM_AGENTS - 1)) ]; then
        echo "[launch] $AGENT_NAME launched — waiting 5s before next..."
        sleep 5
    fi
done

echo ""
echo "  tmux attach -t $SESSION"
echo ""
