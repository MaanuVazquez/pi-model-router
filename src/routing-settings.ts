import { constants } from "node:fs";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { ROUTING_EXAMPLE_CHARS, ROUTING_EXAMPLES_LIMIT, ROUTING_EXAMPLES_PER_DIRECTORY, ROUTING_TIERS } from "./constants.ts";
import type { ModelReference, RoutingChoice, RoutingExample, RoutingSettings } from "./types.ts";

function settingsPath(): string {
	return join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "model-router.json");
}

function modelReference(value: unknown): ModelReference | undefined {
	if (!value || typeof value !== "object" || !("provider" in value) || !("id" in value)) return;
	if (typeof value.provider === "string" && value.provider && typeof value.id === "string" && value.id) {
		return { provider: value.provider, id: value.id };
	}
}

function parseRoutingExample(value: unknown): RoutingExample | undefined {
	if (!value || typeof value !== "object" || !("cwd" in value) || typeof value.cwd !== "string" ||
		!("promptKey" in value) || typeof value.promptKey !== "string" || !/^[a-f0-9]{64}$/.test(value.promptKey) ||
		!("task" in value) || typeof value.task !== "string" || !value.task.trim() || !("tier" in value)) return;
	const tier = ROUTING_TIERS.find((option) => option === value.tier);
	if (tier) return { cwd: value.cwd, promptKey: value.promptKey, task: value.task.slice(0, ROUTING_EXAMPLE_CHARS), tier };
}

export async function loadRoutingSettings(): Promise<RoutingSettings> {
	const path = settingsPath();
	let file;
	try {
		file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { tiers: {} };
		throw error;
	}
	try {
		const info = await file.stat();
		if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error("Router settings file must be private");
		const parsed: unknown = JSON.parse(await file.readFile("utf8"));
		const settings: RoutingSettings = { tiers: {} };
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return settings;
		if ("classifier" in parsed) settings.classifier = modelReference(parsed.classifier);
		if ("tiers" in parsed && parsed.tiers && typeof parsed.tiers === "object" && !Array.isArray(parsed.tiers)) {
			const values = parsed.tiers as Record<string, unknown>;
			const legacyKeys = { cheap: "luna", general: "sol", thinking: "astra" } as const;
			for (const tier of ROUTING_TIERS) {
				const value = values[tier] ?? values[legacyKeys[tier]];
				const models = new Map<string, ModelReference>();
				for (const entry of Array.isArray(value) ? value : [value]) {
					const model = modelReference(entry);
					if (model) models.set(`${model.provider}/${model.id}`, model);
				}
				if (models.size) settings.tiers[tier] = [...models.values()];
			}
		}
		if ("corrections" in parsed && parsed.corrections && typeof parsed.corrections === "object") {
			const corrections = Object.fromEntries(Object.entries(parsed.corrections)
				.filter(([key, tier]) => /^[a-f0-9]{64}$/.test(key) && ROUTING_TIERS.some((option) => option === tier)));
			if (Object.keys(corrections).length) settings.corrections = corrections;
		}
		if ("examples" in parsed && Array.isArray(parsed.examples)) {
			settings.examples = parsed.examples.slice(0, ROUTING_EXAMPLES_LIMIT).flatMap((value: unknown) => {
				const example = parseRoutingExample(value);
				return example ? [example] : [];
			});
		}
		return settings;
	} finally {
		await file.close();
	}
}

async function updateRoutingSettings(update: (settings: RoutingSettings) => void): Promise<void> {
	const path = settingsPath();
	const directory = dirname(path);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const settings = await loadRoutingSettings();
	update(settings);
	const temporaryPath = join(directory, `.model-router-${randomUUID()}.tmp`);
	try {
		await writeFile(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, { flag: "wx", mode: 0o600 });
		await rename(temporaryPath, path);
	} finally {
		await rm(temporaryPath, { force: true });
	}
}

export async function saveRoutingChoice(...choice: RoutingChoice): Promise<void> {
	const [option, models] = choice;
	await updateRoutingSettings((settings) => {
		if (option === "classifier") settings.classifier = models;
		else settings.tiers[option] = models;
	});
}

export async function saveRoutingCorrection(cwd: string, promptKey: string, example?: Pick<RoutingExample, "task" | "tier">): Promise<void> {
	await updateRoutingSettings((settings) => {
		if (settings.corrections) delete settings.corrections[promptKey];
		const remaining = (settings.examples ?? []).filter((saved) => saved.cwd !== cwd || saved.promptKey !== promptKey);
		if (!example) {
			settings.examples = remaining;
			return;
		}
		let count = 0;
		settings.examples = [{ ...example, cwd, promptKey }, ...remaining]
			.filter((saved) => saved.cwd !== cwd || ++count <= ROUTING_EXAMPLES_PER_DIRECTORY)
			.slice(0, ROUTING_EXAMPLES_LIMIT);
	});
}
