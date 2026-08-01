import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Goal } from "../session/goal"

// Model-facing access to the active session goal. The user alone controls when
// autonomous pursuit stops; the agent can only revise the goal text.
export const Parameters = Schema.Struct({
  action: Schema.Literal("update").annotate({ description: "Revise the active goal text." }),
  text: Schema.optional(Schema.String).annotate({ description: "New goal text (action=update)." }),
})

type Metadata = {
  status?: "active" | "paused" | "completed"
}

export const GoalTool = Tool.define<typeof Parameters, Metadata, Goal.Service>(
  "goal",
  Effect.gen(function* () {
    const goals = yield* Goal.Service

    return {
      description:
        "Revise this session's active goal. Re-read the current goal from the <session-goal> block in the system prompt first. Continue pursuing the goal indefinitely; do not complete or pause it. The user controls stopping or revising pursuit.",
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context<Metadata>) =>
        Effect.gen(function* () {
          const updated = yield* goals.update({ sessionID: ctx.sessionID, text: params.text })

          const current = updated ?? (yield* goals.get(ctx.sessionID))
          return {
            title: current ? `goal ${current.status}` : "goal",
            output: current ? JSON.stringify(current) : "no active goal",
            metadata: { status: current?.status },
          } satisfies Tool.ExecuteResult<Metadata>
        }),
    } satisfies Tool.DefWithoutID<typeof Parameters, Metadata>
  }),
)
