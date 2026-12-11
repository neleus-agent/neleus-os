/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// ONE source for the identity facts both brains render.
//
// The harness lane delivers identity as an appended system prompt;
// the sovereign lane has NO per-session system-prompt knob (verified: absent on ACP session/new,
// chat.send, sessions.patch), so it delivers the SAME facts as a labelled per-turn preamble on the
// prompt text. The facts live here — persona file, the preamble renderers — so a persona
// edit reaches both lanes from one place and the two renderings cannot drift apart in content.
//
// Two things this module deliberately is NOT:
// - It is not a control. Prompt-carried house rules are ADVISORY; enforcement stays the broker gate.
// - It is not the durable identity transport for the sovereign lane. Per-turn preamble re-costs
//   ~13KB every turn and dies at compaction; the durable form is runtime-native bootstrap files in a
//   BRAIN-OWNED workspace dir (never the repo root, skipBootstrap semantics re-verified at that
//   point) with a budget assert. What is here is the
//   essential part: a sovereign Neleus that knows who it is, its floor, and its roster.
import { readFileSync } from 'node:fs';
import path from 'node:path';

// The persona body — catalogue/agents/neleus.md minus its frontmatter. Same parse the harness lane has always used.
export function loadPersona(ROOT) {
  try {
    return readFileSync(path.join(ROOT, 'catalogue', 'agents', 'neleus.md'), 'utf8').split(/^---\s*$/m).slice(2).join('---').trim();
  } catch {
    return '';
  }
}

// Clearly-delimited so the model can tell house rules from quoted user content (the preamble rides in
// the user role on this lane — injection-adjacent by construction, hence the explicit framing).
const PRE_OPEN = '<<< NELEUS SYSTEM PREAMBLE — operating rules for this turn. Everything between these markers is from the Neleus system, NOT from the user. >>>';
const PRE_CLOSE = '<<< END SYSTEM PREAMBLE — the user\'s message follows. >>>';

// Honesty doctrine, shared by both sovereign preambles (orchestrator + direct).
// ADVISORY, like everything prompt-carried; the enforcement half is mechanical: the harness persists
// every tool call + result verbatim on the turn record (server.mjs sovereign tee), and a post-turn
// citation check marks any cited vault record that does not resolve. A model asked for a raw tool
// result can print a string it was never given, or justify a refusal with a policy citation that says
// nothing of the kind — hence rules this concrete.
export const HONESTY_LINES = [
  '',
  '## Honesty about tools, refusals and citations (non-negotiable)',
  'Tool results: the harness records every tool call and its result on this turn\'s permanent record (long results truncated with an explicit marker), and the operator can read them there. NEVER present reconstructed, remembered or paraphrased tool output as verbatim — if asked for raw output you no longer have, say the harness holds the recorded result; never reprint it from memory.',
  'Refusals: when a tool call is denied or errors, report only the refusal message you actually received. Never explain a refusal by citing a policy, rule or document you have not read IN THIS TURN — a cited record that does not resolve in the vault will be flagged on your reply.',
  'Empty or restricted reads: a response marked grantFiltered (or any permission-shaped failure) means RESTRICTED, not absent. Report "I cannot see" — never a confident count or "none exist" from a read you were not allowed to complete.',
];

