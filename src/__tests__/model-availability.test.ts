import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { MODEL_AVAILABILITY_FILE } from "../constants.ts";
import { parseQuotaResetTime } from "../model-availability.ts";
import router, { loadModelAvailability, MODEL_AVAILABILITY_EVENT, setModelAvailability } from "../model-router.ts";

test("parseQuotaResetTime extracts timestamps from common quota error formats", () => {
	const now = Date.parse("2026-12-19T17:00:00Z");

	assert.equal(
		parseQuotaResetTime("Quota exceeded. Resets at 2026-12-19T18:00:00Z.", now),
		Date.parse("2026-12-19T18:00:00Z"),
	);
	assert.equal(
		parseQuotaResetTime('{"error":{"resets_at":1797703200}}', now),
		1_797_703_200_000,
	);
	assert.equal(
		parseQuotaResetTime('{"error":{"retry_after":45}}', now),
		now + 45_000,
	);
	assert.equal(
		parseQuotaResetTime("HTTP 429: Retry-After: Sat, 19 Dec 2026 18:00:00 GMT", now),
		Date.parse("2026-12-19T18:00:00Z"),
	);
	assert.equal(
		parseQuotaResetTime("Rate limit reached. Retry-After: 90", now),
		now + 90_000,
	);
	assert.equal(
		parseQuotaResetTime("Rate limit exceeded. Try again in 1h 30m.", now),
		now + 5_400_000,
	);
	assert.equal(
		parseQuotaResetTime("Usage limit reached. Available again at 19:00 UTC.", now),
		Date.parse("2026-12-19T19:00:00Z"),
	);
	assert.equal(
		parseQuotaResetTime("Quota exceeded. Resets at 2026-12-19T16:00:00Z.", now),
		undefined,
	);
	assert.equal(
		parseQuotaResetTime("HTTP 429: insufficient_quota", now),
		undefined,
	);
});

