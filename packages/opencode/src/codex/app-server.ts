export * as CodexAppServer from "./app-server"

import { InstallationVersion } from "@opencode-ai/core/installation/version"
import type { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { isRecord } from "@/util/record"
import type { ResponseItem } from "./history"

const INITIALIZE_TIMEOUT_MS = 10_000

export function command(config: ConfigV1.Info) {
  if (!config.codex?.command.length) return
  return [...config.codex.command]
}

export async function initialize(argv: readonly string[]) {
  const connection = await connect(argv)
  try {
    return connection.initializeResult
  } finally {
    await connection.close()
  }
}

export type Goal = {
  threadID: string
  objective: string
  status: "active" | "paused" | "blocked" | "usageLimited" | "budgetLimited" | "complete"
  tokenBudget?: number
  tokensUsed: number
  timeUsedSeconds: number
  createdAt?: number
  updatedAt?: number
}

export type TurnEvent =
  | { type: "started"; threadID?: string; turnID?: string }
  | {
      type: "text" | "message" | "reasoning" | "plan"
      text: string
      threadID?: string
      turnID?: string
      itemID?: string
    }
  | {
      type: "command"
      itemID: string
      command?: string
      output?: string
      status: "started" | "completed" | "failed"
      threadID?: string
      turnID?: string
    }
  | {
      type: "file"
      itemID: string
      patch?: string
      status: "started" | "completed" | "failed"
      threadID?: string
      turnID?: string
    }
  | { type: "goal"; goal?: Goal; threadID?: string }
  | { type: "status"; status: string; threadID?: string }
  | { type: "completed"; status: "completed" | "interrupted"; threadID?: string; turnID?: string }
  | { type: "failed"; message: string; threadID?: string; turnID?: string }

export class Connection {
  #child: ReturnType<typeof Bun.spawn>
  #reader: ReadableStreamDefaultReader<Uint8Array>
  #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; method: string }>()
  #nextID = 2
  #buffer = ""
  #closed = false
  #stderr = ""
  #event?: (event: TurnEvent) => void | Promise<void>
  #turn?: { onEvent: (event: TurnEvent) => void | Promise<void>; resolve: () => void; reject: (error: Error) => void }

  private constructor(
    child: ReturnType<typeof Bun.spawn>,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    readonly initializeResult: unknown,
  ) {
    this.#child = child
    this.#reader = reader
  }

  static async open(argv: readonly string[], onEvent?: (event: TurnEvent) => void | Promise<void>) {
    if (!argv.length) throw new Error("Codex app-server command is not configured")
    const child = Bun.spawn([...argv], { stdin: "pipe", stdout: "pipe", stderr: "pipe" })
    const reader = child.stdout.getReader()
    const ready = deferred<unknown>()
    const connection = new Connection(child, reader, ready.promise)
    connection.#event = onEvent
    connection.#pending.set(1, { ...ready, method: "initialize" })
    connection.#read()
    connection.#drainStderr()
    child.exited.then(() =>
      connection.#fail(
        new Error(`Codex app-server exited${connection.#stderr ? `: ${connection.#stderr.trim()}` : ""}`),
      ),
    )
    connection.#send(initializeRequest())
    try {
      await withTimeout(ready.promise, "Codex app-server timed out during initialize")
      connection.#send({ method: "initialized", params: {} })
      return connection
    } catch (error) {
      await connection.close()
      throw error
    }
  }

  async start(input: { model: string; cwd: string }) {
    return readThreadID(
      await this.request("thread/start", {
        ...input,
        approvalPolicy: "never",
        sandbox: "workspace-write",
        ephemeral: false,
        historyMode: "paginated",
      }),
      "thread/start",
    )
  }

  async resume(threadID: string) {
    return readThreadID(await this.request("thread/resume", { threadId: threadID }), "thread/resume")
  }

  async resumeHistory(input: { model: string; cwd: string; history: readonly ResponseItem[] }) {
    return readThreadID(
      await this.request("thread/resume", {
        threadId: "",
        model: input.model,
        cwd: input.cwd,
        approvalPolicy: "never",
        sandbox: "workspace-write",
        history: input.history,
      }),
      "thread/resume",
    )
  }

  async goalGet(threadID: string) {
    const result = await this.request("thread/goal/get", { threadId: threadID })
    if (!isRecord(result)) throw new Error("Codex app-server thread/goal/get returned an invalid goal response")
    if (result.goal === null) return
    return readGoal(result.goal, "thread/goal/get")
  }

  async goalSet(input: { threadID: string; objective?: string; status?: Goal["status"]; tokenBudget?: number | null }) {
    const result = await this.request("thread/goal/set", {
      threadId: input.threadID,
      objective: input.objective,
      status: input.status,
      tokenBudget: input.tokenBudget,
    })
    if (!isRecord(result)) throw new Error("Codex app-server thread/goal/set returned an invalid goal response")
    return readGoal(result.goal, "thread/goal/set")
  }

  async goalClear(threadID: string) {
    const result = await this.request("thread/goal/clear", { threadId: threadID })
    if (!isRecord(result) || typeof result.cleared !== "boolean")
      throw new Error("Codex app-server thread/goal/clear returned an invalid goal response")
    return result.cleared
  }

  async turn(input: { threadID: string; text: string }, onEvent: (event: TurnEvent) => void | Promise<void>) {
    const done = deferred<void>()
    this.#turn = { onEvent, ...done }
    try {
      await this.request("turn/start", { threadId: input.threadID, input: [{ type: "text", text: input.text }] })
      await done.promise
    } finally {
      this.#turn = undefined
    }
  }

  async close() {
    if (this.#closed) return
    this.#closed = true
    this.#child.kill()
    await this.#child.exited
  }

  private request(method: string, params?: Record<string, unknown>) {
    if (this.#closed) return Promise.reject(new Error("Codex app-server connection is closed"))
    const id = this.#nextID++
    const result = deferred<unknown>()
    this.#pending.set(id, { ...result, method })
    this.#send({ method, id, params })
    return result.promise
  }

  #send(message: unknown) {
    const stdin = this.#child.stdin
    if (!stdin || typeof stdin === "number") throw new Error("Codex app-server stdin is unavailable")
    stdin.write(JSON.stringify(message) + "\n")
  }

  async #read() {
    try {
      while (true) {
        const next = await this.#reader.read()
        if (next.done) throw new Error("Codex app-server exited")
        this.#buffer += new TextDecoder().decode(next.value, { stream: true })
        const lines = this.#buffer.split("\n")
        this.#buffer = lines.pop() ?? ""
        for (const line of lines) {
          const message = parseMessage(line)
          if (!message) continue
          if (typeof message.id === "number") {
            const pending = this.#pending.get(message.id)
            if (!pending) {
              if (typeof message.method === "string") {
                this.#send({
                  id: message.id,
                  error: { code: -32601, message: `OpenCode does not support Codex request ${message.method}` },
                })
                await this.#event?.({
                  type: "failed",
                  message: `Codex requested unsupported interaction: ${message.method}`,
                })
              }
              continue
            }
            this.#pending.delete(message.id)
            if ("error" in message)
              pending.reject(new Error(`Codex app-server ${pending.method} failed: ${JSON.stringify(message.error)}`))
            else pending.resolve(message.result)
            continue
          }
          const event = readTurnEvent(message)
          if (!event) continue
          if (this.#turn) {
            await this.#turn.onEvent(event)
            if (event.type === "completed") this.#turn.resolve()
            if (event.type === "failed") this.#turn.reject(new Error(event.message))
            continue
          }
          await this.#event?.(event)
        }
      }
    } catch (error) {
      this.#fail(error instanceof Error ? error : new Error(String(error)))
    } finally {
      this.#reader.releaseLock()
    }
  }

  async #drainStderr() {
    const stderr = this.#child.stderr
    if (!stderr || typeof stderr === "number") return
    const reader = stderr.getReader()
    try {
      while (true) {
        const next = await reader.read()
        if (next.done) return
        this.#stderr += new TextDecoder().decode(next.value, { stream: true })
      }
    } finally {
      reader.releaseLock()
    }
  }

  #fail(error: Error) {
    if (this.#closed) return
    this.#closed = true
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
    this.#turn?.reject(error)
  }
}

