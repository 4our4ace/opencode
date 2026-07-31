import { describe, expect } from "bun:test"
import { asc } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { Project } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionV2 } from "@opencode-ai/core/session"
import { SessionGoal } from "@opencode-ai/core/session/goal"
import { GoalAmendmentTable, SessionTable } from "@opencode-ai/core/session/sql"
import { testEffect } from "./lib/effect"

const database = Database.layerFromPath(":memory:")
const events = EventV2.layer.pipe(Layer.provide(database))
const goals = SessionGoal.layer.pipe(Layer.provide(database), Layer.provide(events))
const it = testEffect(Layer.mergeAll(database, events, goals))
const sessionID = SessionV2.ID.make("ses_goal_test")

const setup = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db
    .insert(ProjectTable)
    .values({ id: Project.ID.global, worktree: AbsolutePath.make("/project"), sandboxes: [] })
    .run()
    .pipe(Effect.orDie)
  yield* db
    .insert(SessionTable)
    .values({ id: sessionID, project_id: Project.ID.global, slug: "goal", directory: "/project", title: "goal", version: "test" })
    .run()
    .pipe(Effect.orDie)
})

describe("SessionGoal", () => {
  it.effect("appends ordered amendments and clears them when the goal is replaced or cleared", () =>
    Effect.gen(function* () {
      yield* setup
      const { db } = yield* Database.Service
      const events = yield* EventV2.Service
      const goals = yield* SessionGoal.Service
      const published = new Array<EventV2.Payload>()
      const unsubscribe = yield* events.listen((event) =>
        Effect.sync(() => {
          if (event.type === SessionGoal.Event.Updated.type) published.push(event)
        }),
      )
      yield* Effect.addFinalizer(() => unsubscribe)

      expect((yield* goals.set({ sessionID, text: "Initial goal" })).amendments).toEqual([])
      expect((yield* goals.amend({ sessionID, text: "First amendment" }))?.amendments).toEqual(["First amendment"])
      expect((yield* goals.amend({ sessionID, text: "Second amendment" }))?.amendments).toEqual([
        "First amendment",
        "Second amendment",
      ])
      expect((yield* goals.update({ sessionID, status: "completed" }))?.amendments).toEqual([
        "First amendment",
        "Second amendment",
      ])
      expect((yield* goals.get(sessionID))?.amendments).toEqual(["First amendment", "Second amendment"])
      expect(
        (yield* db.select().from(GoalAmendmentTable).orderBy(asc(GoalAmendmentTable.id)).all().pipe(Effect.orDie)).map(
          (amendment) => amendment.text,
        ),
      ).toEqual(["First amendment", "Second amendment"])

      expect((yield* goals.set({ sessionID, text: "Replacement goal" })).amendments).toEqual([])
      expect(yield* goals.amend({ sessionID: SessionV2.ID.make("ses_missing_goal"), text: "Ignored" })).toBeUndefined()
      yield* goals.clear(sessionID)
      expect(yield* goals.get(sessionID)).toBeUndefined()
      expect(yield* db.select().from(GoalAmendmentTable).all().pipe(Effect.orDie)).toEqual([])
      expect(published.map((event) => (event.data as { goal?: SessionGoal.Info | null }).goal?.amendments ?? null)).toEqual([
        [],
        ["First amendment"],
        ["First amendment", "Second amendment"],
        ["First amendment", "Second amendment"],
        [],
        null,
      ])
    }),
  )
})
