export * as ConfigCodexV1 from "./codex"

import { Schema } from "effect"

export const Info = Schema.Struct({
  command: Schema.mutable(Schema.Array(Schema.String)).annotate({
    description: "Explicit command and arguments used to start the Codex app-server",
  }),
  model: Schema.optional(Schema.String).annotate({
    description: "Codex model used when creating a native thread",
  }),
}).annotate({ identifier: "CodexConfig" })

export type Info = Schema.Schema.Type<typeof Info>
