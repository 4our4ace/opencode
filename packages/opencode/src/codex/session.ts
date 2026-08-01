import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { MessageTable, PartTable, SessionCodexThreadTable } from "@opencode-ai/core/session/sql"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { asc, eq } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { Config } from "@/config/config"
import { EffectBridge } from "@/effect/bridge"
import { CodexAppServer } from "./app-server"
import { CodexHistory } from "./history"

export class BindingError extends Schema.TaggedErrorClass<BindingError>()("CodexSessionBindingError", {
  message: Schema.String,
}) {}

export const Binding = Schema.Struct({
  sessionID: SessionSchema.ID,
  threadID: Schema.String,
}).annotate({ identifier: "CodexSessionBinding" })
export type Binding = typeof Binding.Type

export interface Interface {
  readonly bind: (input: {
    sessionID: SessionSchema.ID
    model: string
    cwd: string
  }) => Effect.Effect<Binding, BindingError>
  readonly resume: (sessionID: SessionSchema.ID) => Effect.Effect<Binding, BindingError>
  readonly get: (sessionID: SessionSchema.ID) => Effect.Effect<Binding | undefined>
  readonly subscribe: (
    onEvent: (input: { sessionID: SessionSchema.ID; event: CodexAppServer.TurnEvent }) => Effect.Effect<void>,
  ) => Effect.Effect<void>
  readonly turn: (input: {
    sessionID: SessionSchema.ID
    text: string
    onEvent: (event: CodexAppServer.TurnEvent) => Effect.Effect<void>
  }) => Effect.Effect<void, BindingError>
  readonly goalGet: (sessionID: SessionSchema.ID) => Effect.Effect<CodexAppServer.Goal | undefined, BindingError>
  readonly goalSet: (input: {
    sessionID: SessionSchema.ID
    objective?: string
    status?: CodexAppServer.Goal["status"]
    tokenBudget?: number | null
  }) => Effect.Effect<CodexAppServer.Goal, BindingError>
  readonly goalClear: (sessionID: SessionSchema.ID) => Effect.Effect<boolean, BindingError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/CodexSession") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const config = yield* Config.Service
    const connections = new Map<SessionSchema.ID, CodexAppServer.Connection>()
    let onEvent:
      ((input: { sessionID: SessionSchema.ID; event: CodexAppServer.TurnEvent }) => Effect.Effect<void>) | undefined
    yield* Effect.addFinalizer(() =>
      Effect.forEach(connections.values(), (connection) => Effect.promise(() => connection.close()), { discard: true }),
    )

    const configured = Effect.fn("CodexSession.configured")(function* () {
      const command = CodexAppServer.command(yield* config.get())
      if (!command) return yield* new BindingError({ message: "Codex app-server command is not configured" })
      return command
    })

    const resume = Effect.fn("CodexSession.resume")(function* (sessionID: SessionSchema.ID) {
      const binding = yield* db
        .select()
        .from(SessionCodexThreadTable)
        .where(eq(SessionCodexThreadTable.session_id, sessionID))
        .get()
        .pipe(Effect.orDie)
      if (!binding) return yield* new BindingError({ message: `Codex thread is not bound to session ${sessionID}` })
      yield* connect({ sessionID, threadID: binding.thread_id }, true)
      return { sessionID, threadID: binding.thread_id }
    })

    const get = Effect.fn("CodexSession.get")(function* (sessionID: SessionSchema.ID) {
      const binding = yield* db
        .select()
        .from(SessionCodexThreadTable)
        .where(eq(SessionCodexThreadTable.session_id, sessionID))
        .get()
        .pipe(Effect.orDie)
      return binding ? { sessionID, threadID: binding.thread_id } : undefined
    })

    const subscribe = Effect.fn("CodexSession.subscribe")(function* (
      listener: (input: { sessionID: SessionSchema.ID; event: CodexAppServer.TurnEvent }) => Effect.Effect<void>,
    ) {
      onEvent = listener
    })

    const connect = Effect.fn("CodexSession.connect")(function* (binding: Binding, restore = false) {
      const existing = connections.get(binding.sessionID)
      if (existing) return existing
      const command = yield* configured()
      const bridge = yield* EffectBridge.make()
      const connection = yield* Effect.tryPromise({
        try: () =>
          CodexAppServer.connect(command, (event) =>
            onEvent ? bridge.promise(onEvent({ sessionID: binding.sessionID, event })) : undefined,
          ),
        catch: (error) => new BindingError({ message: error instanceof Error ? error.message : String(error) }),
      })
      connections.set(binding.sessionID, connection)
      if (!restore && !binding.threadID) return connection
      yield* Effect.tryPromise({
        try: () => connection.resume(binding.threadID),
        catch: (error) => new BindingError({ message: error instanceof Error ? error.message : String(error) }),
      })
      return connection
    })

