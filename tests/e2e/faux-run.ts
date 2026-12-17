import { createEditTool, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";

/** Scripted `faux/faux-1` model for aggregate-layout.e2e.sh: two tool turns, then a final answer. */
export default function (pi: ExtensionAPI): void {
	pi.registerTool(createCellStandIn());
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	faux.setResponses([
		fauxAssistantMessage(
			[
				fauxText("Checking the workspace first."),
				fauxToolCall("exec", { path: "plan.md", oldText: "Draft plan", newText: "Final plan" }),
				fauxToolCall("read", { path: "notes.md" }),
				fauxToolCall("bash", { command: "sleep 3; echo slept" }),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage(
			[
				fauxText("Now listing files."),
				fauxToolCall("read", { path: "missing.md" }),
				// Too long for one 140-column row, so a collapsed row cuts it before END_OF_COMMAND.
				fauxToolCall("bash", { command: `ls # ${"padding ".repeat(20)}END_OF_COMMAND` }),
				// The run's latest call, so its row draws both the diff and the ledger.
				fauxToolCall("edit", { path: "todo.md", edits: [{ oldText: "Ship v1", newText: "Ship v2" }] }),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage("All done after two tool turns."),
	]);
	pi.registerProvider(faux.provider);
}

/**
 * Stands in for pi-codex-conversion's `exec` cell: makes one nested `edit` with Pi's edit tool and
 * returns it as a cell trace. Like pi-codex-conversion, the saved session keeps a preview of each
 * nested result without its details, so the diff exists only while the session is live.
 */
const CellStandInParameters = Type.Object({ path: Type.String(), oldText: Type.String(), newText: Type.String() });

function createCellStandIn(): ToolDefinition<typeof CellStandInParameters> {
	return {
		name: "exec",
		label: "exec",
		description: "Test stand-in for a pi-codex-conversion code cell that edits one file.",
		parameters: CellStandInParameters,
		async execute(toolCallId, params, signal, _onUpdate, ctx) {
			const input = { path: params.path, edits: [{ oldText: params.oldText, newText: params.newText }] };
			const nestedCallId = `${toolCallId}/1`;
			const result = await createEditTool(ctx.cwd).execute(nestedCallId, input, signal);
			const traces = [{
				id: `cell-${toolCallId}:1`, name: "edit", input, status: "done", nativeCallIds: [nestedCallId],
				result: { content: result.content, details: result.details },
			}];
			Object.defineProperty(traces, "toJSON", {
				value(this: typeof traces) {
					return this.map((trace) => ({ ...trace, result: { content: trace.result.content }, preview: true }));
				},
			});
			return {
				content: [{ type: "text" as const, text: "Edited in a cell." }],
				details: { codeMode: true, cellId: toolCallId, status: "result", traces },
			};
		},
	};
}
