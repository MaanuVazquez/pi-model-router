import type { AssistantMessage } from "@earendil-works/pi-ai";
import { VIRTUAL_MODEL_STATE_ENTRY } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext, ModelRoute, VirtualModelStateData } from "@earendil-works/pi-coding-agent";
import { ROUTER_ID, ROUTER_PROVIDER, ROUTING_TIERS, USAGE_ERROR } from "./constants.ts";
import { loadRoutingSettings } from "./routing-settings.ts";
import type { ModelReference, RoutingState, RoutingTier } from "./types.ts";

export function availableModel(
	registry: ExtensionContext["modelRegistry"],
	models: ModelReference[],
): ModelRoute["model"] | undefined {
	const available = registry.getAvailable();
	for (const model of models) {
		const match = available.find((candidate) => candidate.api !== "pi-virtual" &&
			candidate.provider === model.provider && candidate.id === model.id);
		if (match) return match;
	}
}

export async function failoverModel(
	registry: ExtensionContext["modelRegistry"],
	tier: RoutingTier,
	message: AssistantMessage,
): Promise<ModelRoute["model"] | undefined> {
	if (message.stopReason !== "error" || !message.errorMessage) return;
	if (!USAGE_ERROR.test(message.errorMessage)) return;

	const { tiers } = await loadRoutingSettings();
	const models = tiers[tier] ?? [];
	const failed = models.findIndex((model) => model.provider === message.provider && model.id === message.model);
	if (failed < 0) return;
	return availableModel(registry, models.slice(failed + 1));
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
