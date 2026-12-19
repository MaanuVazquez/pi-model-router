import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MODEL_AVAILABILITY_EVENT, MODEL_AVAILABILITY_FILE } from "./constants.ts";
import type { ModelAvailabilityMap, ModelAvailabilityTimestamp, ModelAvailabilityUpdate, ModelReference } from "./types.ts";

const UNIT_MS: Record<string, number> = {
	ms: 1,
	millisecond: 1,
	milliseconds: 1,
	s: 1_000,
	sec: 1_000,
	secs: 1_000,
	second: 1_000,
	seconds: 1_000,
	m: 60_000,
	min: 60_000,
	mins: 60_000,
	minute: 60_000,
	minutes: 60_000,
	h: 3_600_000,
	hr: 3_600_000,
	hrs: 3_600_000,
	hour: 3_600_000,
	hours: 3_600_000,
	d: 86_400_000,
	day: 86_400_000,
	days: 86_400_000,
};

const DURATION_PART = /(\d+(?:\.\d+)?)\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)(?![a-z])/gi;
const ISO_TIMESTAMP_CUE = /\b(?:resets?|available(?:\s+again)?|try\s+again|retry|until|after|at)\b[^.\n]{0,40}?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}|\s*(?:UTC|GMT))?)/i;
const JSON_TIMESTAMP_FIELD = /"(?:resets?_at|available_at)"\s*:\s*(?:"([^"]+)"|(\d{10,13}))/i;
const JSON_RETRY_AFTER_FIELD = /"(?:retry_after|retryAfter)"\s*:\s*(\d+(?:\.\d+)?)/i;
const HTTP_DATE_CUE = /\b(?:retry[-_ ]?after|resets?(?:\s+at)?|available(?:\s+again)?(?:\s+at)?)\s*[:=]?\s*([A-Z][a-z]{2},\s+\d{1,2}\s+[A-Z][a-z]{2}\s+\d{4}\s+\d{2}:\d{2}:\d{2}\s+(?:GMT|UTC))/i;
const RETRY_AFTER_SECONDS = /\bretry[-_ ]?after\s*[:=]\s*(\d+(?:\.\d+)?)(?!\s*(?:ms|s|m|h|d|[a-z]))/i;
const RELATIVE_CUE = /\b(?:try\s+again|retry|resets?|available(?:\s+again)?|wait|quota(?:\s+will)?\s+reset)[^.\n]{0,40}?\b(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d)(?![a-z])[\s,]*(?:and\s+)?)+)/i;
const CLOCK_TIME_CUE = /\b(?:resets?|available(?:\s+again)?|try\s+again|retry)[^.\n]{0,30}?\b(?:at|after)\s+(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*(am|pm)?(?:\s*\(?(UTC|GMT|Z)\)?)?(?![a-z0-9])/i;

let writeQueue: Promise<void> = Promise.resolve();

function availabilityPath(): string {
	return join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), MODEL_AVAILABILITY_FILE);
}

export function modelKey(model: ModelReference): string {
	return `${model.provider}/${model.id}`;
}

function normalizeTimestamp(value: ModelAvailabilityTimestamp): number | undefined {
	if (typeof value === "number") {
		return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
	}
	if (value instanceof Date) {
		const ms = value.getTime();
		return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : undefined;
	}
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
}

function parseIsoTimestamp(raw: string): number | undefined {
	const normalized = raw.trim().replace(" ", "T").replace(/\s*(?:UTC|GMT)$/i, "Z");
	const parsed = Date.parse(normalized);
	return Number.isFinite(parsed) ? parsed : undefined;
}

function parseDurationMs(raw: string): number | undefined {
	let total = 0;
	let matched = false;
	for (const match of raw.matchAll(DURATION_PART)) {
		const amount = Number(match[1]);
		const unit = UNIT_MS[match[2].toLowerCase()];
		if (!Number.isFinite(amount) || !unit) continue;
		total += amount * unit;
		matched = true;
	}
	return matched && total > 0 ? Math.ceil(total) : undefined;
}

function parseClockTime(match: RegExpMatchArray, now: number): number | undefined {
	const rawHour = Number(match[1]);
	const rawMinute = match[2];
	const rawSecond = match[3];
	const meridiem = match[4]?.toLowerCase();
	const tz = match[5];
	if (!rawMinute && !meridiem) return;
	let hour = rawHour;
	const minute = rawMinute ? Number(rawMinute) : 0;
	const second = rawSecond ? Number(rawSecond) : 0;
	if (minute > 59 || second > 59) return;
	if (meridiem) {
		if (hour < 1 || hour > 12) return;
		if (meridiem === "am") hour = hour === 12 ? 0 : hour;
		else hour = hour === 12 ? 12 : hour + 12;
	} else if (hour > 23) {
		return;
	}
	const candidate = new Date(now);
	if (tz) {
		candidate.setUTCHours(hour, minute, second, 0);
		if (candidate.getTime() <= now) candidate.setUTCDate(candidate.getUTCDate() + 1);
	} else {
		candidate.setHours(hour, minute, second, 0);
		if (candidate.getTime() <= now) candidate.setDate(candidate.getDate() + 1);
	}
	return candidate.getTime();
}

