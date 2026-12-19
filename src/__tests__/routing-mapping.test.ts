import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext, ExtensionVirtualModel, ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import { getKeybindings } from "@earendil-works/pi-tui";
import router from "../model-router.ts";

test("/model-router saves tier models and lets users select or reset the routing classifier", async (t) => {
	const directory = await mkdtemp(join(tmpdir(), "pi-router-settings-"));
	const originalDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = directory;
	t.after(async () => {
		if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = originalDir;
		await rm(directory, { recursive: true, force: true });
	});

	let command: Parameters<ExtensionAPI["registerCommand"]>[1] | undefined;
	let definition: ExtensionVirtualModel | undefined;
	router({
		on() {},
		registerCommand(name: string, options: Parameters<ExtensionAPI["registerCommand"]>[1]) {
			if (name === "model-router") command = options;
		},
		registerEntryRenderer() {},
		registerVirtualModel(model: ExtensionVirtualModel) { definition = model; },
	} as unknown as ExtensionAPI);
	assert.ok(command);
	assert.ok(definition);
	const virtualModel = definition;

	const available = [
		{ provider: "openai", id: "gpt-6-luna" },
		{ provider: "openai", id: "gpt-6.2-sol" },
		{ provider: "openai", id: "gpt-6.2-astra" },
		{ provider: "anthropic", id: "claude-haiku" },
		{ provider: "google", id: "gemini-standard" },
		{ provider: "anthropic", id: "unavailable-model" },
	];
	await writeFile(join(directory, "model-router.json"), JSON.stringify({
		tiers: {
			sol: { provider: "google", id: "gemini-standard" },
			thinking: { provider: "openai", id: "gpt-6.2-astra" },
		},
	}), { mode: 0o600 });
	const jev = { provider: "typesafe", id: "jev-latest" };
	const custom = { provider: "openai", id: "decisions/test" };
	let classifiers = [jev, custom];
	const selections = ["anthropic/claude-haiku", "openai/gpt-6-luna", "Save model order"];
	const chatOptions: string[][] = [];
	let classifierOptions: string[] = [];
	let routingSummary = "";
	const tierPrompts: string[] = [];
	let notice = "";
	const ctx = {
		modelRegistry: {
			getAvailable: () => available.filter((model) => model.id !== "claude-haiku"),
			async getAvailableOfType(type: string, provider?: string) {
				if (type === "chat") return available.slice(0, -1).filter((model) => !provider || model.provider === provider);
				return type === "classifier" ? classifiers.filter((model) => !provider || model.provider === provider) : [];
			},
			classify: async (model: typeof custom) => {
				const choice = model.id === custom.id ? "cheap" : "thinking";
				return { stopReason: "stop", answers: { tier: { type: "choice", choice, confidence: 0.9, probabilities: { [choice]: 0.9 } } } };
			},
		},
		ui: {
			async select(title: string, options: string[]) {
				if (title.startsWith("Choose a routing setting")) {
					routingSummary = title;
					return options.find((option) => option === "cheap");
				}
				if (title === "Choose a classifier") classifierOptions = options;
				if (title.startsWith("Choose cheap model")) {
					tierPrompts.push(title);
					chatOptions.push(options);
				}
				const selected = selections.shift();
				if (selected) assert.ok(options.includes(selected), `Missing option: ${selected}`);
				return selected;
			},
			notify(message: string) { notice = message; },
		},
	} as unknown as ExtensionCommandContext;

	await command.handler("", ctx);
	assert.ok(!chatOptions[0].includes("anthropic/unavailable-model"));
	assert.match(routingSummary, /cheap: not set\ngeneral:\n  1\. google\/gemini-standard\nthinking:\n  1\. openai\/gpt-6.2-astra\nclassifier: automatic/);
	assert.match(tierPrompts.at(-1) ?? "", /New order:\n  1\. anthropic\/claude-haiku\n  2\. openai\/gpt-6-luna/);
	assert.match(notice, /Saved anthropic\/claude-haiku, openai\/gpt-6-luna for cheap tasks/);
	assert.match(notice, /Ctrl\+S on @maanuvazquez\/auto/);
	const path = join(directory, "model-router.json");
	const saved = await readFile(path, "utf8");
	assert.deepEqual(JSON.parse(saved), {
		tiers: { cheap: [available[3], available[0]], general: [available[4]], thinking: [available[2]] },
	});

	selections.push("openai/gpt-6-luna");
	const promptCount = tierPrompts.length;
	await command.handler("cheap", ctx);
	assert.match(tierPrompts[promptCount], /Saved order:\n  1\. anthropic\/claude-haiku\n  2\. openai\/gpt-6-luna/);
	assert.equal(await readFile(path, "utf8"), saved);

	selections.push("openai/decisions/test");
	await command.handler("classifier", ctx);
	assert.deepEqual(classifierOptions, ["Automatic (Jev, then Luna Decisions)", "typesafe/jev-latest", "openai/decisions/test"]);
	await command.handler("", ctx);
	assert.match(routingSummary, /cheap:\n  1\. anthropic\/claude-haiku\n  2\. openai\/gpt-6-luna\n/);
	assert.match(routingSummary, /classifier: openai\/decisions\/test/);

	const route = () => virtualModel.route({
		reason: "user", messages: [{ role: "user", content: "Small task", timestamp: 1 }], thinkingLevel: "medium",
	} as unknown as ModelRouteRequest, ctx as ExtensionContext);
	assert.equal((await route()).model.id, "claude-haiku");

	classifiers = [jev];
	assert.equal((await route()).model.id, "gemini-standard");
	selections.push("Automatic (Jev, then Luna Decisions)");
	await command.handler("classifier", ctx);
	assert.equal((await route()).model.id, "gpt-6.2-astra");

	await command.handler("unknown", ctx);
	assert.match(notice, /Usage: \/model-router/);

	let screens = 0;
	await command.handler("cheap", {
		...ctx,
		mode: "tui",
		ui: {
			...ctx.ui,
			async custom(factory) {
				return new Promise((done) => {
					const tui = { requestRender() {} } as Parameters<typeof factory>[0];
					const theme = { fg: (_color: string, value: string) => value } as Parameters<typeof factory>[1];
					const picker = factory(tui, theme, getKeybindings() as Parameters<typeof factory>[2], done);
					assert.ok(!(picker instanceof Promise));
					if (screens++ === 0) {
						assert.doesNotMatch(picker.render(100).join("\n"), /unavailable-model|Search models/);
						for (const key of "GEMINI") picker.handleInput?.(key);
						const filtered = picker.render(100).join("\n");
						assert.match(filtered, /→ google\/gemini-standard/);
						assert.doesNotMatch(filtered, /openai\/gpt-6\.2-sol/);
					}
					picker.handleInput?.("\r");
				});
			},
		},
	});
	assert.match(notice, /Saved google\/gemini-standard for cheap tasks/);
});
