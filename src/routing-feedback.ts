import { createHash } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { ROUTING_EXAMPLE_CHARS, ROUTING_REPLY_ENTRY, ROUTING_TIER_LABELS, ROUTING_TIERS } from "./constants.ts";
import { saveRoutingCorrection } from "./routing-settings.ts";
import { getRoutingState } from "./routing-state.ts";
import type { RoutingReply, UserMessage } from "./types.ts";

export function userText(message?: UserMessage): string {
	const content = message?.content ?? "";
	return typeof content === "string"
		? content
		: content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
}

export function routingPromptKey(text: string): string {
	return createHash("sha256").update(text, "utf16le").digest("hex");
}

export function registerRoutingFeedback(pi: ExtensionAPI): void {
	pi.on("turn_end", (event, ctx) => {
		const message = event.message;
		if (message.role !== "assistant" || message.stopReason !== "stop" || event.toolResults.length ||
			!message.content.some((block) => block.type === "text" && block.text.trim())) return;
		const state = getRoutingState(ctx);
		if (!state) return;
		const data: RoutingReply = {
			label: `Model used: ${message.provider}/${message.model} (${ROUTING_TIER_LABELS[state.tier]})`,
			promptKey: state.promptKey,
		};
		return { entries: [...event.entries, { type: "custom", customType: ROUTING_REPLY_ENTRY, data }] };
	});
	pi.registerEntryRenderer<RoutingReply>(ROUTING_REPLY_ENTRY, ({ data }) =>
		typeof data?.label === "string" ? new Text(data.label, 0, 0) : undefined);
	pi.registerCommand("model-router-should", {
		description: "Teach the classifier which tier to use for similar prompts",
		getArgumentCompletions(prefix) {
			return [...Object.values(ROUTING_TIER_LABELS), "clear"]
				.filter((label) => label.startsWith(prefix.toLowerCase()))
				.map((label) => ({ value: label, label }));
		},
		async handler(args, ctx) {
			const argument = args.trim().toLowerCase();
			const tier = ROUTING_TIERS.find((option) => ROUTING_TIER_LABELS[option] === argument);
			if (!tier && argument !== "clear") {
				ctx.ui.notify("Usage: /model-router-should cheap|coding|thinking|clear", "warning");
				return;
			}
			const branch = ctx.sessionManager.getBranch();
			const replyIndex = branch.findLastIndex((entry) =>
				entry.type === "custom" && entry.customType === ROUTING_REPLY_ENTRY);
			const reply = branch[replyIndex];
			const promptKey = reply?.type === "custom" ? (reply.data as RoutingReply | undefined)?.promptKey : undefined;
			if (typeof promptKey !== "string" || !/^[a-f0-9]{64}$/.test(promptKey)) {
				ctx.ui.notify("The last routed reply on this branch has no text-only prompt to correct.", "warning");
				return;
			}
			const user = branch.slice(0, replyIndex).findLast((entry) => entry.type === "message" && entry.message.role === "user");
			const text = user?.type === "message" && user.message.role === "user" ? userText(user.message) : "";
			if (tier && (!text || routingPromptKey(text) !== promptKey)) {
				ctx.ui.notify("Could not find the original prompt on this branch.", "warning");
				return;
			}
			try {
				await saveRoutingCorrection(ctx.cwd, promptKey, tier ? { task: text.trim().slice(0, ROUTING_EXAMPLE_CHARS).trimEnd(), tier } : undefined);
				ctx.ui.notify(tier
					? `Saved a ${ROUTING_TIER_LABELS[tier]} example for this directory. Future classifier calls can receive this example.`
					: "Cleared the correction for this prompt.", "info");
			} catch {
				ctx.ui.notify("Could not save the correction. Check the Pi agent directory permissions.", "warning");
			}
		},
	});
}
