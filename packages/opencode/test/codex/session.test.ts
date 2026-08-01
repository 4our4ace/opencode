import { expect } from "bun:test"
import path from "path"
import { Database } from "@opencode-ai/core/database/database"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { ProjectV2 } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { MessageTable, PartTable, SessionCodexThreadTable, SessionTable } from "@opencode-ai/core/session/sql"
import { MessageID, PartID } from "@opencode-ai/core/v1/session"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { eq } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Config } from "../../src/config/config"
import { CodexAppServer } from "../../src/codex/app-server"
import { CodexSession } from "../../src/codex/session"
import { testInstanceStoreLayer } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const trace = `/tmp/opencode-codex-${process.pid}.log`
const command = [
  process.execPath,
  path.join(import.meta.dir, "../fixture/codex-app-server.ts"),
  "--configured-app-server",
  "--reject-cross-process-resume",
  `--trace=${trace}`,
]
const it = testEffect(
  Layer.mergeAll(
    CodexSession.layer.pipe(
      Layer.provideMerge(Database.defaultLayer),
      Layer.provide(Layer.mock(Config.Service, { get: () => Effect.succeed({ codex: { command } }) })),
    ),
    testInstanceStoreLayer,
  ),
)

const sessionID = SessionSchema.ID.make("ses_codex_test")

const seed = (id = sessionID) =>
  Database.Service.use(({ db }) => {
    const now = Date.now()
    return db
      .insert(ProjectTable)
      .values({
        id: ProjectV2.ID.global,
        worktree: AbsolutePath.make("/"),
        time_created: now,
        time_updated: now,
        sandboxes: [],
      })
      .onConflictDoNothing()
      .run()
      .pipe(
        Effect.andThen(
          db
            .insert(SessionTable)
            .values({
              id,
              project_id: ProjectV2.ID.global,
              slug: "codex-test",
              directory: "/",
              title: "test",
              version: "test",
              time_created: now,
              time_updated: now,
            })
            .run(),
        ),
        Effect.orDie,
      )
  })

