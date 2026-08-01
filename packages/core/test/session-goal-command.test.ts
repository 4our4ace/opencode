import { expect, test } from "bun:test"
import { parseGoalCommand } from "@opencode-ai/core/session/goal-command"

test("parses bare text as replacement goal instructions", () => {
  expect(parseGoalCommand("continue with the new priority")).toEqual({
    action: "set",
    text: "continue with the new priority",
  })
  expect(parseGoalCommand("complete")).toEqual({ action: "set", text: "complete" })
  expect(parseGoalCommand("complete verified the result")).toEqual({
    action: "set",
    text: "complete verified the result",
  })
})
