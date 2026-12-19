import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getSelectPageIndex, Input, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { MODEL_PICKER_ROWS } from "./constants.ts";

export function selectModel(ctx: ExtensionCommandContext, title: string, choices: string[]): Promise<string | undefined> {
	if (ctx.mode !== "tui") return ctx.ui.select(title, choices);

	return ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
		const heading = new Text(title, 0, 0);
		const input = new Input({ placeholder: "Type to filter by provider or model ID" });
		let matches = choices;
		let selected = 0;
		return {
			get focused() { return input.focused; },
			set focused(value: boolean) { input.focused = value; },
			invalidate() { heading.invalidate(); input.invalidate(); },
			render(width: number): string[] {
				const start = Math.max(0, Math.min(selected - Math.floor(MODEL_PICKER_ROWS / 2), matches.length - MODEL_PICKER_ROWS));
				const rows = matches.slice(start, start + MODEL_PICKER_ROWS).map((choice, index) => {
					const active = start + index === selected;
					const line = truncateToWidth(`${active ? "→" : " "} ${choice}`, width);
					return active ? theme.fg("accent", line) : line;
				});
				if (!rows.length) rows.push(truncateToWidth("No matches", width));
				if (matches.length > MODEL_PICKER_ROWS) rows.push(truncateToWidth(`${selected + 1}/${matches.length}`, width));
				return [...heading.render(width), "", ...input.render(width), "", ...rows];
			},
			handleInput(data: string) {
				if (keys.matches(data, "tui.select.cancel")) return done(undefined);
				if (keys.matches(data, "tui.select.confirm")) {
					if (matches[selected] !== undefined) done(matches[selected]);
					return;
				}
				const page = getSelectPageIndex(keys, data, selected, matches.length, MODEL_PICKER_ROWS);
				if (page !== undefined) selected = page;
				else if (keys.matches(data, "tui.select.up")) selected = Math.max(0, selected - 1);
				else if (keys.matches(data, "tui.select.down")) selected = Math.min(selected + 1, Math.max(0, matches.length - 1));
				else {
					const previous = input.getValue();
					input.handleInput(data);
					if (input.getValue() !== previous) {
						const query = input.getValue().trim().toLowerCase();
						matches = choices.filter((choice) => choice.toLowerCase().includes(query));
						selected = 0;
					}
				}
				tui.requestRender();
			},
		};
	}, { blocked: { kind: "question", message: title.split("\n")[0] } });
}
