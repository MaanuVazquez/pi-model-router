import { VIRTUAL_MODEL_STATE_ENTRY, type ExtensionContext, type VirtualModelStateData } from "@earendil-works/pi-coding-agent";
import { ROUTER_ID, ROUTER_PROVIDER, ROUTING_TIERS } from "./constants.ts";
import type { RoutingState } from "./types.ts";

export function getRoutingState(ctx: ExtensionContext): RoutingState | undefined {
	if (ctx.model?.provider !== ROUTER_PROVIDER || ctx.model.id !== ROUTER_ID) return;
	const entry = ctx.sessionManager.getBranch().findLast((entry) => {
		if (entry.type !== "custom" || entry.customType !== VIRTUAL_MODEL_STATE_ENTRY) return false;
		const data = entry.data as VirtualModelStateData | undefined;
		return data?.provider === ROUTER_PROVIDER && data.modelId === ROUTER_ID;
	});
	const state = entry?.type === "custom" ? (entry.data as VirtualModelStateData<RoutingState>).state : undefined;
	if (state && ROUTING_TIERS.includes(state.tier)) return state;
}
