import type { ClassifierChoiceAnswer } from "@earendil-works/pi-ai";
import type { ModelRouteRequest } from "@earendil-works/pi-coding-agent";

export type UserMessage = Extract<ModelRouteRequest["messages"][number], { role: "user" }>;

export type RoutingTier = "cheap" | "general" | "thinking";

export interface ModelReference {
	provider: string;
	id: string;
}

export type ModelAvailabilityTimestamp = number | string | Date;

export interface ModelAvailabilityUpdate extends ModelReference {
	availableAt: ModelAvailabilityTimestamp | null;
}

export type ModelAvailabilityMap = Record<string, number>;

export type RoutingChoice = ["classifier", ModelReference?] | [RoutingTier, ModelReference[]];

export interface RoutingSettings {
	tiers: Partial<Record<RoutingTier, ModelReference[]>>;
	classifier?: ModelReference;
	corrections?: Partial<Record<string, RoutingTier>>;
	examples?: RoutingExample[];
}

export interface RoutingExample {
	cwd: string;
	promptKey: string;
	task: string;
	tier: RoutingTier;
}

export interface RoutingReply {
	label: string;
	promptKey?: string;
}

export interface RoutingState {
	tier: RoutingTier;
	promptKey?: string;
}

export interface RoutingInput {
	task: string;
	previousTask: string;
	hasImage: boolean;
}

export interface ClassifierAttempt {
	provider: string;
	model: string;
	status: "unavailable" | "error" | "no-choice" | "low-probability" | "accepted";
	answer?: Pick<ClassifierChoiceAnswer, "choice" | "probabilities" | "confidence">;
}

export interface RoutingLogEntry {
	timestamp: string;
	selectedTier?: RoutingTier;
	corrected?: true;
	input: RoutingInput;
	attempts: ClassifierAttempt[];
	preferredModel: string;
	selectedModel: string;
	requestedThinkingLevel: ModelRouteRequest["thinkingLevel"];
}

export interface RoutingReportEntry extends Pick<RoutingLogEntry, "timestamp" | "attempts" | "selectedTier" | "corrected"> {
	selectedModel: string;
}
