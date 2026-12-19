---
name: model-handoff
description: Splits a hard coding task into read-only exploration, planning, and bounded execution. Use when the user requests an explicit model handoff pilot.
disable-model-invocation: true
---

# Model handoff pilot

Keep the main model responsible for design, review, and escalation. Use this pilot only for the current request. Do not change the default model, router settings, or failover policy.

## 1. Check the scope

- If the whole request is routine, do it directly. Do not spawn a worker for a lookup, a named-file summary, or work that is already ready to commit.
- Use one cheap model for exploration and bounded execution unless the user names a separate execution model. Pass the physical model and effort explicitly. Do not pass `@maanuvazquez/auto` or silently inherit the main model. If no worker model was supplied or the tool cannot use it, continue in the main session and report that the pilot did not run.
- Use an isolated Git worktree at the task's base revision for each worker. Do not delegate a step that depends on uncommitted changes the worker cannot see. Do not stash, copy, or commit the user's changes to prepare a worktree.

## 2. Explore without edits

If the task needs a code map, give one worker a bounded question and starting file paths. Allow only read, list, and search tools. Do not give it shell, edit, write, or network tools. If the harness cannot enforce this tool limit, explore in the main session.

Ask for file and line references, callers, relevant checks, and open questions. Verify the references that affect the plan. Skip the worker if the main session already has the evidence.

## 3. Write the handoff before edits

Make the design decisions in the main session. If the user asked only for analysis or a plan, stop without an execution worker. If implementation is authorized and the remaining work is bounded, give the execution worker this brief:

- **Goal:** The behavior to change and the behavior to preserve.
- **Scope:** The base revision, files it can change, and changes it must not make.
- **Plan:** The steps and decisions the worker must follow.
- **Acceptance checks:** The commands to run and the results that show the behavior is correct.
- **Stop conditions:** Stop and report if the evidence contradicts the plan, a change needs to go outside scope, or an acceptance check cannot pass within scope. Do not guess at a design decision. Do not commit, push, or publish.

Keep uncertain or high-risk changes with the main model. A successful first edit is not a signal to hand off the rest of the task.

## 4. Review and finish

Review the worker's diff against the brief before integrating it. Run the acceptance checks on the integrated result. If the worker stops, the main model resolves the blocker or reports it. Do not retry the same brief on another cheap worker without resolving the blocker.

Report which roles ran on which models, whether the task escalated, and which checks passed. For a comparison run, record wall time and input, cached input, and output tokens across the main session and workers when available. Mark missing usage data as unknown.

Example: Use `/skill:model-handoff Use provider/model:low for the workers. Correct the display label formatter and preserve its public API.` A worker can trace the formatter's callers. The main model specifies the expected output and the check before it assigns the edit.
