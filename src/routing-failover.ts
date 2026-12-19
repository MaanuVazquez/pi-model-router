import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ModelRoute } from "@earendil-works/pi-coding-agent";
import { ANTIGRAVITY_TURN_LIMIT, USAGE_ERROR } from "./constants.ts";
import { loadModelAvailability, modelKey, parseQuotaResetTime, setModelAvailability } from "./model-availability.ts";
import { loadRoutingSettings } from "./routing-settings.ts";
import { getRoutingState } from "./routing-state.ts";
import type { ModelAvailabilityMap, ModelReference, RoutingTier } from "./types.ts";

export async function availableModel(
	registry: ExtensionContext["modelRegistry"],
	models: ModelReference[],
	availability?: ModelAvailabilityMap,
	now = Date.now(),
	signal?: AbortSignal,
): Promise<ModelRoute["model"] | undefined> {
	const cached = registry.getAvailable();
	const fresh = new Map<string, readonly ModelRoute["model"][]>();
	const ready = (model: ModelReference) => (availability?.[modelKey(model)] ?? 0) <= now;
	for (const model of [...models.filter(ready), ...models.filter((model) => !ready(model))]) {
		signal?.throwIfAborted();
		const matches = (candidate: ModelRoute["model"]) => candidate.api !== "pi-virtual" &&
			candidate.provider === model.provider && candidate.id === model.id;
		const cachedMatch = cached.find(matches);
		if (cachedMatch) return cachedMatch;

		// Pi's cached list can lag behind the provider catalog used by the model picker.
		let providerModels = fresh.get(model.provider);
		if (!providerModels) {
			providerModels = await registry.getAvailableOfType("chat", model.provider, { signal }).catch(() => []);
			fresh.set(model.provider, providerModels);
		}
		signal?.throwIfAborted();
		const match = providerModels.find(matches);
		if (match) return match;
	}
}

export async function recoveredHigherModel(
	registry: ExtensionContext["modelRegistry"],
	tier: RoutingTier,
	current: ModelReference,
	now = Date.now(),
): Promise<ModelRoute["model"] | undefined> {
	const availability = await loadModelAvailability().catch(() => ({} as ModelAvailabilityMap));
	if (!Object.keys(availability).length) return;
	const { tiers } = await loadRoutingSettings();
	const models = tiers[tier] ?? [];
	const currentIndex = models.findIndex((model) => model.provider === current.provider && model.id === current.id);
	if (currentIndex <= 0) return;
	const ready = models.slice(0, currentIndex).filter((model) => {
		const availableAt = availability[modelKey(model)];
		return availableAt !== undefined && availableAt <= now;
	});
	if (!ready.length) return;
	const promoted = await availableModel(registry, ready);
	if (!promoted) return;
	await setModelAvailability({ provider: promoted.provider, id: promoted.id, availableAt: null }).catch(() => {});
	return promoted;
}

export async function failoverModel(
	registry: ExtensionContext["modelRegistry"],
	tier: RoutingTier,
	message: AssistantMessage,
): Promise<ModelRoute["model"] | undefined> {
	if (message.stopReason !== "error" || !message.errorMessage) return;
	const nextProvider = ANTIGRAVITY_TURN_LIMIT.test(message.errorMessage);
	const usageError = USAGE_ERROR.test(message.errorMessage);
	if (!nextProvider && !usageError) return;

	const now = Date.now();
	if (usageError) {
		const availableAt = parseQuotaResetTime(message.errorMessage, now);
		try {
			if (availableAt !== undefined) {
				await setModelAvailability({ provider: message.provider, id: message.model, availableAt });
			} else {
				const existing = (await loadModelAvailability())[modelKey({ provider: message.provider, id: message.model })];
				if (existing !== undefined && existing <= now) {
					await setModelAvailability({ provider: message.provider, id: message.model, availableAt: null });
				}
			}
		} catch {
			// Ignore availability persistence errors so failover still runs.
		}
	}

	const { tiers } = await loadRoutingSettings();
	const models = tiers[tier] ?? [];
	const failed = models.findIndex((model) => model.provider === message.provider && model.id === message.model);
	if (failed < 0) return;
	const backups = models.slice(failed + 1);
	const candidates = nextProvider ? backups.filter((model) => model.provider !== message.provider) : backups;
	const availability = await loadModelAvailability().catch(() => ({} as ModelAvailabilityMap));
	return availableModel(registry, candidates, availability, now);
}

export function registerFailoverRecovery(pi: ExtensionAPI) {
	let pending: ModelRoute["model"] | undefined;
	pi.on("agent_settled", () => { pending = undefined; });
	// Recover errors that Pi leaves at the end of a run.
	pi.on("agent_before_settle", async (event, ctx) => {
		if (event.outcome !== "error") return;
		const state = getRoutingState(ctx);
		if (!state) return;
		const entry = event.context.contextEntries.findLast((entry) => entry.messages.length);
		const message = entry?.messages.at(-1);
		if (!entry || message?.role !== "assistant") return;
		pending = await failoverModel(ctx.modelRegistry, state.tier, message);
		if (!pending) return;
		return {
			entries: [...event.entries, { type: "context_edit", targetId: entry.sourceEntry.id, replacement: null }],
			continue: true,
		};
	});
	return () => {
		const model = pending;
		pending = undefined;
		return model;
	};
}