export async function connect(argv: readonly string[], onEvent?: (event: TurnEvent) => void | Promise<void>) {
  return Connection.open(argv, onEvent)
}

function deferred<A>() {
  let resolve!: (value: A) => void
  let reject!: (error: Error) => void
  return {
    promise: new Promise<A>((done, fail) => {
      resolve = done
      reject = fail
    }),
    resolve,
    reject,
  }
}

async function withTimeout<A>(promise: Promise<A>, message: string) {
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), INITIALIZE_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

function initializeRequest() {
  return {
    method: "initialize",
    id: 1,
    params: {
      clientInfo: { name: "opencode", title: "OpenCode", version: InstallationVersion },
      capabilities: { experimentalApi: true },
    },
  }
}

function readThreadID(value: unknown, method: string) {
  if (!isRecord(value) || !isRecord(value.thread) || typeof value.thread.id !== "string")
    throw new Error(`Codex app-server ${method} returned an invalid thread response`)
  return value.thread.id
}

function readGoal(value: unknown, method: string): Goal {
  if (
    !isRecord(value) ||
    typeof value.threadId !== "string" ||
    typeof value.objective !== "string" ||
    !["active", "paused", "blocked", "usageLimited", "budgetLimited", "complete"].includes(String(value.status)) ||
    (value.tokenBudget !== undefined && value.tokenBudget !== null && typeof value.tokenBudget !== "number") ||
    typeof value.tokensUsed !== "number" ||
    typeof value.timeUsedSeconds !== "number"
  )
    throw new Error(`Codex app-server ${method} returned an invalid goal response`)
  return {
    threadID: value.threadId,
    objective: value.objective,
    status: value.status as Goal["status"],
    tokenBudget: typeof value.tokenBudget === "number" ? value.tokenBudget : undefined,
    tokensUsed: value.tokensUsed,
    timeUsedSeconds: value.timeUsedSeconds,
    createdAt: typeof value.createdAt === "number" ? value.createdAt : undefined,
    updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : undefined,
  }
}