    const turn = Effect.fn("CodexSession.turn")(function* (input: {
      sessionID: SessionSchema.ID
      text: string
      onEvent: (event: CodexAppServer.TurnEvent) => Effect.Effect<void>
    }) {
      const binding = yield* get(input.sessionID)
      if (!binding)
        return yield* new BindingError({ message: `Codex thread is not bound to session ${input.sessionID}` })
      const connection = yield* connect(binding)
      yield* Effect.tryPromise({
        try: () =>
          connection.turn({ threadID: binding.threadID, text: input.text }, (event) =>
            Effect.runPromise(input.onEvent(event)),
          ),
        catch: (error) => new BindingError({ message: error instanceof Error ? error.message : String(error) }),
      })
    })

    const goalGet = Effect.fn("CodexSession.goalGet")(function* (sessionID: SessionSchema.ID) {
      const binding = yield* get(sessionID)
      if (!binding) return yield* new BindingError({ message: `Codex thread is not bound to session ${sessionID}` })
      const connection = yield* connect(binding)
      return yield* Effect.tryPromise({
        try: () => connection.goalGet(binding.threadID),
        catch: (error) => new BindingError({ message: error instanceof Error ? error.message : String(error) }),
      })
    })

    const goalSet = Effect.fn("CodexSession.goalSet")(function* (input: {
      sessionID: SessionSchema.ID
      objective?: string
      status?: CodexAppServer.Goal["status"]
      tokenBudget?: number | null
    }) {
      const binding = yield* get(input.sessionID)
      if (!binding)
        return yield* new BindingError({ message: `Codex thread is not bound to session ${input.sessionID}` })
      const connection = yield* connect(binding)
      return yield* Effect.tryPromise({
        try: () => connection.goalSet({ ...input, threadID: binding.threadID }),
        catch: (error) => new BindingError({ message: error instanceof Error ? error.message : String(error) }),
      })
    })

    const goalClear = Effect.fn("CodexSession.goalClear")(function* (sessionID: SessionSchema.ID) {
      const binding = yield* get(sessionID)
      if (!binding) return yield* new BindingError({ message: `Codex thread is not bound to session ${sessionID}` })
      const connection = yield* connect(binding)
      return yield* Effect.tryPromise({
        try: () => connection.goalClear(binding.threadID),
        catch: (error) => new BindingError({ message: error instanceof Error ? error.message : String(error) }),
      })
    })

    const bind = Effect.fn("CodexSession.bind")(function* (input: {
      sessionID: SessionSchema.ID
      model: string
      cwd: string
    }) {
      const existing = yield* db
        .select()
        .from(SessionCodexThreadTable)
        .where(eq(SessionCodexThreadTable.session_id, input.sessionID))
        .get()
        .pipe(Effect.orDie)
      if (existing) return yield* resume(input.sessionID)

      const messages = yield* db
        .select()
        .from(MessageTable)
        .where(eq(MessageTable.session_id, input.sessionID))
        .orderBy(asc(MessageTable.time_created), asc(MessageTable.id))
        .all()
        .pipe(Effect.orDie)
      const parts = messages.length
        ? yield* db
            .select()
            .from(PartTable)
            .where(eq(PartTable.session_id, input.sessionID))
            .orderBy(asc(PartTable.time_created), asc(PartTable.id))
            .all()
            .pipe(Effect.orDie)
        : []
      const byMessage = Map.groupBy(parts, (part) => part.message_id)
      const history = (() => {
        try {
          return CodexHistory.convert(
            messages.map((message) => ({
              info: { ...message.data, id: message.id, sessionID: input.sessionID } as SessionV1.Info,
              parts: (byMessage.get(message.id) ?? []).map(
                (part) =>
                  ({ ...part.data, id: part.id, sessionID: input.sessionID, messageID: message.id }) as SessionV1.Part,
              ),
            })),
          )
        } catch (error) {
          return new BindingError({ message: error instanceof Error ? error.message : String(error) })
        }
      })()
      if (history instanceof BindingError) return yield* history

      const connection = yield* connect({ sessionID: input.sessionID, threadID: "" })
      const threadID = yield* Effect.tryPromise({
        try: () =>
          history.length
            ? connection.resumeHistory({ model: input.model, cwd: input.cwd, history })
            : connection.start({ model: input.model, cwd: input.cwd }),
        catch: (error) => new BindingError({ message: error instanceof Error ? error.message : String(error) }),
      })
      yield* db
        .insert(SessionCodexThreadTable)
        .values({ session_id: input.sessionID, thread_id: threadID, time_created: Date.now() })
        .run()
        .pipe(Effect.orDie)
      return { sessionID: input.sessionID, threadID }
    })

    return Service.of({ bind, resume, get, subscribe, turn, goalGet, goalSet, goalClear })
  }),
)

export const node = LayerNode.make(layer, [Database.node, Config.node])

export * as CodexSession from "./session"
