# LumiAtlas

A background simulation sidecar for Lumiverse roleplay chats. It keeps internal
states and a 3-layer map out of the RP model's output, so the storyteller can
focus on prose while a separately chosen model maintains continuity.

## How it works

**Swipes and regenerations:** Atlas replays the newest reply from its pre-reply checkpoint, so alternating endings doesn't advance the turn again or carry over items and events from a discarded ending. With auto-update off, click Analyze after selecting the new reply. If an older save, first build, or Rebuild left no pre-reply checkpoint, Atlas reconstructs the earlier story once, then analyzes only the selected ending and saves both together. This first recovery can take longer and may redraw maps or omit Atlas-only corrections that aren't in the story. Later swipes reuse the checkpoint, including after reload. Changes to earlier replies still require Rebuild.

In Atlas Settings, choose an existing Lumiverse connection for Updates and optionally a larger-context connection for Rebuild & first build. If unset, Rebuild uses the Updates connection. Direct Atlas edits use the Updates connection.

For exported story history, import the lorebook into Lumiverse and attach it to the intended chat. First build and Rebuild read enabled entries even if they did not activate in the latest scene, including LumiBooks exports. Atlas reports unreadable material and does not edit books. Confirmed events on the current chat branch take precedence over conflicting summaries. Unattached exports are not read.

**Rebuild call budget:** A short Rebuild without an active Ledger normally takes one model call. A large Rebuild uses three: personal states, simulation states, and a single map pass covering local, region, world, and inactive floor plans. A separate read-only Ledger pass runs only for an already-revealed Ledger on the selected branch. Atlas checks activation locally; it does not ask the model whether to awaken it. The limit is four model calls per Rebuild, including a compact attempt and any automatic retry. If the budget or context window is insufficient, the previous Atlas is kept rather than silently dropping history. Routine Analyze still takes one call.

Each grouped state/map request uses the full visible transcript and attached reference material, so choose a Rebuild connection with enough input context. After an interruption, click **Full Rebuild** again to resume compatible stages. For resume, use a fixed model and endpoint and either bind reasoning settings to the connection or turn off **Thinking** in Atlas Settings. Drafts are private to LumiAtlas; LumiBooks is optional. Unfinished drafts made with older reconstruction protocols restart under the current one. No saved Atlas migration is required.

