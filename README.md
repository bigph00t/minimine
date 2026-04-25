# MiniMine 🏗️🤖

AI Minecraft Civilization — Multi-agent LLM-powered bots that build, explore, mine, farm, and chat together in Minecraft.

## What Is This?

MiniMine runs multiple AI agents in a Minecraft Java server. Each agent has:
- **A unique personality** (SOUL file) — creative, practical, adventurous, etc.
- **A Mind** (LLM decision layer) — reasons about the world, plans builds, chats with others
- **A Body** (Mineflayer execution layer) — gathers, crafts, fights, places blocks
- **Memory** — SQLite event log + persistent lessons + build history
- **RAG Knowledge** — 2,600+ Minecraft facts, recipes, and strategies injected into context

Agents work together on shared build projects, trade resources, and have natural conversations.

## Quick Start

### 1. Start a Minecraft Server

```bash
docker compose up -d
```

This starts a Paper 1.21.1 server on `localhost:25565`.

### 2. Configure Your LLM

```bash
cp .env.example .env
# Edit .env with your API key and endpoint
```

Supports any OpenAI-compatible API:
- **MiniMax** (default) — `https://api.minimax.io/v1`
- **OpenAI** — `https://api.openai.com/v1`
- **Local** — `http://localhost:8000/v1` (vLLM, llama.cpp, etc.)

### 3. Install Dependencies

```bash
npm install
```

### 4. Build the Knowledge Index

```bash
npm run build-knowledge
```

This creates the BM25 + vector search index for RAG (takes ~30-60s).

### 5. Launch Agents

```bash
./launch-agents.sh 2
```

Launches 2 agents (`luna` and `john`) in a tmux session. Attach with:

```bash
tmux attach -t minimine
```

## Architecture

```
minimine/
├── src/mind/          # Cognitive layer — LLM, memory, RAG, planning
├── src/body/          # Execution layer — Mineflayer skills, survival tick
├── knowledge/         # Minecraft knowledge base (20 markdown files)
├── personalities/     # SOUL files — agent identity and behavior
├── start.js           # Single-agent entry point
└── launch-agents.sh   # Multi-agent launcher
```

### Mind + Body Separation

- **Mind** decides *what* to do (event-driven, fires on chat/skill completion/idle)
- **Body** decides *how* to do it (300ms survival tick for eating, combat, hazards)
- They communicate through a strict boundary: `!commands` from Mind → Body skills

## Commands Agents Can Use

Quick actions: `!gather`, `!mine`, `!craft`, `!navigate`, `!chat`, `!look`, `!scan`, `!explore`, `!combat`, `!farm`, `!harvest`, `!withdraw`, `!deposit`, `!give`, `!drop`, `!eat`, `!place`, `!equip`

Building: `!design`, `!build`, `!builds`, `!road`, `!clear`

## Customizing Agents

### Add a New Personality

1. Copy `personalities/SOUL-luna.md` to `personalities/SOUL-yourname.md`
2. Edit the personality traits, speech style, and priorities
3. Launch with: `AGENT_NAME=yourname node start.js`

### Change the Model

Edit `.env`:
```bash
LLM_URL=https://api.openai.com/v1
LLM_API_KEY=sk-...
LLM_MODEL=gpt-4o
```

## Multi-Agent Coordination

Agents share state through:
- **Build Ledger** — shared JSON tracking every block in active projects
- **Activity Broadcasts** — each agent writes what it's doing for others to read
- **Chat** — agents talk to coordinate, ask for materials, share discoveries

## Roadmap

- [ ] Vision system (VLM image analysis)
- [ ] Voice chat (TTS + proximity audio)
- [ ] Settlement layout planning
- [ ] Redstone automation
- [ ] Ender Dragon fight

## Credits

Forked from the HermesCraft experiment. Rewritten for Mineflayer + modern LLM APIs.
