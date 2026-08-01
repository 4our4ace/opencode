import { appendFileSync } from "node:fs"

let initialized = false
let buffer = ""

function record(method: string) {
  const trace = Bun.argv.find((arg) => arg.startsWith("--trace="))?.slice("--trace=".length)
  if (!trace) return
  appendFileSync(trace, `${process.pid} ${method}\n`)
}

for await (const chunk of process.stdin) {
  buffer += chunk.toString()
  const lines = buffer.split("\n")
  buffer = lines.pop() ?? ""
  for (const line of lines) {
    if (!line) continue
    const request = JSON.parse(line)
    record(request.method)
    if (!Bun.argv.includes("--configured-app-server")) process.exit(1)
    if (request.method === "initialize" && request.id === 1) {
      process.stdout.write(JSON.stringify({ id: 1, result: { userAgent: "fake-codex", platformOs: "linux" } }) + "\n")
      continue
    }
    if (request.method === "initialized") {
      initialized = true
      continue
    }
    if (
      request.method === "thread/start" &&
      request.params?.model === "gpt-5.4" &&
      (request.params?.cwd === "/workspace" || Bun.argv.includes("--allow-any-cwd"))
    ) {
      process.stdout.write(JSON.stringify({ id: request.id, result: { thread: { id: "thr_fake" } } }) + "\n")
      if (initialized) autonomous()
      continue
    }
    if (request.method === "thread/resume" && request.params?.threadId === "thr_fake") {
      if (Bun.argv.includes("--reject-cross-process-resume")) process.exit(1)
      process.stdout.write(JSON.stringify({ id: request.id, result: { thread: { id: "thr_fake" } } }) + "\n")
      if (initialized) autonomous()
      continue
    }
    if (
      request.method === "thread/resume" &&
      request.params?.threadId === "" &&
      Array.isArray(request.params?.history) &&
      request.params.history.length
    ) {
      process.stdout.write(JSON.stringify({ id: request.id, result: { thread: { id: "thr_imported" } } }) + "\n")
      continue
    }
    if (
      request.method === "turn/start" &&
      (request.params?.threadId === "thr_fake" || request.params?.threadId === "thr_imported") &&
      (request.params?.input?.[0]?.text === "Hello" || request.params?.input?.[0]?.text === "Later")
    ) {
      process.stdout.write(JSON.stringify({ id: request.id, result: { turn: { id: "turn_fake" } } }) + "\n")
      process.stdout.write(JSON.stringify({ method: "item/agentMessage/delta", params: { delta: "Hi" } }) + "\n")
      process.stdout.write(
        JSON.stringify({ method: "item/completed", params: { item: { type: "agentMessage", text: "Hi there" } } }) +
          "\n",
      )
      process.stdout.write(
        JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } }) + "\n",
      )
      continue
    }
    if (
      request.method === "thread/goal/get" &&
      (request.params?.threadId === "thr_fake" || request.params?.threadId === "thr_imported")
    ) {
      process.stdout.write(JSON.stringify({ id: request.id, result: { goal: goal(request.params.threadId) } }) + "\n")
      continue
    }
    if (
      request.method === "thread/goal/set" &&
      (request.params?.threadId === "thr_fake" || request.params?.threadId === "thr_imported")
    ) {
      process.stdout.write(
        JSON.stringify({
          id: request.id,
          result: {
            goal: {
              ...goal(request.params.threadId),
              objective: request.params.objective ?? goal().objective,
              status: request.params.status ?? "active",
              tokenBudget: "tokenBudget" in request.params ? request.params.tokenBudget : 40000,
            },
          },
        }) + "\n",
      )
      continue
    }
    if (
      request.method === "thread/goal/clear" &&
      (request.params?.threadId === "thr_fake" || request.params?.threadId === "thr_imported")
    ) {
      process.stdout.write(JSON.stringify({ id: request.id, result: { cleared: true } }) + "\n")
      continue
    }
    process.exit(1)
  }
}

function goal(threadID = "thr_fake") {
  return {
    threadId: threadID,
    objective: "Ship the native goal bridge",
    status: "active",
    tokenBudget: 40000,
    tokensUsed: 12,
    timeUsedSeconds: 3,
  }
}

function autonomous() {
  process.stdout.write(JSON.stringify({ method: "turn/started", params: { turn: { id: "turn_goal" } } }) + "\n")
  if (Bun.argv.includes("--progress")) {
    process.stdout.write(
      JSON.stringify({
        method: "item/reasoning/summaryTextDelta",
        params: { itemId: "reasoning_goal", delta: "Inspecting the workspace. " },
      }) + "\n",
    )
    process.stdout.write(
      JSON.stringify({
        method: "item/started",
        params: { item: { id: "command_goal", type: "commandExecution", command: "git status --short" } },
      }) + "\n",
    )
    process.stdout.write(
      JSON.stringify({
        method: "item/commandExecution/outputDelta",
        params: { itemId: "command_goal", delta: " M file.ts" },
      }) + "\n",
    )
    process.stdout.write(
      JSON.stringify({
        method: "item/completed",
        params: {
          item: {
            id: "command_goal",
            type: "commandExecution",
            command: "git status --short",
            aggregatedOutput: " M file.ts",
            status: "completed",
          },
        },
      }) + "\n",
    )
  }
  process.stdout.write(JSON.stringify({ method: "item/agentMessage/delta", params: { delta: "Goal" } }) + "\n")
  process.stdout.write(
    JSON.stringify({ method: "item/completed", params: { item: { type: "agentMessage", text: "Goal continued" } } }) +
      "\n",
  )
  process.stdout.write(JSON.stringify({ method: "turn/completed", params: { turn: { status: "completed" } } }) + "\n")
}
