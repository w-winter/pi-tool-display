import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai";

/** Scripted `faux/faux-1` model for aggregate-layout.e2e.sh: two tool turns, then a final answer. */
export default function (pi: ExtensionAPI): void {
	const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
	faux.setResponses([
		fauxAssistantMessage(
			[
				fauxText("Checking the workspace first."),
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