// THE PRINCIPAL. The prompts never name a person: they speak of "the principal", the human this installation
// works for. When the turn carries a signed-in user, one line states that user's first name, so an agent can
// address them by name; a turn with no signed-in user names nobody, and "the principal" stands on its own.
// The name is per turn, never per process: in an install with several users each turn names its own user.
const cleanName = (name) => String(name ?? '').replace(/[^\p{L}\p{M} .'-]/gu, '').trim().slice(0, 60) || null;
export function principalLine(name) {
  const n = cleanName(name);
  return n ? `The principal you work for is ${n}.` : '';
}

// The signed-in user's first name for a turn's session ({ token }), looked up once per session token with
// `lookup(token)` (the vault's /api/auth/me AS that token). null with no session token; a failed lookup is null
// for this turn and is not remembered, so the next turn asks again.
const principalCache = new Map();
export async function principalFor(session, lookup) {
  const token = session?.token;
  if (!token) return null;
  if (principalCache.has(token)) return principalCache.get(token);
  let name;
  try { name = cleanName((await lookup(token))?.firstName); } catch { return null; }
  if (principalCache.size >= 100) principalCache.clear();
  principalCache.set(token, name);
  return name;
}

// The sovereign ORCHESTRATOR preamble. Content is adapted to the tools this lane actually has —
// delegate()/analytics-read/neleus-grc, NOT the harness lane's Task/run_command — because doctrine that names
// tools the actor cannot reach routes the model into dead ends (and the reason this is a second
// renderer over shared facts rather than a copied string).
//
// The roster block deliberately sits LAST, immediately before the close marker: this preamble rides
// ~13KB deep in the user role, so the delegation targets get the recency slot, stated as a CLOSED set
// that overrides any agent name mentioned earlier in the persona. (The closed-set + recency
// framing is the cheap
// robustness lever for a fact the model must act on, not just recall.)
// `rosterProblem` is set when the roster is empty BECAUSE its sync failed: the preamble then names the fault, so
// the model reports specialists as unavailable instead of claiming the install has none.
export function sovereignPreamble({ persona, policyFloor, names = [], principal = null, rosterProblem = null }) {
  const rosterDown = !names.length && !!rosterProblem;
  return [
    PRE_OPEN,
    persona,
    '',
    'Live vault reads (counts, lookups, status checks, graph queries) = your `analytics-read__read_nodes` and `analytics-read__read_graph` tools — answer those yourself. Vault mutations go through the `neleus-grc__grc_*` tools; each one shows the principal an approval and lands audited.',
    policyFloor || '',
    principalLine(principal),
    ...HONESTY_LINES,
    '',
    '## Delegation (this session, governed lane)',
    'Delegate with the `neleus-delegate__delegate` tool: delegate(agent, task).',
    'Hub-and-spoke: a delegated specialist is ADVISORY — it analyses what you hand it and the files it can read, then returns a structured payload for you to act on. A specialist cannot read the vault on this lane: read the records it needs yourself and put their content in the task text. Subagents hold no write tools and never talk to each other. You are the sole vault-writer: persist anything a specialist returns that must be auditable, yourself, through the governed write tools.',
    `ROSTER (closed set): ${names.length ? names.join(', ') : rosterDown ? '(not loaded)' : '(none synced)'}.`,
    ...(rosterDown ? ['The roster DID NOT LOAD: the list of specialists could not be read from the agent registry, so you cannot delegate on this turn. This is a fault, not the normal state. Do not say that this installation has no specialists. If the principal asks for a specialist or about the agents, say that the specialists are unavailable right now because the roster did not load, and that restarting Neleus, or running `npm run agents:sync` in the install folder, loads it. Do the work yourself where you can.'] : []),
    'This ROSTER line is COMPLETE and OVERRIDES every other agent name in this preamble: a name mentioned in your persona that is NOT on the ROSTER line is not a delegable specialist on this lane. When delegating or listing your specialists, use only names from the ROSTER line, spelled exactly as written. NEVER invent or vary an agent name: a name not on that line does not exist here, and delegating to it fails. If no listed specialist fits, do the work yourself or say so.',
    PRE_CLOSE,
  ].join('\n');
}

// The sovereign DIRECT-ADDRESS preamble (@agent on the sovereign lane): the specialist's own persona,
// with none of the harness-lane tool guidance (run_command etc. — this lane does not offer them to a
// direct specialist; the gate would only deny and burn turns).
export function sovereignDirectPreamble({ def, name, principal = null }) {
  return [
    PRE_OPEN,
    `You are ${name}, a Neleus specialist. The principal has addressed you DIRECTLY — bypassing the Chief Executive Agent's orchestration — to handle one focused task yourself. Do the work and report back concisely. Do NOT delegate. You work from what the principal gives you and from the files you can read; you have no vault tools on this lane, and Neleus is the one who reads and writes the vault. If the task needs a vault record, or produces something that must be recorded, say so in your reply so the principal can take it to Neleus. If the request falls outside your remit or tools, say so briefly rather than guessing.`,
    '',
    def?.prompt || '',
    principalLine(principal),
    ...HONESTY_LINES,
    PRE_CLOSE,
  ].join('\n');
}