export function parseQuotaResetTime(errorMessage: string, now = Date.now()): number | undefined {
	const jsonField = errorMessage.match(JSON_TIMESTAMP_FIELD);
	if (jsonField) {
		const parsed = jsonField[1]
			? parseIsoTimestamp(jsonField[1])
			: Number(jsonField[2]) * (jsonField[2].length <= 10 ? 1_000 : 1);
		if (parsed !== undefined && parsed > now) return Math.round(parsed);
	}

	const jsonRetry = errorMessage.match(JSON_RETRY_AFTER_FIELD);
	if (jsonRetry) {
		const seconds = Number(jsonRetry[1]);
		if (Number.isFinite(seconds) && seconds > 0) return Math.round(now + seconds * 1_000);
	}

	const isoMatch = errorMessage.match(ISO_TIMESTAMP_CUE);
	if (isoMatch) {
		const parsed = parseIsoTimestamp(isoMatch[1]);
		if (parsed !== undefined && parsed > now) return Math.round(parsed);
	}

	const httpDate = errorMessage.match(HTTP_DATE_CUE);
	if (httpDate) {
		const parsed = Date.parse(httpDate[1]);
		if (Number.isFinite(parsed) && parsed > now) return Math.round(parsed);
	}

	const retryAfter = errorMessage.match(RETRY_AFTER_SECONDS);
	if (retryAfter) {
		const seconds = Number(retryAfter[1]);
		if (Number.isFinite(seconds) && seconds > 0) return Math.round(now + seconds * 1_000);
	}

	const relative = errorMessage.match(RELATIVE_CUE);
	if (relative) {
		const durationMs = parseDurationMs(relative[1]);
		if (durationMs !== undefined) return Math.round(now + durationMs);
	}

	const clock = errorMessage.match(CLOCK_TIME_CUE);
	if (clock) {
		const parsed = parseClockTime(clock, now);
		if (parsed !== undefined && parsed > now) return Math.round(parsed);
	}
}

async function readAvailabilityFile(): Promise<ModelAvailabilityMap> {
	const path = availabilityPath();
	let file;
	try {
		file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
	try {
		const info = await file.stat();
		if (!info.isFile() || (info.mode & 0o077) !== 0) {
			throw new Error("Router availability file must be private");
		}
		const parsed: unknown = JSON.parse(await file.readFile("utf8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !("models" in parsed)) return {};
		const models = parsed.models;
		if (!models || typeof models !== "object" || Array.isArray(models)) return {};
		const entries: ModelAvailabilityMap = {};
		for (const [key, value] of Object.entries(models as Record<string, unknown>)) {
			if (typeof value === "number" && Number.isFinite(value) && value > 0) {
				entries[key] = Math.round(value);
			}
		}
		return entries;
	} finally {
		await file.close();
	}
}

async function writeAvailabilityFile(models: ModelAvailabilityMap): Promise<void> {
	const path = availabilityPath();
	const directory = dirname(path);
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const temporaryPath = join(directory, `.model-router-availability-${randomUUID()}.tmp`);
	try {
		await writeFile(temporaryPath, `${JSON.stringify({ models }, null, 2)}\n`, { flag: "wx", mode: 0o600 });
		await rename(temporaryPath, path);
	} finally {
		await rm(temporaryPath, { force: true });
	}
}

export async function loadModelAvailability(): Promise<ModelAvailabilityMap> {
	await writeQueue;
	return readAvailabilityFile();
}

export async function setModelAvailability(update: ModelAvailabilityUpdate): Promise<void> {
	if (!update.provider || !update.id) {
		throw new Error("Model availability update requires provider and id.");
	}
	const timestamp = update.availableAt === null ? null : normalizeTimestamp(update.availableAt);
	if (timestamp === undefined) {
		throw new Error("Model availability update requires a valid timestamp or null.");
	}
	const key = modelKey(update);
	const task = writeQueue.then(async () => {
		const models = await readAvailabilityFile();
		if (timestamp === null) delete models[key];
		else models[key] = timestamp;
		await writeAvailabilityFile(models);
	});
	writeQueue = task.catch(() => {});
	await task;
}

function parseAvailabilityEvent(data: unknown): ModelAvailabilityUpdate | undefined {
	if (!data || typeof data !== "object" || Array.isArray(data)) return;
	const record = data as Record<string, unknown>;
	if (typeof record.provider !== "string" || !record.provider || typeof record.id !== "string" || !record.id) return;
	const raw = record.availableAt;
	if (raw === null) return { provider: record.provider, id: record.id, availableAt: null };
	if (typeof raw === "number" || typeof raw === "string" || raw instanceof Date) {
		const normalized = normalizeTimestamp(raw);
		if (normalized !== undefined) return { provider: record.provider, id: record.id, availableAt: normalized };
	}
}

export function registerModelAvailabilityListener(pi: ExtensionAPI): void {
	pi.events?.on(MODEL_AVAILABILITY_EVENT, (data: unknown) => {
		const update = parseAvailabilityEvent(data);
		if (!update) return;
		void setModelAvailability(update).catch(() => {});
	});
}
