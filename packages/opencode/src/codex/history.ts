export * as CodexHistory from "./history"

import type { SessionV1 } from "@opencode-ai/core/v1/session"

export type ResponseItem = {
  type: "message"
  id: null
  role: "user" | "assistant"
  content: Array<{ type: "input_text" | "output_text"; text: string }>
  phase: null
  internal_chat_message_metadata_passthrough: null
}

export function convert(messages: readonly SessionV1.WithParts[]): ResponseItem[] {
  return messages.map((message) => {
    if (message.info.role === "user" && message.info.system !== undefined)
      throw new Error(`User message ${message.info.id} has a system override`)
    if (
      message.info.role === "assistant" &&
      (message.info.time.completed === undefined ||
        message.info.error ||
        message.info.summary ||
        message.info.structured !== undefined)
    ) {
      throw new Error(`Assistant message ${message.info.id} is not an ordinary completed text message`)
    }

    const content = message.parts.flatMap((part) => {
      if (
        part.type === "reasoning" ||
        part.type === "step-start" ||
        part.type === "step-finish" ||
        part.type === "snapshot" ||
        part.type === "patch" ||
        part.type === "retry"
      )
        return []
      if (part.type !== "text") throw new Error(`Message ${message.info.id} contains unsupported ${part.type} part`)
      if (part.synthetic && !part.ignored)
        throw new Error(`Message ${message.info.id} contains non-ignored synthetic text`)
      if (part.ignored) return []
      if (!part.text.trim()) return []
      return [
        { type: message.info.role === "user" ? ("input_text" as const) : ("output_text" as const), text: part.text },
      ]
    })
    if (!content.length) throw new Error(`Message ${message.info.id} has no visible text`)
    return {
      type: "message",
      id: null,
      role: message.info.role,
      content,
      phase: null,
      internal_chat_message_metadata_passthrough: null,
    }
  })
}