1. After a normal assistant reply is saved, LumiAtlas makes one call on the selected background connection. First-time setup and explicit Rebuild send the full visible story in order, plus available persona, character card and world lore. Rebuild uses earlier travel to preserve discovered hubs and routes, and public deeds and reactions to reconstruct faction standings. It charts the wider setting from lore before the player explores it, maps the current site as a connected floor plan, and can prepare other relevant sites (such as the player's home) in advance. Open Map → Local → Zone to browse saved plans without moving the player. Rebuild shows how many story messages were included. Each request still has to fit the selected model's context window; LumiAtlas does not silently substitute a recent-only transcript.
2. First build and Rebuild read enabled character-bound lorebook entries as well as chat-attached books, even if no keyword fired. Atlas uses the character card, those books and the visible branch to seed a setting-independent cast. An NPC doesn't need to meet the player first. Open **Off-Screen** to see the GM’s side of the world: where an absent NPC is, what they are doing now, what they plan to do next, and why. Atlas can choose a plausible workplace, route, or routine from the setting even if the protagonist has never met them. An NPC preparing to meet a contact is a plan, not proof the meeting happened. The storyteller can use the simulation for continuity without giving the protagonist knowledge they have not acquired.
3. Once seeded, Analyze gets just the new user action(s), the completed reply, and a read-only JSON snapshot of the current simulation; it does not reread the books. The five in-character Thoughts questions apply only to NPCs present in the current scene. Off-screen routines can progress when in-story time and prerequisites allow; quiet turns can still return `{"statePatch":{},"mapPatch":{}}`. There is no second call or audit report. Rebuild once on an existing chat to pick up unencountered cast from its source material.
4. Changes are validated together before saving. Active off-screen records need a current place and concrete activity with a reason; the next new-turn Analyze asks the model to complete older gaps in the same call. If the returned agenda is still incomplete, Atlas names the missing fields and keeps the previous checkpoint. Omitted fields and tiles otherwise stay put. A step within a tile changes no geometry. Entering a mapped building reuses its floor plan; entering an uncharted site can generate its connected layout in the same turn. NPC pins distinguish confirmed, last-known and simulated positions. Simulated movement does not confirm a visit or give the player that knowledge. The extension counts completed, visible assistant turns on the selected branch, continuing from a recorded numeric counter when available. Swiping a reply keeps its turn number. Clicking Analyze again on the same committed reply does not call the model again.
5. Before the next RP generation, compatible presets receive **LumiAtlas scene brief**: the next conditional NPC/world beat, up to two planted setups, a live lead, and scene-relevant continuity. The full GM plan, locked and spent setups, and archives stay in Atlas. The brief is capped at 2,400 UTF-8 bytes; up to three nearby routes use at most 720 more. When active, the separate Ledger reference adds at most 3,000 bytes; omitted mechanics are not free or revoked. These budgets apply to Atlas-added text, not the entire RP prompt or its provider-specific token count.
   Historical Internal States blocks are compacted, and generation instructions
   for those blocks are removed from the supported preset pages. Unsupported or
   edited presets fail closed and are left completely unchanged.

This means off-screen NPC locations/agendas, memories, relationships, plot
threads and map pins can persist without the RP model rewriting the entire
simulation after every reply.

## Which maintenance action?

- **Analyze** handles the next completed reply. Regenerations with a verified pre-turn checkpoint still use exact replay.
- **Light Rebuild** in Atlas Settings checks the saved Atlas against recent edits, deletions, swipes, or missed replies using the **Updates** connection. It takes at most one call and does not reread lorebooks or send the full transcript. Atlas checks older revisions locally, sends only bounded comparison evidence, and applies a sparse patch. Untouched records and map layout stay put. It also works as a continuity check on a synced chat.
- **Full Rebuild** lives under **Major changes & recovery**. Use it for a fork, changes beyond the repair window, or a damaged checkpoint. Some older saves can catch up immediately but lack the before-image to repair an edit that happened before this update. A successful Analyze or Light Rebuild starts recording recent revisions for future repairs. Light Rebuild never starts Full Rebuild on its own.

## Features

- **Story direction**: Analyze and Rebuild plan NPC-driven Ki → Shō → Ten → Ketsu arcs when the story has a thread worth developing. Open **Arc** to see the next playable beat separately from the GM outline. Open **Chekhov** for setups waiting to be planted or unlocked, cues available for payoff, and resolved cues. Atlas checks what actually happened before advancing; it can leave a quiet scene alone. Existing saves pick up story planning on the next new-turn Analyze. Use Rebuild only if you want to recover setups from the full transcript.
- **Internal States sidecar**: 18 state sections including world/scene,
  on-screen and off-screen characters, profiles, memories, thoughts, directional
  dynamics, relationships, reputation, inventory, leads and notes.
- **Three Map Scales**:
  - **Local**: connected playable floor plans with entrances, circulation, exits,
    multi-floor navigation, and saved zones you can browse before entering.
  - **Region**: connected places with physical size markers, terrain tiles,
    roads, and character pins.
  - **World**: bordering regions/kingdoms/districts with distinct colors,
    roads, and character pins.
- **Incremental updates**: omitted records and fields are preserved; memory is
  append-only. Existing content is never replaced by a partial model response.
- **Inventory**: see equipped, carried and stashed gear separately; open bags to
  inspect their contents, search tracked items and notes, and view recorded
  balances by currency. Analyze updates affected items independently, and the
  turn recap shows confirmed count, equipment and balance changes. Old text
  inventories stay readable. No migration is required; run Rebuild if you want
  Atlas to reconstruct the whole inventory as individual records from the story.
- **State browser**: three dropdowns select the map or grouped state views.
  State is rendered as inert text. Ledger content appears only after an
  unambiguous `REVEALED` activation. Open **Ledger** from the character HUD or Full Atlas to view level, EXP, pools, attributes, abilities and quests. **This turn** keeps recorded changes, notices and checks separate from persistent totals. The menu reads the saved Ledger locally.
- **Ledger continuity**: the RP preset and its Ledger rules resolve checks, resource costs, progression and rewards. Analyze saves the selected reply's Ledger as a snapshot in the same pass, without a separate Ledger generation or reapplying its transactions. If your latest reply was already analyzed by an older build, click **Analyze** again on that same selected reply to import its Ledger locally without a model call. On compatible RP prompts, look for **LumiAtlas committed Ledger context** in Prompt Breakdown: the read-only sheet supplies recorded stats, abilities and quests, not a second transaction log. A regeneration uses the checkpoint from before the discarded reply. Atlas does not fabricate a reveal or independently roll checks and issue rewards.
- **Interactive map canvas**: pan, zoom, choose current/archived zones, toggle
  pins/roads/labels, and inspect tiles, occupants and routes.
- **Direct Atlas edits**: open Settings → Ask Atlas to make a change to request a correction to the current chat's saved state or maps. Use this after the latest reply has been analyzed. The background model applies a validated patch without sending a chat message or advancing the turn counter. This cannot edit the Ledger, preset, or transcript. A later Rebuild can replace corrections that aren't in the story.
- **Live background progress**: optional reasoning and JSON streaming preview.
- **Safety**: edits, deletions, swipes, regenerations and changed replies mark
  the simulation stale rather than silently overwriting the wrong turn.
  Light and Full Rebuild recheck the selected branch before and after the save.
  If the evidence changes mid-run or a patch is rejected, the previous checkpoint is kept.

## Setup

1. Install/update from `https://github.com/FriendlySucc/lumirpg-sidecar`.
2. Grant `generation`, `chats`, `chat_mutation`, and `interceptor` permissions.
3. Expand LumiAtlas directly beneath the newest message, then open Settings and select a background connection (for example
   Terra). This must not be a model route you want to avoid for simulation.
4. Keep "Enable for this chat" and "Auto-update after replies" enabled, then
   send a normal RP reply or click Analyze.

For the best offload behavior, use the currently supported Vexa Beta v3 preset
without modifying its Internal States, Atlas, GM Notebook, Router, or
Tail/Output blocks. If the fingerprint checks do not recognize the preset,
LumiAtlas still maintains its own state but leaves the RP prompt untouched.

## Updating from 0.4.x

Use **Extensions → LumiAtlas → Update**. No rebuild or field conversion is needed for a valid saved chat. v0.5 reads the old per-chat record and writes structured JSON to `lumi-atlas-v2/chats/` on the next successful save; read-only opens do not migrate or modify the original. It keeps the v1 checkpoint and connection settings. Rolling back to 0.4.x resumes that checkpoint, not subsequent v2 changes. Back up per-user extension storage before a downgrade; if you play more turns on an older version, Rebuild after re-upgrading to reconcile the transcript.

The ready message reports elapsed time and JSON output length. Compare ordinary turns with ordinary turns on the same connection and reasoning setting; a full initial build is not a useful latency baseline.

## Permissions

- `generation` — lists saved connections and runs the separate simulation call.
- `chats` / `chat_mutation` — reads the active chat and recent visible messages.
- `characters`, `personas`, `world_books` — optional reference reads for first-time setup and Rebuild, not routine Analyze.
- `interceptor` — supplies committed state to compatible RP prompts and
  compacts redundant historical state blocks before generation.

## Notes and limits

- The extension stores state per user and per chat; it does not modify the
  saved roleplay messages or the preset itself.
- Prompt offload is conservative and fingerprint-gated. Other presets continue
  to work as before, without LumiAtlas context injection.
- No live host or real-provider run is performed by the repository test suite;
  use a test chat first when updating.
