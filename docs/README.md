# Pi Model Router

Select `@maanuvazquez/auto` to have Pi choose a chat model for each new user turn.

## Install from GitHub

Use Pi 1.6.1 and Node.js 24 or later. Set `OPENAI_API_KEY` for OpenAI chat models and Luna Decisions. Set `TYPESAFE_API_KEY` if you want to use Jev. If you use ChatGPT sign-in for the `openai` provider, use `/logout` for that provider before you use Luna Decisions with an API key.

```sh
pi install git:github.com/MaanuVazquez/pi-model-router
```

Start Pi, then [set up automatic routing](#set-models-for-automatic-routing).

## Install from a local copy

1. Open a terminal in the package directory. Check that you have Pi 1.6.1 and Node.js 24 or later.

   ```sh
   pi --version
   node --version
   ```

2. Set `TYPESAFE_API_KEY` for Jev and `OPENAI_API_KEY` for the OpenAI chat models and Luna Decisions. Do not put either key in the package or in source control. If you use ChatGPT sign-in for the `openai` provider, use `/logout` for that provider first. Pi does not use the API key for Decisions while that sign-in is active.

3. Run the extension once without installing it.

   ```sh
   pi -e ./src/model-router.ts
   ```

4. Close that session. Install the package from the same directory.

   ```sh
   pi install "$PWD"
   pi list
   ```

   Pi loads the package from this directory. It does not copy the files. Use `pi install -l "$PWD"` instead to install it only for this project. Pi must trust the project to load that installation.

5. Start Pi, or run `/reload` in an existing session. Then [set up automatic routing](#set-models-for-automatic-routing).

To remove the package, run `pi remove "$PWD"` from the package directory. Add `-l` if you installed it for this project only.

## Set models for automatic routing

A new installation does not assign any chat models or change your default model.

1. Run `/model-router` and choose a tier. Select a primary chat model, then select backups in the order Pi should try them. Choose **Save model order** to apply the list. Repeat for cheap, general, and thinking.
2. Open `/model` and highlight `@maanuvazquez/auto`.
3. Press **Ctrl+S** to set it as the default for new sessions.

Run `/model-router` to see every saved model on its own numbered line under its tier. The model picker shows the saved order before your first selection. It then shows the new order as you select models. To replace a tier's list, run a command such as `/model-router cheap` and select the full list again. Press **Esc** to cancel without changing the saved list. The extension stores your choices in `model-router.json` in the Pi agent directory. They apply to all sessions that use that directory. An existing single-model setting still works. If you used `openai/auto` before, select the new virtual model in step 2.

In the terminal model picker, type part of a provider name or model ID to filter the list as you type. Use the arrow keys to move through the matches and press **Enter** to select one. Clear the search to show all choices again. The pickers offer only models that Pi marks as available with the current provider credentials. The overview still shows saved models if they are no longer available.

## Choose a classifier

Run `/model-router classifier`, or choose **classifier** in the `/model-router` menu. Pi lists available classifier models separately from chat models. The menu shows your saved choice.

Choose **Automatic (Jev, then Luna Decisions)** to restore the default classifier order. If you select a specific classifier, the router uses only that classifier. If it is unavailable or returns an error, the router uses the general tier.

## Routing policy

| Tier | Tasks |
| --- | --- |
| cheap | Routine work: split completed changes into commits and push, look up the next GitHub issue, read or summarize named files, or make a small edit |
| general | Standard implementation, code review, debugging, or analysis across files |
| thinking | Hard diagnosis, broad refactors, and architecture trade-offs |

Luna Decisions is a classifier. It does not set the chat model for any tier.

In automatic mode, the router tries hosted Jev first. If Jev is unavailable or returns an error, such as a quota or rate limit, the router tries Luna Decisions. If neither classifier is available or both return errors, the router uses the general tier. A successful classifier result below 55% also uses the general tier without a second classifier call.

The classifier gets up to 8,000 characters from the current user message and 2,000 from the previous user message. It gets an image flag but no image data, tool output, or separate repository files. The classifier provider receives this input. In automatic mode, TypeSafe receives it when Jev is called, and OpenAI receives it when Luna Decisions is called. If you save [correction examples](#correct-a-routed-reply), classifier calls can also include those examples.

For each new user turn, the router starts with the first available model in the selected tier. If a provider reports a rate limit or a usage quota error, the router moves to the next available model in that tier and resumes the same turn. If the error includes a reset or retry time, the router saves that availability timestamp in `model-router-availability.json` in the Pi agent directory and skips that model until the timestamp passes. If all configured models in a tier have future timestamps, the router falls back to the first available model in the tier.

If Antigravity reports that the current turn is too large, the router skips models from the failed provider and resumes on the next available model from a different provider in the same tier. It does not switch tiers during failover. If there is no backup left, Pi handles the error as usual.

Tool follow-ups stay on the model that answered last unless a higher-priority model in the same tier has a saved availability timestamp that has now passed. When that timestamp passes, the router switches back to the higher-priority model on the next user turn or tool follow-up and clears the expired timestamp. Retries for other errors stay on the failed model. Direct requests, such as compaction summaries, use the first available cheap model but do not switch models after a provider error. Pi clamps the requested thinking level to the chosen model's supported levels.

## Correct a routed reply

Pi shows `Model used: provider/model (cheap|coding|thinking)` below each completed text reply from the router. The line names the model that answered, including after failover. It is part of the local transcript and is not sent to models. The label `coding` is the existing `general` tier in `/model-router`.

Run `/model-router-should cheap`, `/model-router-should coding`, or `/model-router-should thinking` to correct the last routed reply on the current branch. The router saves the corrected prompt as an example. Future classifier calls use examples from the same working directory to guide routing for similar tasks. The classifier still decides the tier for each new prompt. The normal 55% threshold applies. An exact repeat uses the saved tier directly. The correction does not redo the reply or change tier models. Prompts with images are not eligible. Run `/model-router-should clear` after a reply to remove the example for that prompt.

The private `model-router.json` file stores up to 60 examples, with up to six recent examples for each working directory. Each example includes up to 2,000 characters of prompt text. The router sends the example text and tier to the active classifier provider, but does not send the example's directory path or hash. This happens even when routing logs are off. Do not correct prompts that contain secrets or data you cannot send to the classifier. Older hash-only corrections still match exact prompts. To teach the classifier from one, correct that prompt again.

## Try an explicit model handoff

Routine requests still use normal automatic routing. For a harder task with separable work, run `/skill:model-handoff Use provider/model:low for the workers. <task>` in a harness with a subagent tool. Replace `provider/model:low` with a cheap physical model and supported effort. Run `/reload` first if the skill is not in the command list. Without the package installed, start Pi with `--skill ./skills/model-handoff` from this directory.

The main model can ask a read-only worker to map the code. It then writes a bounded plan and acceptance checks before it delegates edits. The worker stops if the plan does not fit. The main model reviews the result and runs the checks before it reports completion. The skill does not switch models after the first edit or change the router's failover policy.

To compare the pilot with normal routing, run the same tasks in fresh sessions from the same clean Git revision. Use normal routing for routine control tasks. For mixed tasks, keep the main model and effort the same in both runs and use the handoff skill in only one run. Check the final result against the same acceptance checks. Compare total elapsed time and token use across the main session and workers, including failed calls and escalations. This is an opt-in pilot. Do not assume that a cheaper worker makes the full task cheaper.

## Set model availability from other extensions

Other extensions can set or clear a model's availability timestamp in two ways:

1. Emit an event on `pi.events`:

   ```ts
   pi.events.emit("model-router:set-availability", {
     provider: "openai",
     id: "gpt-6.2-sol",
     availableAt: Date.now() + 5 * 60_000, // epoch ms, ISO string, Date, or null to clear
   });
   ```

2. Call the exported helper function:

   ```ts
   import { setModelAvailability } from "pi-model-router/src/model-router.ts";

   await setModelAvailability({
     provider: "openai",
     id: "gpt-6.2-sol",
     availableAt: "2026-12-19T18:00:00Z", // epoch ms, ISO string, Date, or null to clear
   });
   ```

## Record routing decisions

Logging is off by default. To collect examples for tuning on macOS or Linux, start Pi with an absolute log path in a private local directory:

```sh
PI_MODEL_ROUTER_LOG="$HOME/.pi/agent/model-router.jsonl" pi --model @maanuvazquez/auto
```

Each completed routing decision for a new user turn appends one JSON line. The line includes the timestamp, selected tier, the same bounded text and image flag used for routing, each classifier's status and available scores, the preferred and selected chat models, and the requested thinking level. It does not include image bytes, tool results, or provider error messages. It does not record tool follow-ups, retries, or compaction requests.

The router creates the file with owner-only permissions. Use an existing directory that other users cannot write to. If a write fails, the router warns and still selects a model. Logging makes no extra network requests.

Prompt text is not redacted. Keep the log out of Git and cloud sync. Review it before you share it or use it for training. Unset `PI_MODEL_ROUTER_LOG` to stop logging. Remove or rotate the file yourself. The log records the router's decision, not the correct tier or the quality of the answer.

## Review routing decisions

In an interactive Pi session with logging enabled, run `/router-report` to summarize the last 24 hours. The report shows which models handled new turns and why the router selected the general tier.

The report also counts general routes where cheap was the classifier's top choice and its score was at least 50% but below 55%. This is an estimate of which routes a lower cheap threshold could change. The log does not show whether the cheap-tier model was available at the time or whether it would have completed the task well.

Run `/router-report --review` to show up to ten recent candidates by line number. Open those lines in the private log and mark each task as `cheap enough`, `general needed`, or `unsure` in your own notes. The command does not display prompts, send data, or change the routing rule.

## Classifier comparison

See [Jev vs. Luna Decisions](classifier-evaluation.md) for the test prompts and results.

## Check the router

Pi supplies the runtime APIs. You do not need to run npm to use the local extension. To develop the extension, install the pinned development dependencies and run the checks:

```sh
npm ci
npm run typecheck
npm test
pi --offline --no-extensions -e ./src/model-router.ts --list-models @maanuvazquez/auto
```
