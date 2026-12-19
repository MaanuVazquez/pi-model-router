import type { AssistantMessage } from "@earendil-works/pi-ai";
import { VIRTUAL_MODEL_STATE_ENTRY } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext, ModelRoute, VirtualModelStateData } from "@earendil-works/pi-coding-agent";
import { ANTIGRAVITY_TURN_LIMIT, ROUTER_ID, ROUTER_PROVIDER, ROUTING_TIERS, USAGE_ERROR } from "./constants.ts";
import { loadModelAvailability, modelKey, parseQuotaResetTime, setModelAvailability } from "./model-availability.ts";
import { loadRoutingSettings } from "./routing-settings.ts";
import type { ModelAvailabilityMap, ModelReference, RoutingState, RoutingTier } from "./types.ts";

export function availableModel(
	registry: ExtensionContext["modelRegistry"],
	models: ModelReference[],
	availability?: ModelAvailabilityMap,
	now = Date.now(),
): ModelRoute["model"] | undefined {
	const available = registry.getAvailable();
	let fallback: ModelRoute["model"] | undefined;
	for (const model of models) {
		const match = available.find((candidate) => candidate.api !== "pi-virtual" &&
			candidate.provider === model.provider && candidate.id === model.id);
		if (!match) continue;
		const availableAt = availability?.[modelKey(model)];
		if (availableAt === undefined || availableAt <= now) return match;
		fallback ??= match;
	}
	return fallback;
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
	const promoted = availableModel(registry, ready);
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
		if (event.outcome !== "error" || ctx.model?.provider !== ROUTER_PROVIDER || ctx.model.id !== ROUTER_ID) return;
		const entry = event.context.contextEntries.findLast((entry) => entry.messages.length);
		const message = entry?.messages.at(-1);
		if (!entry || message?.role !== "assistant") return;
		const branch = ctx.sessionManager.getBranch();
		const state = branch.findLast((entry) => {
			if (entry.type !== "custom" || entry.customType !== VIRTUAL_MODEL_STATE_ENTRY) return false;
			const data = entry.data as VirtualModelStateData | undefined;
			return data?.provider === ROUTER_PROVIDER && data.modelId === ROUTER_ID;
		});
		const tier = state?.type === "custom"
			? (state.data as VirtualModelStateData<RoutingState>).state?.tier
			: undefined;
		if (!tier || !ROUTING_TIERS.includes(tier)) return;
		pending = await failoverModel(ctx.modelRegistry, tier, message);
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
