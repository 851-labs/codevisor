# The permission mode of a chat

A mode says what an agent may do without asking: read-only, ask first, accept edits, full access, or
Plan. Harnesses start every session in their own default, which is full access for Codex and Claude
Code. So the server stores what a person chose and applies it at every start.

## One source

`configSelections.mode` of the chat is the mode a person chose. Nothing else decides it. `current_mode_id`
in `session_attention_state` and the modes in the runtime state only say what an agent last announced.

`configSelections.modeBeforePlan` is the mode to return to after Plan.

Both travel with the chat's other picks: to forks, to other machines, to sandboxes and to the cloud's
copy. Apps and servers that don't know them leave them alone. `packages/api/src/chosen-mode.ts` has the
rules.

In a chat that runs in the cloud's sandboxes, the last mode the agent announced is the chosen one, as
every change goes through the agent there. The runner puts it into the same key when it starts the agent.

## Applying it

`packages/agent-runtime/src/start-in-mode.ts` is the only place that applies it: after the session is
open and before anything runs in it. That covers a restart, an update, a harness process that ended, a
fork, a new conversation for an old chat, and a chat on another machine. A turn that an update
interrupted goes on in the same mode, because the harness gets it before it resumes the turn.

When the harness doesn't offer the mode any more or refuses it, the session is closed and the message
isn't sent. The chat says so and asks for another mode. It never falls back to full access.

The Blood server does the same in `apps/server-blood`: the rules are in `harness/chosen_mode.blood`, a
start in `agents/chosen_start.blood`, and choosing in `sessions/modes.blood`. `chosen-modes` in
`apps/server-conformance/runner` gives both runners the same agents and compares them.

A chat without a stored mode starts as the harness does by itself. That includes chats whose mode was
chosen before the server stored it.

## Who changes it

| What happens                                    | `mode`                          | `modeBeforePlan`      |
| ----------------------------------------------- | ------------------------------- | --------------------- |
| A person chooses a mode                         | That mode                       | Gone                  |
| A person chooses Plan                           | Plan                            | The mode before       |
| A plan is approved, or the agent leaves Plan    | The mode before                 | Gone                  |
| The agent goes into Plan, in a chat with a mode | Plan                            | The mode before       |
| The agent announces another mode                | Stays: an agent can't choose it | Stays                 |
| A harness has its modes as an option of its own | The option's value              | As with a chosen mode |

Without a mode before Plan, a chat goes to full access after an approved plan, as it always did.

## What others inherit

- **A fork** keeps both keys.
- **An agent started by an agent**, on this machine, another one or a sandbox, and **a bot's fork** get
  no more rights than the one they come from. On the same harness that is the same mode. Under an agent
  that plans, and on another harness, it is `access:ask` or `access:autoEdit`: at its first start the
  harness's own mode for it is chosen and stored. Asking first means read-only where a harness has it,
  because what one harness does only after asking, another one may do in the project's folder without.
- The limit goes along with the order to start an agent, as `callerDefaults.configSelections.mode`. The machine of the
  starter writes it there, so an agent can't give itself more. A cloud sandbox puts it beside the order that it sends to
  the cloud, where it goes before the mode of the chat that the agent is put under.
- Where the limit would get lost, nobody is started: when the starter's mode can't be read, and when an agent is to go
  into a sandbox of another machine, whose order has no place for it.
- **Bots** have no Plan mode, so a stored Plan is left out for them.

Cursor, OpenCode, Grok Build and other ACP harnesses follow the same rules with the modes they offer.
Pi, Muse Code and Antigravity have no modes, so an agent that may not have full access can't start one of
them.
