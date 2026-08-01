import { expect, test } from "bun:test"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionSchema } from "@opencode-ai/core/session/schema"
import { MessageID, PartID, SessionV1 } from "@opencode-ai/core/v1/session"
import { CodexHistory } from "../../src/codex/history"

const sessionID = SessionSchema.ID.make("ses_codex_history")
const modelID = ModelV2.ID.make("gpt-5.4")
const providerID = ProviderV2.ID.make("openai")

function messages(parts: SessionV1.Part[] = []) {
  const userID = MessageID.make("msg_user")
  const assistantID = MessageID.make("msg_assistant")
  return [
    {
      info: {
        id: userID,
        sessionID,
        role: "user" as const,
        time: { created: 1 },
        agent: "build",
        model: { providerID, modelID },
      },
      parts: [{ id: PartID.make("prt_user"), sessionID, messageID: userID, type: "text" as const, text: "Hello" }],
    },
    {
      info: {
        id: assistantID,
        sessionID,
        role: "assistant" as const,
        time: { created: 2, completed: 3 },
        parentID: userID,
        modelID,
        providerID,
        mode: "build",
        agent: "build",
        path: { cwd: "/", root: "/" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      },
      parts: [
        { id: PartID.make("prt_assistant"), sessionID, messageID: assistantID, type: "text" as const, text: "Hi" },
        ...parts,
      ],
    },
  ] satisfies SessionV1.WithParts[]
}

test("converts completed plain text history to response items", () => {
  expect(CodexHistory.convert(messages())).toEqual([
    {
      type: "message",
      id: null,
      role: "user",
      content: [{ type: "input_text", text: "Hello" }],
      phase: null,
      internal_chat_message_metadata_passthrough: null,
    },
    {
      type: "message",
      id: null,
      role: "assistant",
      content: [{ type: "output_text", text: "Hi" }],
      phase: null,
      internal_chat_message_metadata_passthrough: null,
    },
  ])
})

test("ignores structural history but rejects unsupported visible history", () => {
  const history = messages([
    {
      id: PartID.make("prt_step"),
      sessionID,
      messageID: MessageID.make("msg_assistant"),
      type: "step-finish",
      reason: "stop",
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  ])
  expect(CodexHistory.convert(history)).toHaveLength(2)
  expect(() =>
    CodexHistory.convert(
      messages([
        {
          id: PartID.make("prt_tool"),
          sessionID,
          messageID: MessageID.make("msg_assistant"),
          type: "tool",
          callID: "call",
          tool: "bash",
          state: { status: "pending", input: {}, raw: "{}" },
        },
      ]),
    ),
  ).toThrow("unsupported tool part")
})
