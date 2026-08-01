import { expect, test } from "bun:test"
import path from "path"
import { CodexAppServer } from "../../src/codex/app-server"

test("initializes only the configured Codex app-server argv", async () => {
  const command = CodexAppServer.command({
    codex: {
      command: [
        process.execPath,
        path.join(import.meta.dir, "../fixture/codex-app-server.ts"),
        "--configured-app-server",
      ],
    },
  })
  if (!command) throw new Error("expected configured Codex command")
  const result = await CodexAppServer.initialize(command)

  expect(result).toEqual({ userAgent: "fake-codex", platformOs: "linux" })
})

test("probes initialize through the debug command", async () => {
  const fixture = path.join(import.meta.dir, "../fixture/codex-app-server.ts")
  const child = Bun.spawn(
    [process.execPath, "run", "--conditions=browser", "src/index.ts", "debug", "codex", "initialize"],
    {
      cwd: path.resolve(import.meta.dir, "../.."),
      env: {
        ...process.env,
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          codex: { command: [process.execPath, fixture, "--configured-app-server"] },
        }),
        OPENCODE_PURE: "1",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const [exitCode, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()])

  expect(exitCode).toBe(0)
  expect(JSON.parse(stdout)).toEqual({ userAgent: "fake-codex", platformOs: "linux" })
})

test("does not discover an unconfigured Codex command", () => {
  expect(CodexAppServer.command({})).toBeUndefined()
})

test("keeps thread requests on one configured Codex connection", async () => {
  const command = [
    process.execPath,
    path.join(import.meta.dir, "../fixture/codex-app-server.ts"),
    "--configured-app-server",
  ]
  const connection = await CodexAppServer.connect(command)

  try {
    expect(await connection.start({ model: "gpt-5.4", cwd: "/workspace" })).toBe("thr_fake")
    expect(await connection.resume("thr_fake")).toBe("thr_fake")
  } finally {
    await connection.close()
  }
})

test("manages a configured Codex thread goal", async () => {
  const command = [
    process.execPath,
    path.join(import.meta.dir, "../fixture/codex-app-server.ts"),
    "--configured-app-server",
  ]
  const connection = await CodexAppServer.connect(command)

  try {
    expect(await connection.goalGet("thr_fake")).toMatchObject({
      threadID: "thr_fake",
      objective: "Ship the native goal bridge",
      status: "active",
      tokenBudget: 40000,
    })
    expect(
      await connection.goalSet({
        threadID: "thr_fake",
        objective: "Ship it without creating user messages",
        status: "paused",
        tokenBudget: null,
      }),
    ).toMatchObject({ objective: "Ship it without creating user messages", status: "paused" })
    expect(await connection.goalClear("thr_fake")).toBeTrue()
  } finally {
    await connection.close()
  }
})

test("streams agent messages and completes a Codex turn", async () => {
  const command = [
    process.execPath,
    path.join(import.meta.dir, "../fixture/codex-app-server.ts"),
    "--configured-app-server",
  ]
  const events: CodexAppServer.TurnEvent[] = []
  const connection = await CodexAppServer.connect(command)

  try {
    await connection.turn({ threadID: "thr_fake", text: "Hello" }, async (event) => void events.push(event))
  } finally {
    await connection.close()
  }

  expect(events).toEqual([
    { type: "text", text: "Hi" },
    { type: "message", text: "Hi there" },
    { type: "completed", status: "completed" },
  ])
})

test("keeps a resumed thread connected for autonomous goal continuation", async () => {
  const command = [
    process.execPath,
    path.join(import.meta.dir, "../fixture/codex-app-server.ts"),
    "--configured-app-server",
  ]
  const events: CodexAppServer.TurnEvent[] = []
  let resolve = () => {}
  const completed = new Promise<void>((done) => (resolve = done))
  const connection = await CodexAppServer.connect(command, async (event) => {
    events.push(event)
    if (event.type === "completed") resolve()
  })

  await connection.resume("thr_fake")
  await completed
  await connection.close()
  expect(events).toEqual([
    { type: "started", turnID: "turn_goal" },
    { type: "text", text: "Goal" },
    { type: "message", text: "Goal continued" },
    { type: "completed", status: "completed" },
  ])
})

test("fails instead of falling back when connecting to an unconfigured Codex app-server", async () => {
  await expect(CodexAppServer.connect([])).rejects.toThrow("Codex app-server command is not configured")
})