test("saves quota reset timestamps, skips cooled-down models, and switches back when available", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pi-router-availability-"));
	const originalDir = process.env.PI_CODING_AGENT_DIR;
	const originalLog = process.env.PI_MODEL_ROUTER_LOG;
	process.env.PI_CODING_AGENT_DIR = dir;
	delete process.env.PI_MODEL_ROUTER_LOG;
	t.after(async () => {
		if (originalDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = originalDir;
		if (originalLog !== undefined) process.env.PI_MODEL_ROUTER_LOG = originalLog;
		await rm(dir, { recursive: true, force: true });
	});

	const provider = "test-availability";
	const refs = (...ids: string[]) => ids.map((id) => ({ provider, id }));
	await writeFile(join(dir, "model-router.json"), JSON.stringify({
		classifier: { provider, id: "missing-classifier" },
		tiers: { cheap: refs("cheap"), general: refs("primary", "backup"), thinking: refs("deep") },
	}), { mode: 0o600 });

	const calls: string[] = [];
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	let primaryError: string | undefined = "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 3h31m45s.";
	let backupCallsTool = false;
	let emitAvailability: ((data: unknown) => void) | undefined;

	const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir, agentDir: dir, settingsManager, noExtensions: true, disabledBuiltinExtensions: ["mcp"],
		extensionFactories: [router, (pi) => {
			emitAvailability = (data) => pi.events.emit(MODEL_AVAILABILITY_EVENT, data);
			pi.registerTool({
				name: "wait_short",
				label: "Wait Short",
				description: "Wait briefly to simulate a tool call.",
				parameters: { type: "object", properties: {} } as unknown as Parameters<typeof pi.registerTool>[0]["parameters"],
				async execute() {
					await delay(80);
					return { content: [{ type: "text", text: "done" }], details: {} };
				},
			});
			pi.registerProvider(provider, {
				baseUrl: "https://example.invalid", apiKey: "test-key", api: provider,
				models: ["cheap", "primary", "backup", "deep"].map((id) => ({
					id, name: id, input: ["text"], reasoning: false, cost, contextWindow: 100_000, maxTokens: 1_000,
				})),
				streamSimple(model) {
					calls.push(model.id);
					const stream = createAssistantMessageEventStream();
					if (model.id === "primary" && primaryError) {
						const message: AssistantMessage = {
							role: "assistant", provider: model.provider, api: model.api, model: model.id, timestamp: Date.now(),
							usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
							content: [], stopReason: "error", errorMessage: primaryError,
						};
						stream.push({ type: "error", reason: "error", error: message });
						return stream;
					}
					if (model.id === "backup" && backupCallsTool) {
						backupCallsTool = false;
						const message: AssistantMessage = {
							role: "assistant", provider: model.provider, api: model.api, model: model.id, timestamp: Date.now(),
							usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
							content: [{ type: "toolCall", id: "call_wait", name: "wait_short", arguments: {} }],
							stopReason: "toolUse",
						};
						stream.push({ type: "done", reason: "toolUse", message });
						return stream;
					}
					const message: AssistantMessage = {
						role: "assistant", provider: model.provider, api: model.api, model: model.id, timestamp: Date.now(),
						usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
						content: [{ type: "text", text: `Answered by ${model.id}.` }],
						stopReason: "stop",
					};
					stream.push({ type: "done", reason: "stop", message });
					return stream;
				},
			});
		}],
	});
	await resourceLoader.reload();

	const sessionManager = SessionManager.inMemory(dir);
	const { session } = await createAgentSession({
		cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager, noTools: "builtin",
	});
	t.after(() => session.dispose());
	const model = session.modelRuntime.getModel("@maanuvazquez", "auto");
	assert.ok(model);
	await session.setModel(model);

	// 1. Primary hits a quota error with a reset time and fails over to backup.
	const beforeQuotaError = Date.now();
	await session.prompt("First task.");
	const afterQuotaError = Date.now();
	assert.deepEqual(calls, ["primary", "backup"]);
	const availabilityFile = join(dir, MODEL_AVAILABILITY_FILE);
	assert.equal((await stat(availabilityFile)).mode & 0o777, 0o600);
	const saved = await loadModelAvailability();
	const availableAt = saved[`${provider}/primary`];
	const resetDelay = 12_705_000;
	assert.ok(availableAt >= beforeQuotaError + resetDelay && availableAt <= afterQuotaError + resetDelay);

	// 2. Next turn skips primary while its saved timestamp is in the future.
	calls.length = 0;
	primaryError = undefined;
	await session.prompt("Second task while primary is cooling down.");
	assert.deepEqual(calls, ["backup"]);

	// 3. Mid-turn continuation switches back to primary once its timestamp passes.
	calls.length = 0;
	await setModelAvailability({ provider, id: "primary", availableAt: Date.now() + 40 });
	backupCallsTool = true;
	await session.prompt("Third task with tool continuation.");
	assert.deepEqual(calls, ["backup", "primary"]);
	const afterContinuation = sessionManager.buildSessionContext().messages.at(-1);
	assert.ok(afterContinuation?.role === "assistant");
	assert.equal(afterContinuation.model, "primary");
	assert.equal((await loadModelAvailability())[`${provider}/primary`], undefined);

	// 4. Another extension sets a future timestamp via pi.events.
	assert.ok(emitAvailability);
	calls.length = 0;
	emitAvailability({ provider, id: "primary", availableAt: Date.now() + 60_000 });
	await session.prompt("Fourth task after extension event.");
	assert.deepEqual(calls, ["backup"]);

	// 5. Another extension sets a past timestamp via pi.events, so the next turn returns to primary.
	calls.length = 0;
	emitAvailability({ provider, id: "primary", availableAt: Date.now() - 1_000 });
	await session.prompt("Fifth task after primary becomes available again.");
	assert.deepEqual(calls, ["primary"]);
	assert.equal((await loadModelAvailability())[`${provider}/primary`], undefined);
});
