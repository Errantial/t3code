# Fork features

## Provider concurrency

An environment can limit simultaneous provider operations by driver in its server settings. The policy starts disabled. Enable it when a host needs to share provider capacity across several threads. Work waiting for a permit can still be stopped.

## Project checkout roots and linked environments

In Project settings, record the checkout path for each linked environment. For a launch, delegation, or handoff that infers the destination from your current project, T3 uses the repository identity and the configured root to select a registered checkout. An explicit destination project takes precedence. Update the saved path when a checkout moves.

## MCP thread tools

Use the thread and workspace digest tools to get a compact summary. Thread references can use a unique short ID or alias. Thread search can include archived threads and search linked environments. Model selections use the advertised reasoning options, and launch, send, and configure accept an effort shorthand such as `high` when the model offers that level.

## Saved threads and instruction files

Save a thread to find it in the Saved view. Removing it from Saved keeps the conversation.

Open **Settings → Threads → Instruction files** from the primary server to edit managed global and project instructions, configure provider sync targets, and choose project profiles. Sync detects edits made in the checkout and preserves them unless you explicitly force a rewrite. Choose optional files from the new-thread composer to add context for individual threads. Hosted web and linked-environment connections do not have access to the instruction library.

## Tokens per second and pins

**Settings → Labs → Show tokens/sec** controls the throughput readout. It appears when the provider reports complete main-turn usage, using elapsed turn time that can include tool work.

Pinning keeps a thread from settling automatically. Turn off **Pinned threads on top** to show pinned threads in activity order with Working threads. The dedicated pinned shelf supports manual order.

## Fleet updates

The About page checks the fork release feed for connected environments and shows which machines can update themselves. MCP's `fleet_status` shows the same status. `fleet_update` plans an update by default. A real update requires explicit confirmation and write access, and restarts the target machine's T3 server.

## Swarms

Use the swarm composer command or the command palette to draft a brief, or call `create_swarm` from an architect thread. The returned roster lists the child threads. The sidebar shows counts for recorded swarms, and the chat panel lists delegated child agents.

The architect can use `swarm_status` to see retry state, `swarm_retry` to retry members, and `swarm_cancel` to stop members and their scheduled retries. Local turn budgets carry across replacement attempts. `swarm_verify` requires full access and a member worktree.

## OpenCode workflows

An OpenCode plugin can run a multi-agent workflow as one background tool call. When its `workflow` tool publishes run metadata, the thread shows the same workflow card as Claude: phases, one row per agent with model, tokens and duration, and a Stop control. Agent rows open the child session. The plugin is installed in OpenCode, not in T3.

## Status estimates and keyboard navigation

The composer shows an **Estimate** while the thread works. The selected model receives a compact summary of the current request and recent activity, so treat the estimate as a forecast. In Settings you can turn it off, choose the model, change the interval, and control which details appear.

Use **Ctrl+Tab** and **Ctrl+Shift+Tab** to move through visible sidebar rows in the desktop app. The shortcuts wrap and skip collapsed rows. Browsers usually reserve these chords for browser tabs. Choose another binding under **Settings → Keybindings** to use the shortcuts in web.