function parseMessage(line: string) {
  try {
    const value: unknown = JSON.parse(line)
    return isRecord(value) ? value : undefined
  } catch {}
}

function readTurnEvent(message: Record<string, unknown>): TurnEvent | undefined {
  const params = isRecord(message.params) ? message.params : undefined
  const turn = params && isRecord(params.turn) ? params.turn : undefined
  const ids = params
    ? {
        threadID: typeof params.threadId === "string" ? params.threadId : undefined,
        turnID: typeof params.turnId === "string" ? params.turnId : typeof turn?.id === "string" ? turn.id : undefined,
        itemID: typeof params.itemId === "string" ? params.itemId : undefined,
      }
    : {}
  if (message.method === "turn/started") return { type: "started", ...ids }
  if (message.method === "item/agentMessage/delta" && params && typeof params.delta === "string")
    return { type: "text", text: params.delta, ...ids }
  if (
    (message.method === "item/reasoning/summaryTextDelta" || message.method === "item/reasoning/textDelta") &&
    params &&
    typeof params.delta === "string"
  )
    return { type: "reasoning", text: params.delta, ...ids }
  if (
    message.method === "item/started" &&
    params &&
    isRecord(params.item) &&
    params.item.type === "commandExecution" &&
    typeof params.item.id === "string"
  )
    return {
      type: "command",
      ...ids,
      itemID: params.item.id,
      command: typeof params.item.command === "string" ? params.item.command : undefined,
      status: "started",
    }
  if (
    message.method === "item/commandExecution/outputDelta" &&
    params &&
    typeof params.delta === "string" &&
    typeof params.itemId === "string"
  )
    return { type: "command", ...ids, itemID: params.itemId, output: params.delta, status: "started" }
  if (
    message.method === "item/started" &&
    params &&
    isRecord(params.item) &&
    params.item.type === "fileChange" &&
    typeof params.item.id === "string"
  )
    return { type: "file", ...ids, itemID: params.item.id, status: "started" }
  if (
    message.method === "item/fileChange/patchUpdated" &&
    params &&
    typeof params.itemId === "string" &&
    Array.isArray(params.changes)
  )
    return {
      type: "file",
      ...ids,
      itemID: params.itemId,
      patch: params.changes
        .flatMap((change) => (isRecord(change) && typeof change.diff === "string" ? [change.diff] : []))
        .join("\n"),
      status: "started",
    }
  if (message.method === "turn/diff/updated" && params && typeof params.diff === "string")
    return { type: "plan", text: params.diff, ...ids }
  if (message.method === "turn/plan/updated" && params && Array.isArray(params.plan))
    return {
      type: "plan",
      text: params.plan
        .flatMap((step) =>
          isRecord(step) && typeof step.step === "string"
            ? [`${typeof step.status === "string" ? `[${step.status}] ` : ""}${step.step}`]
            : [],
        )
        .join("\n"),
      ...ids,
    }
  if (
    message.method === "thread/status/changed" &&
    params &&
    isRecord(params.status) &&
    typeof params.status.type === "string"
  )
    return { type: "status", status: params.status.type, ...ids }
  if ((message.method === "thread/goal/updated" || message.method === "thread/goal/cleared") && params)
    return { type: "goal", goal: isRecord(params.goal) ? readGoal(params.goal, message.method) : undefined, ...ids }
  if (message.method === "item/completed" && params && isRecord(params.item)) {
    if (params.item.type === "agentMessage" && typeof params.item.text === "string")
      return { type: "message", text: params.item.text, ...ids }
    if (params.item.type === "commandExecution" && typeof params.item.id === "string")
      return {
        type: "command",
        ...ids,
        itemID: params.item.id,
        command: typeof params.item.command === "string" ? params.item.command : undefined,
        output: typeof params.item.aggregatedOutput === "string" ? params.item.aggregatedOutput : undefined,
        status: params.item.status === "completed" ? "completed" : "failed",
      }
    if (params.item.type === "fileChange" && typeof params.item.id === "string")
      return {
        type: "file",
        ...ids,
        itemID: params.item.id,
        patch: Array.isArray(params.item.changes)
          ? params.item.changes
              .flatMap((change) => (isRecord(change) && typeof change.diff === "string" ? [change.diff] : []))
              .join("\n")
          : undefined,
        status: params.item.status === "completed" ? "completed" : "failed",
      }
  }
  if (message.method === "turn/completed" && params && isRecord(params.turn)) {
    if (params.turn.status === "failed")
      return {
        type: "failed",
        message:
          isRecord(params.turn.error) && typeof params.turn.error.message === "string"
            ? params.turn.error.message
            : "Codex turn failed",
        ...ids,
      }
    return { type: "completed", status: params.turn.status === "interrupted" ? "interrupted" : "completed", ...ids }
  }
}
