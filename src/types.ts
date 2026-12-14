export const READ_OUTPUT_MODES = ["hidden", "summary", "preview"] as const;
export const SEARCH_OUTPUT_MODES = ["hidden", "count", "preview"] as const;
export const MCP_OUTPUT_MODES = ["hidden", "summary", "preview"] as const;
export const CUSTOM_TOOL_OVERRIDE_KINDS = ["generic", "mcp"] as const;
export const CUSTOM_TOOL_OUTPUT_MODES = ["hidden", "summary", "preview"] as const;
export const BASH_OUTPUT_MODES = ["opencode", "summary", "preview"] as const;
export const DIFF_VIEW_MODES = ["auto", "split", "unified"] as const;
export const DIFF_INDICATOR_MODES = ["bars", "classic", "none"] as const;
export const TOOL_CALL_LAYOUTS = ["individual", "aggregate"] as const;

export type ReadOutputMode = (typeof READ_OUTPUT_MODES)[number];
export type SearchOutputMode = (typeof SEARCH_OUTPUT_MODES)[number];
export type McpOutputMode = (typeof MCP_OUTPUT_MODES)[number];
export type CustomToolOverrideKind = (typeof CUSTOM_TOOL_OVERRIDE_KINDS)[number];
export type CustomToolOutputMode = (typeof CUSTOM_TOOL_OUTPUT_MODES)[number];
export type BashOutputMode = (typeof BASH_OUTPUT_MODES)[number];
export type DiffViewMode = (typeof DIFF_VIEW_MODES)[number];
export type DiffIndicatorMode = (typeof DIFF_INDICATOR_MODES)[number];
export type ToolCallLayout = (typeof TOOL_CALL_LAYOUTS)[number];

/** Items shown on an aggregate run's receipt line once the run settles. */
export interface AggregateReceiptConfig {
	duration: boolean;
	tokens: boolean;
	cacheReads: boolean;
	localTime: boolean;
}

export const BUILT_IN_TOOL_OVERRIDE_NAMES = [
	"read",
	"grep",
	"find",
	"ls",
	"bash",
	"edit",
	"write",
] as const;

export type BuiltInToolOverrideName = (typeof BUILT_IN_TOOL_OVERRIDE_NAMES)[number];

export interface ToolOverrideOwnership {
	read: boolean;
	grep: boolean;
	find: boolean;
	ls: boolean;
	bash: boolean;
	edit: boolean;
	write: boolean;
}

export interface CustomToolOverrideConfig {
	enabled: boolean;
	kind: CustomToolOverrideKind;
	outputMode: CustomToolOutputMode;
}

export interface ToolDisplayConfig {
	enabled: boolean;
	registerToolOverrides: ToolOverrideOwnership;
	customToolOverrides: Record<string, CustomToolOverrideConfig>;
	enableNativeUserMessageBox: boolean;
	readOutputMode: ReadOutputMode;
	searchOutputMode: SearchOutputMode;
	mcpOutputMode: McpOutputMode;
	codemodeOutputMode: "summary" | "calls" | "preview";
	previewLines: number;
	expandedPreviewMaxLines: number;
	bashOutputMode: BashOutputMode;
	bashCollapsedLines: number;
	diffViewMode: DiffViewMode;
	diffIndicatorMode: DiffIndicatorMode;
	diffSplitMinWidth: number;
	diffCollapsedLines: number;
	diffWordWrap: boolean;
	showTruncationHints: boolean;
	showRtkCompactionHints: boolean;
	/** `aggregate` folds each run's top-level tool calls into one ledger row at the run's latest call. */
	toolCallLayout: ToolCallLayout;
	/** In aggregate layout, hide assistant messages that made tool calls while tool output is collapsed. */
	aggregateFoldMessages: boolean;
	/** In aggregate layout, keep `edit` and `write` rows and their diffs visible; the ledger still counts them. */
	aggregateShowDiffs: boolean;
	aggregateReceipt: AggregateReceiptConfig;
}

export const DEFAULT_TOOL_DISPLAY_CONFIG: ToolDisplayConfig = {
	enabled: true,
	registerToolOverrides: {
		read: true,
		grep: true,
		find: true,
		ls: true,
		bash: true,
		edit: true,
		write: true,
	},
	customToolOverrides: {},
	enableNativeUserMessageBox: true,
	readOutputMode: "hidden",
	searchOutputMode: "hidden",
	mcpOutputMode: "hidden",
	codemodeOutputMode: "calls",
	previewLines: 8,
	expandedPreviewMaxLines: 4000,
	bashOutputMode: "opencode",
	bashCollapsedLines: 10,
	diffViewMode: "auto",
	diffIndicatorMode: "bars",
	diffSplitMinWidth: 120,
	diffCollapsedLines: 24,
	diffWordWrap: true,
	showTruncationHints: false,
	showRtkCompactionHints: false,
	toolCallLayout: "individual",
	aggregateFoldMessages: false,
	aggregateShowDiffs: true,
	aggregateReceipt: {
		duration: true,
		tokens: true,
		cacheReads: true,
		localTime: true,
	},
};

export interface ConfigLoadResult {
	config: ToolDisplayConfig;
	error?: string;
}

export interface ConfigSaveResult {
	success: boolean;
	error?: string;
}
