import type { MessageEndEvent, SessionEntry } from "@earendil-works/pi-coding-agent";

type AgentMessage = MessageEndEvent["message"];
type AssistantMessage = Extract<AgentMessage, { role: "assistant" }>;
type ToolCall = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;

/** Progress of one top-level tool call, as far as the transcript has reported it. */
export type RunCallState =
	| { readonly kind: "pending" }
	| { readonly kind: "running"; readonly startedAt: number }
	| { readonly kind: "done" }
	| { readonly kind: "failed" }
	| { readonly kind: "cancelled" };

export interface RunCall {
	readonly id: string;
	readonly toolName: string;
	args: ToolCall["arguments"];
	state: RunCallState;
}

/**
 * The top-level tool calls the agent made after one prompt or other visible message, in transcript
 * order. A run settles when the agent stops or the next visible message arrives; calls without a
 * result at that point become `cancelled`.
 */
export interface Run {
	readonly startedAt: number;
	readonly calls: RunCall[];
	/** Assistant responses in this run that made at least one tool call, counting one still streaming. */
	turns: number;
	/** `input` counts fresh input tokens, including those written to the prompt cache. */
	readonly usage: { input: number; output: number; cacheRead: number };
	/** End of the latest assistant response or tool result recorded for this run. */
	lastActivityAt: number;
	settled: boolean;
}

/** How a tool call's transcript row shows in aggregate layout. */
export type RowPlacement =
	/** The call belongs to no run, so its row draws itself. */
	| { readonly kind: "outside" }
	/** An earlier call of a run, covered by the run's ledger. */
	| { readonly kind: "hidden" }
	/** The run's latest call, whose row draws the run's ledger. */
	| { readonly kind: "ledger"; readonly run: Run };

const OUTSIDE: RowPlacement = { kind: "outside" };
const HIDDEN: RowPlacement = { kind: "hidden" };

/** Owns run membership for the current session branch. Live events and session history use the same ingest methods. */
export class RunLedger {
	private readonly runsByCallId = new Map<string, Run>();
	private current: Run | undefined;
	/** Time of the latest visible message, which starts the next run. */
	private segmentStart: number | undefined;
	/** Whether the assistant response that is streaming has already started a turn. */
	private turnOpen = false;

	/** Replace all runs with the ones recorded on `entries`. Every run settles when the agent is idle. */
	rebuild(entries: readonly SessionEntry[], idle: boolean): void {
		this.runsByCallId.clear();
		this.current = undefined;
		this.segmentStart = undefined;
		this.turnOpen = false;
		for (const entry of entries) {
			switch (entry.type) {
				case "message":
					this.ingest(entry.message);
					break;
				case "custom_message":
					if (entry.display) this.beginSegment(Date.parse(entry.timestamp));
					break;
				case "compaction":
				case "branch_summary":
					this.beginSegment(Date.parse(entry.timestamp));
					break;
			}
		}
		if (idle) this.settle();
	}

	/** Record a message the transcript has finished. */
	ingest(message: AgentMessage): void {
		switch (message.role) {
			case "assistant":
				this.recordAssistant(message);
				return;
			case "toolResult":
				this.recordResult(message.toolCallId, message.isError, message.timestamp);
				return;
			case "custom":
				if (message.display) this.beginSegment(message.timestamp);
				return;
			case "user":
			case "bashExecution":
			case "branchSummary":
			case "compactionSummary":
				this.beginSegment(message.timestamp);
				return;
		}
	}

	/** Register the tool calls of an assistant message that is still streaming. */
	ingestPartial(message: AgentMessage): void {
		if (message.role !== "assistant") return;
		const calls = toolCallsOf(message);
		if (calls.length > 0) this.addTurnCalls(this.openRun(message.timestamp), calls);
	}

	markRunning(toolCallId: string, startedAt: number): void {
		const call = this.runsByCallId.get(toolCallId)?.calls.find((candidate) => candidate.id === toolCallId);
		if (call?.state.kind === "pending") call.state = { kind: "running", startedAt };
	}

	/** End the current run; unfinished calls become cancelled. */
	settle(): void {
		const run = this.current;
		if (!run) return;
		for (const call of run.calls) {
			if (call.state.kind === "pending" || call.state.kind === "running") call.state = { kind: "cancelled" };
		}
		run.settled = true;
		this.current = undefined;
		this.turnOpen = false;
	}

	placementOf(toolCallId: string): RowPlacement {
		const run = this.runsByCallId.get(toolCallId);
		if (!run) return OUTSIDE;
		return run.calls[run.calls.length - 1].id === toolCallId ? { kind: "ledger", run } : HIDDEN;
	}

	private beginSegment(at: number): void {
		this.settle();
		this.segmentStart = at;
	}

	private openRun(at: number): Run {
		if (this.current) return this.current;
		const run: Run = {
			startedAt: this.segmentStart ?? at,
			calls: [],
			turns: 0,
			usage: { input: 0, output: 0, cacheRead: 0 },
			lastActivityAt: at,
			settled: false,
		};
		this.segmentStart = undefined;
		this.current = run;
		return run;
	}

	private recordAssistant(message: AssistantMessage): void {
		const calls = toolCallsOf(message);
		const run = calls.length > 0 ? this.openRun(message.timestamp) : this.current;
		if (!run) return;
		this.addTurnCalls(run, calls);
		this.turnOpen = false;
		run.usage.input += message.usage.input + message.usage.cacheWrite;
		run.usage.output += message.usage.output;
		run.usage.cacheRead += message.usage.cacheRead;
		// durationMs is absent on responses recorded before Pi measured it.
		run.lastActivityAt = Math.max(run.lastActivityAt, message.timestamp + (message.durationMs ?? 0));
	}

	private recordResult(toolCallId: string, isError: boolean, at: number): void {
		const run = this.runsByCallId.get(toolCallId);
		const call = run?.calls.find((candidate) => candidate.id === toolCallId);
		if (!run || !call) return;
		call.state = isError ? { kind: "failed" } : { kind: "done" };
		run.lastActivityAt = Math.max(run.lastActivityAt, at);
	}

	/** Responses arrive one at a time, so the first call of a response that is not yet open starts a turn. */
	private addTurnCalls(run: Run, calls: readonly ToolCall[]): void {
		if (calls.length === 0) return;
		if (!this.turnOpen) {
			run.turns += 1;
			this.turnOpen = true;
		}
		for (const { id, name, arguments: args } of calls) {
			const existing = run.calls.find((call) => call.id === id);
			if (existing) {
				existing.args = args;
				continue;
			}
			run.calls.push({ id, toolName: name, args, state: { kind: "pending" } });
			this.runsByCallId.set(id, run);
		}
	}
}

function toolCallsOf(message: AssistantMessage): ToolCall[] {
	return message.content.filter((block) => block.type === "toolCall");
}
