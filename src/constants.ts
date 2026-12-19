export const PROVIDER = "openai";
export const ROUTER_PROVIDER = "@maanuvazquez";
export const ROUTER_ID = "auto";
export const ROUTING_TIERS = ["cheap", "general", "thinking"] as const;
export const ROUTING_OPTIONS = [...ROUTING_TIERS, "classifier"] as const;
export const ROUTING_TIER_LABELS = { cheap: "cheap", general: "coding", thinking: "thinking" } as const;
export const ROUTING_REPLY_ENTRY = "model-router:reply";
export const ROUTING_EXAMPLES_PER_DIRECTORY = 6;
export const ROUTING_EXAMPLES_LIMIT = 60;
export const ROUTING_EXAMPLE_CHARS = 2_000;
export const AUTOMATIC_CLASSIFIER = "Automatic (Jev, then Luna Decisions)";
export const MODEL_PICKER_ROWS = 10;
export const SAVE_MODEL_ORDER = "Save model order";
export const USAGE_ERROR = /\b429\b|rate[-_ ]?limit|too many requests|usage[-_ ](?:limit|not[-_ ]included)|(?:Go|Free)UsageLimitError|insufficient[_ ]quota|quota (?:exceeded|exhausted|reached)\b|out of budget|credit balance|billing (?:limit|hard limit)|allowance reached|"code"\s*:\s*"?1308\b/i;
export const ANTIGRAVITY_TURN_LIMIT = /\bthe current turn is too large for antigravity\b/i;
export const MODEL_AVAILABILITY_EVENT = "model-router:set-availability";
export const MODEL_AVAILABILITY_FILE = "model-router-availability.json";
export const ROUTER_SETUP = "Run /model-router to set the cheap, general, and thinking models.";
export const ROUTER_DEFAULT_SETUP = "Open /model and press Ctrl+S on @maanuvazquez/auto to set it as the default.";
export const LUNA = "gpt-6-luna";
export const SOL = "gpt-6.2-sol";
export const ASTRA = "gpt-6.2-astra";
export const MIN_TIER_PROBABILITY = 0.55;
export const REPORT_CHEAP_PROBABILITY = 0.5;
export const REPORT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const REPORT_REVIEW_LIMIT = 10;
export const ROUTING_LOG_ENV = "PI_MODEL_ROUTER_LOG";
export const CLASSIFIERS = [
	["typesafe", "jev-latest"],
	[PROVIDER, LUNA],
] as const;

export const TASK_TIERS = {
	cheap: "Routine work with a clear goal. Examples: split completed changes into related commits and push; look up the next GitHub issue using the stated or usual order; open, read, or summarize named code files without tracing behavior across them; answer a simple question; make a small edit with clear instructions.",
	general: "Standard implementation, code review, debugging with a clear scope, or analysis that needs reasoning across files. Use this tier for ambiguous or tangled changes that need investigation before they can be split into commits, or when choosing an issue requires comparing priorities rather than looking it up.",
	thinking: "A hard diagnosis, a broad refactor, or an architecture decision with major trade-offs.",
};