const seedSimpleHistory = (id: SessionSchema.ID) =>
  Database.Service.use(({ db }) => {
    const now = Date.now()
    const userID = MessageID.ascending()
    const assistantID = MessageID.ascending()
    const user: Omit<SessionV1.User, "id" | "sessionID"> = {
      role: "user",
      time: { created: now },
      agent: "test",
      model: { providerID: ProviderV2.ID.make("openai"), modelID: ModelV2.ID.make("gpt-5.4") },
    }
    const assistant: Omit<SessionV1.Assistant, "id" | "sessionID"> = {
      role: "assistant",
      time: { created: now + 1, completed: now + 2 },
      parentID: userID,
      modelID: ModelV2.ID.make("gpt-5.4"),
      providerID: ProviderV2.ID.make("openai"),
      mode: "test",
      agent: "test",
      path: { cwd: "/", root: "/" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    const userText: Omit<SessionV1.TextPart, "id" | "sessionID" | "messageID"> = { type: "text", text: "Hello" }
    const assistantText: Omit<SessionV1.TextPart, "id" | "sessionID" | "messageID"> = { type: "text", text: "Hi" }
    return db
      .insert(MessageTable)
      .values([
        { id: userID, session_id: id, time_created: now, time_updated: now, data: user },
        { id: assistantID, session_id: id, time_created: now + 1, time_updated: now + 1, data: assistant },
      ])
      .run()
      .pipe(
        Effect.andThen(
          db
            .insert(PartTable)
            .values([
              {
                id: PartID.ascending(),
                session_id: id,
                message_id: userID,
                time_created: now,
                time_updated: now,
                data: userText,
              },
              {
                id: PartID.ascending(),
                session_id: id,
                message_id: assistantID,
                time_created: now + 1,
                time_updated: now + 1,
                data: assistantText,
              },
            ])
            .run(),
        ),
        Effect.orDie,
      )
  })

it.instance("keeps a new session unbound until its first native goal operation", () =>
  Effect.gen(function* () {
    yield* Effect.promise(() => Bun.write(trace, ""))
    yield* seed()
    const codex = yield* CodexSession.Service
    expect(yield* codex.get(sessionID)).toBeUndefined()
    expect(
      yield* Database.Service.use(({ db }) =>
        db.select().from(MessageTable).where(eq(MessageTable.session_id, sessionID)).all().pipe(Effect.orDie),
      ),
    ).toEqual([])
    const events: CodexAppServer.TurnEvent[] = []
    let resolve = () => {}
    const completed = new Promise<void>((done) => (resolve = done))
    yield* codex.subscribe(({ event }) =>
      Effect.sync(() => {
        events.push(event)
        if (event.type === "completed") resolve()
      }),
    )
    const binding = yield* codex.bind({ sessionID, model: "gpt-5.4", cwd: "/workspace" })

    expect(binding).toEqual({ sessionID, threadID: "thr_fake" })
    expect(
      yield* Database.Service.use(({ db }) =>
        db
          .select()
          .from(SessionCodexThreadTable)
          .where(eq(SessionCodexThreadTable.session_id, sessionID))
          .get()
          .pipe(Effect.orDie),
      ),
    ).toMatchObject({ session_id: sessionID, thread_id: "thr_fake" })
    expect(
      yield* codex.goalSet({ sessionID, objective: "Use the native goal API", status: "paused", tokenBudget: 1000 }),
    ).toMatchObject({ objective: "Use the native goal API", status: "paused", tokenBudget: 1000 })
    yield* Effect.promise(() => completed)
    expect(events).toEqual([
      { type: "started", turnID: "turn_goal" },
      { type: "text", text: "Goal" },
      { type: "message", text: "Goal continued" },
      { type: "completed", status: "completed" },
    ])
    expect(yield* codex.resume(sessionID)).toEqual(binding)
    expect(yield* codex.goalGet(sessionID)).toMatchObject({ objective: "Ship the native goal bridge" })
    expect(yield* codex.goalClear(sessionID)).toBeTrue()
    expect(
      yield* Database.Service.use(({ db }) =>
        db.select().from(MessageTable).where(eq(MessageTable.session_id, sessionID)).all().pipe(Effect.orDie),
      ),
    ).toEqual([])
    const turn: CodexAppServer.TurnEvent[] = []
    yield* codex.turn({ sessionID, text: "Hello", onEvent: (event) => Effect.sync(() => void turn.push(event)) })
    expect(turn).toEqual([
      { type: "text", text: "Hi" },
      { type: "message", text: "Hi there" },
      { type: "completed", status: "completed" },
    ])
    const requests = (yield* Effect.promise(() => Bun.file(trace).text())).trim().split("\n")
    expect(new Set(requests.map((request) => request.split(" ")[0])).size).toBe(1)
    expect(requests.map((request) => request.split(" ")[1])).toEqual([
      "initialize",
      "initialized",
      "thread/start",
      "thread/goal/set",
      "thread/goal/get",
      "thread/goal/clear",
      "turn/start",
    ])
  }),
)

it.instance("imports a simple legacy session into a generated native thread", () =>
  Effect.gen(function* () {
    yield* Effect.promise(() => Bun.write(trace, ""))
    const id = SessionSchema.ID.make("ses_codex_import")
    yield* seed(id)
    yield* seedSimpleHistory(id)
    const codex = yield* CodexSession.Service
    expect(yield* codex.bind({ sessionID: id, model: "gpt-5.4", cwd: "/workspace" })).toEqual({
      sessionID: id,
      threadID: "thr_imported",
    })
    expect(yield* codex.get(id)).toEqual({ sessionID: id, threadID: "thr_imported" })
    expect(yield* codex.goalSet({ sessionID: id, objective: "Native", status: "active" })).toMatchObject({
      objective: "Native",
    })
    yield* codex.turn({ sessionID: id, text: "Later", onEvent: () => Effect.void })
    const requests = (yield* Effect.promise(() => Bun.file(trace).text())).trim().split("\n")
    expect(new Set(requests.map((request) => request.split(" ")[0])).size).toBe(1)
    expect(requests.map((request) => request.split(" ")[1])).toEqual([
      "initialize",
      "initialized",
      "thread/resume",
      "thread/goal/set",
      "turn/start",
    ])
  }),
)

it.instance("leaves unsupported legacy history unbound", () =>
  Effect.gen(function* () {
    yield* Effect.promise(() => Bun.write(trace, ""))
    const id = SessionSchema.ID.make("ses_codex_unsupported")
    yield* seed(id)
    const now = Date.now()
    yield* Database.Service.use(({ db }) =>
      db
        .insert(MessageTable)
        .values({
          id: MessageID.ascending(),
          session_id: id,
          time_created: now,
          time_updated: now,
          data: { role: "user", time: { created: now }, agent: "test" },
        })
        .run()
        .pipe(Effect.orDie),
    )
    const codex = yield* CodexSession.Service
    expect((yield* Effect.flip(codex.bind({ sessionID: id, model: "gpt-5.4", cwd: "/workspace" }))).message).toContain(
      "no visible text",
    )
    expect(yield* codex.get(id)).toBeUndefined()
    expect(yield* Effect.promise(() => Bun.file(trace).text())).toBe("")
  }),
)
