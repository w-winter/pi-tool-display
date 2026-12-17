import {
	AssistantMessageComponent,
	ToolExecutionComponent,
	type ExtensionAPI,
	type ExtensionContext,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import { Box, truncateToWidth, type TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { RunLedger, type Run, type RunCall } from "./aggregate-runs.js";
import { formatElapsed } from "./bash-display.js";
import { registerCleanup } from "./disposable.js";
import { pluralize, shortenPath } from "./render-utils.js";
import { getTextField } from "./tool-metadata.js";
import type { DiffToolDefinitionLookup } from "./tool-overrides.js";
import type { AggregateReceiptConfig, ToolDisplayConfig } from "./types.js";

type AggregateConfig = Pick<
	ToolDisplayConfig,
	"toolCallLayout" | "aggregateFoldMessages" | "aggregateShowDiffs" | "aggregateReceipt"
>;
type LedgerTheme = Pick<Theme, "fg" | "bg" | "bold">;
type SessionUi = Pick<ExtensionContext["ui"], "theme" | "getToolsExpanded">;

interface SessionContext {
	ui: SessionUi;
	sessionManager: Pick<ExtensionContext["sessionManager"], "getBranch">;
	isIdle(): boolean;
}

/** The ToolExecutionComponent members this module reads or wraps. Most are private in Pi's typings. */
interface ToolRow {
	toolCallId: string;
	toolName: string;
	outputPad: number;
	ui: TUI;
	cwd: string;
	/** Absent until the call reports its first result. */
	result?: { details?: unknown };
	render(width: number): readonly string[];
}

interface AssistantRow {
	hasToolCalls: boolean;
	render(width: number): readonly string[];
}

const NO_LINES: readonly string[] = [];
/** Tools whose rows show a diff and stay visible when `aggregateShowDiffs` is on. */
const DIFF_TOOL_NAMES: ReadonlySet<string> = new Set(["edit", "write"]);
const CellDetailsSchema = Type.Object({ traces: Type.Array(Type.Unknown()) });
/**
 * A finished `edit` or `write` made inside a pi-codex-conversion code cell. Pi runs the call under its
 * last `nativeCallIds` entry. When pi-codex-conversion saves a session it marks traces whose result
 * it trimmed as `preview: true`; those lack the diff, so they do not match.
 */
const NestedDiffTraceSchema = Type.Object({
	id: Type.String(),
	name: Type.Union([Type.Literal("edit"), Type.Literal("write")]),
	status: Type.Literal("done"),
	input: Type.Record(Type.String(), Type.Unknown()),
	nativeCallIds: Type.Array(Type.String(), { minItems: 1 }),
	result: Type.Object({
		content: Type.Array(Type.Union([
			Type.Object({ type: Type.Literal("text"), text: Type.String() }),
			Type.Object({ type: Type.Literal("image"), data: Type.String(), mimeType: Type.String() }),
		])),
		details: Type.Optional(Type.Unknown()),
	}),
	preview: Type.Optional(Type.Literal(false)),
});
const TARGET_KEYS = ["path", "file_path", "command", "cmd", "pattern", "query", "url", "code"] as const;
const PATH_KEYS: ReadonlySet<string> = new Set(["path", "file_path"]);

/**
 * In aggregate layout, draw each run's top-level tool calls as one ledger at the run's latest call
 * and hide the other rows. With `aggregateShowDiffs`, `edit` and `write` rows, and the `edit` and
 * `write` calls made inside code cells, still show their diffs. Ctrl+O shows every row as the
 * individual layout does instead. Optionally hides assistant messages that made tool calls while the
 * ledger is shown.
 */
export function registerAggregateDisplay(
	pi: Pick<ExtensionAPI, "on">,
	getConfig: () => AggregateConfig,
	diffToolDefinition: DiffToolDefinitionLookup,
): void {
	// ponytail: wraps private TUI rows until Pi lets extensions group transcript rows.
	const rawToolPrototype: unknown = ToolExecutionComponent.prototype;
	// SAFETY: Pi's ToolExecutionComponent stores these fields on each instance and defines render.
	const toolPrototype = rawToolPrototype as ToolRow;
	const rawAssistantPrototype: unknown = AssistantMessageComponent.prototype;
	// SAFETY: Pi's AssistantMessageComponent updates hasToolCalls whenever its message content changes.
	const assistantPrototype = rawAssistantPrototype as AssistantRow;
	const originalRender = toolPrototype.render;
	const originalAssistantRender = assistantPrototype.render;
	const ledger = new RunLedger();
	// Rows for a cell's nested calls are built once, so each diff is rendered once rather than every frame.
	const nestedRows = new WeakMap<ToolRow, Map<string, ToolExecutionComponent>>();
	let ui: SessionUi | undefined;

	/** Collapsed Pi rows for the finished nested `edit` and `write` calls in a code cell's result. */
	const nestedDiffRows = (row: ToolRow): ToolExecutionComponent[] => {
		const details = row.result?.details;
		if (!Check(CellDetailsSchema, details)) return [];
		const cached = nestedRows.get(row) ?? new Map<string, ToolExecutionComponent>();
		nestedRows.set(row, cached);
		const rows: ToolExecutionComponent[] = [];
		for (const trace of details.traces) {
			if (!Check(NestedDiffTraceSchema, trace)) continue;
			let component = cached.get(trace.id);
			if (!component) {
				const definition = diffToolDefinition(trace.name);
				if (!definition) continue;
				// The write renderer finds the file's earlier content under the ID Pi ran the call with.
				const callId = trace.nativeCallIds[trace.nativeCallIds.length - 1];
				component = new ToolExecutionComponent(
					trace.name, callId, trace.input, { showImages: false, outputPad: row.outputPad }, definition, row.ui, row.cwd,
				);
				component.updateResult({ content: trace.result.content, details: trace.result.details, isError: false });
				cached.set(trace.id, component);
			}
			rows.push(component);
		}
		return rows;
	};

	const diffLines = (row: ToolRow, width: number): readonly string[] =>
		DIFF_TOOL_NAMES.has(row.toolName)
			? originalRender.call(row, width)
			: nestedDiffRows(row).flatMap((component) => component.render(width));

	const render: ToolRow["render"] = function (width) {
		if (!ui) return originalRender.call(this, width);
		const config = getConfig();
		if (config.toolCallLayout === "individual" || ui.getToolsExpanded()) return originalRender.call(this, width);
		const placement = ledger.placementOf(this.toolCallId);
		switch (placement.kind) {
			case "outside":
				return originalRender.call(this, width);
			case "hidden":
				return config.aggregateShowDiffs ? diffLines(this, width) : NO_LINES;
			case "ledger": {
				const ledgerLines = renderLedger(placement.run, config.aggregateReceipt, ui.theme, this.outputPad, width, Date.now());
				// Diffs come first so that the ledger stays directly above the run's final answer.
				return config.aggregateShowDiffs ? [...diffLines(this, width), ...ledgerLines] : ledgerLines;
			}
		}
	};

	const assistantRender: AssistantRow["render"] = function (width) {
		const config = getConfig();
		const folded =
			ui !== undefined &&
			config.toolCallLayout === "aggregate" &&
			config.aggregateFoldMessages &&
			this.hasToolCalls &&
			!ui.getToolsExpanded();
		return folded ? NO_LINES : originalAssistantRender.call(this, width);
	};

	toolPrototype.render = render;
	assistantPrototype.render = assistantRender;

	const restore = (): void => {
		ui = undefined;
		if (toolPrototype.render === render) toolPrototype.render = originalRender;
		if (assistantPrototype.render === assistantRender) assistantPrototype.render = originalAssistantRender;
	};
	registerCleanup(restore);
	pi.on("session_shutdown", restore);

	const rebuild = (ctx: SessionContext): void => {
		ui = ctx.ui;
		ledger.rebuild(ctx.sessionManager.getBranch(), ctx.isIdle());
	};
	pi.on("session_start", (_event, ctx) => rebuild(ctx));
	pi.on("session_tree", (_event, ctx) => rebuild(ctx));
	pi.on("session_compact", (_event, ctx) => rebuild(ctx));
	pi.on("message_update", (event) => ledger.ingestPartial(event.message));
	pi.on("message_end", (event) => ledger.ingest(event.message));
	pi.on("tool_execution_start", (event) => {
		if (!event.parentToolCallId) ledger.markRunning(event.toolCallId, Date.now());
	});
	pi.on("agent_end", () => ledger.settle());
}

function renderLedger(
	run: Run,
	receipt: AggregateReceiptConfig,
	theme: LedgerTheme,
	outputPad: number,
	width: number,
	now: number,
): string[] {
	const detail = run.settled ? receiptLine(run, receipt, theme) : liveCallLine(currentCall(run), theme, now);
	const lines = detail ? [ledgerHeader(run, theme), `  ${detail}`] : [ledgerHeader(run, theme)];
	// Same spacing and background as Pi's own tool rows.
	const box = new Box(outputPad, 1, (text) => theme.bg(run.settled ? "toolSuccessBg" : "toolPendingBg", text));
	box.addChild({
		render: (innerWidth) => lines.map((line) => truncateToWidth(line, innerWidth)),
		invalidate() {},
	});
	return ["", ...box.render(width)];
}

function ledgerHeader(run: Run, theme: LedgerTheme): string {
	const mark = run.settled ? theme.fg("success", "✓") : theme.fg("accent", "●");
	const callCount = run.calls.length;
	const summary = `(${callCount} ${pluralize(callCount, "call")} · ${run.turns} ${pluralize(run.turns, "turn")})`;
	const parts = [`${mark} ${theme.bold("Tools")} ${theme.fg("muted", summary)}`];
	const countsByTool = new Map<string, number>();
	for (const call of run.calls) countsByTool.set(call.toolName, (countsByTool.get(call.toolName) ?? 0) + 1);
	for (const [toolName, count] of countsByTool) {
		parts.push(`${theme.fg("accent", toolName)} ${theme.fg("muted", `×${count}`)}`);
	}
	const failed = run.calls.filter((call) => call.state.kind === "failed").length;
	const cancelled = run.calls.filter((call) => call.state.kind === "cancelled").length;
	if (failed > 0) parts.push(theme.fg("error", `${failed} failed`));
	if (cancelled > 0) parts.push(theme.fg("warning", `${cancelled} cancelled`));
	return parts.join(theme.fg("muted", " · "));
}

/** The call in progress, or the latest call while the model works between calls. */
function currentCall(run: Run): RunCall {
	const active = run.calls.findLast((call) => call.state.kind === "running" || call.state.kind === "pending");
	return active ?? run.calls[run.calls.length - 1];
}

function liveCallLine(call: RunCall, theme: LedgerTheme, now: number): string {
	const target = callTarget(call.args);
	const elapsed = call.state.kind === "running" ? ` · ${formatElapsed(now - call.state.startedAt)}` : "";
	return `${theme.fg("muted", "↳")} ${theme.fg("toolTitle", call.toolName)}${theme.fg("muted", `${target ? ` ${target}` : ""}${elapsed}`)}`;
}

function receiptLine(run: Run, receipt: AggregateReceiptConfig, theme: LedgerTheme): string {
	const items: string[] = [];
	if (receipt.duration) items.push(`took ${formatElapsed(run.lastActivityAt - run.startedAt)}`);
	if (receipt.tokens) items.push(`tok ↑${formatTokenCount(run.usage.input)} ↓${formatTokenCount(run.usage.output)}`);
	if (receipt.cacheReads) items.push(`cache read ${formatTokenCount(run.usage.cacheRead)}`);
	if (receipt.localTime) items.push(`at ${formatLocalTime(run.lastActivityAt)}`);
	return items.length > 0 ? theme.fg("muted", items.join(" · ")) : "";
}

/** The argument that best identifies a call: a path, command, pattern, or else its first text value. */
function callTarget(args: RunCall["args"]): string {
	for (const key of TARGET_KEYS) {
		const value = getTextField(args, key);
		if (value) return PATH_KEYS.has(key) ? shortenPath(value) : firstLine(value);
	}
	const text = Object.keys(args)
		.map((key) => getTextField(args, key))
		.find((value) => value !== undefined);
	return text ? firstLine(text) : "";
}

function firstLine(text: string): string {
	return text.split("\n", 1)[0];
}

function formatTokenCount(count: number): string {
	if (count < 1000) return String(count);
	const [value, unit] = count < 1_000_000 ? [count / 1000, "k"] : [count / 1_000_000, "M"];
	return `${Number(value.toFixed(1))}${unit}`;
}

function formatLocalTime(ms: number): string {
	const date = new Date(ms);
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
