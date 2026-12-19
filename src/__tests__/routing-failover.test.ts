import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import router from "../model-router.ts";

test("Pi resumes the same turn on ordered backups after provider limits", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "pi-router-failover-"));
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
	const provider = "test-router";
	const otherProvider = "test-router-other";
	const refs = (...ids: string[]) => ids.map((id) => ({ provider: id === "last" ? otherProvider : provider, id }));
	await writeFile(join(dir, "model-router.json"), JSON.stringify({
		classifier: { provider, id: "missing-classifier" },
		tiers: { cheap: refs("cheap"), general: refs("primary", "missing", "backup", "last"), thinking: refs("deep") },
	}), { mode: 0o600 });

	const calls: string[] = [];
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	const backupErrors = ["HTTP 503: server error", "HTTP 429: too many requests", "insufficient_quota"];
	let primaryError = "insufficient_quota";
	let lastError: string | undefined;
	const settingsManager = SettingsManager.inMemory({ retry: { enabled: true, maxRetries: 2, baseDelayMs: 1 } });
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir, agentDir: dir, settingsManager, noExtensions: true, disabledBuiltinExtensions: ["mcp"],
		extensionFactories: [router, (pi) => {
			for (const id of [provider, otherProvider]) pi.registerProvider(id, {
				baseUrl: "https://example.invalid", apiKey: "test-key", api: id,
				models: (id === provider ? ["cheap", "primary", "backup", "deep"] : ["last"]).map((id) => ({
					id, name: id, input: ["text"], reasoning: false, cost, contextWindow: 100_000, maxTokens: 1_000,
				})),
				streamSimple(model) {
					calls.push(model.id);
					const errorMessage = model.id === "primary" ? primaryError
						: model.id === "backup" ? backupErrors.shift() : lastError;
					const stream = createAssistantMessageEventStream();
					const message: AssistantMessage = {
						role: "assistant", provider: model.provider, api: model.api, model: model.id, timestamp: Date.now(),
						usage: { ...cost, totalTokens: 0, cost: { ...cost, total: 0 } },
						content: errorMessage ? [] : [{ type: "text", text: "Completed on the backup." }],
						stopReason: errorMessage ? "error" : "stop", errorMessage,
					};
					stream.push(errorMessage ? { type: "error", reason: "error", error: message } : { type: "done", reason: "stop", message });
					return stream;
				},
			});
		}],
	});
	await resourceLoader.reload();
	const sessionManager = SessionManager.inMemory(dir);
	const { session } = await createAgentSession({ cwd: dir, agentDir: dir, resourceLoader, settingsManager, sessionManager, noTools: "all" });
	t.after(() => session.dispose());
	const model = session.modelRuntime.getModel("@maanuvazquez", "auto");
	assert.ok(model);
	await session.setModel(model);
	await session.prompt("Continue my task.");

	assert.deepEqual(calls, ["primary", "backup", "backup", "last"]);
	const context = sessionManager.buildSessionContext().messages;
	assert.equal(context.filter((message) => message.role === "user").length, 1);
	const response = context.at(-1);
	assert.ok(response?.role === "assistant");
	assert.equal(response.stopReason, "stop");
	assert.deepEqual(response.content, [{ type: "text", text: "Completed on the backup." }]);

	calls.length = 0;
	lastError = "Monthly usage limit reached";
	await session.prompt("Try the next task.");
	assert.deepEqual(calls, ["primary", "backup", "last"]);
	const failure = sessionManager.buildSessionContext().messages.at(-1);
	assert.ok(failure?.role === "assistant");
	assert.equal(failure.errorMessage, lastError);

	calls.length = 0;
	primaryError = "Error: The current turn is too large for Antigravity. Shorten your message or start a new turn with smaller tool results.\n If this looks like a pi bug, use /bug to send a report to the developers.";
	lastError = undefined;
	await session.prompt("Continue this task on another provider.");
	assert.deepEqual(calls, ["primary", "last"]);
	const recovered = sessionManager.buildSessionContext().messages.at(-1);
	assert.ok(recovered?.role === "assistant");
	assert.equal(recovered.provider, otherProvider);
	assert.equal(recovered.stopReason, "stop");
});
