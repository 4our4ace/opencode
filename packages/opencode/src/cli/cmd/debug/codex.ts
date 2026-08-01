import { EOL } from "os"
import { Effect } from "effect"
import { effectCmd, fail } from "../../effect-cmd"
import { cmd } from "../cmd"

export const CodexCommand = cmd({
  command: "codex",
  describe: "Codex app-server debugging utilities",
  builder: (yargs) => yargs.command(InitializeCommand).demandCommand(),
  async handler() {},
})

const InitializeCommand = effectCmd({
  command: "initialize",
  describe: "start the configured Codex app-server and probe initialize",
  handler: Effect.fn("Cli.debug.codex.initialize")(function* () {
    const { CodexAppServer } = yield* Effect.promise(() => import("@/codex/app-server"))
    const { Config } = yield* Effect.promise(() => import("@/config/config"))
    const config = yield* Config.Service.use((cfg) => cfg.get())
    const command = CodexAppServer.command(config)
    if (!command) return yield* fail("Codex app-server command is not configured")
    const result = yield* Effect.tryPromise({
      try: () => CodexAppServer.initialize(command),
      catch: (error) => new Error(error instanceof Error ? error.message : String(error)),
    }).pipe(Effect.catch((error) => fail(error.message)))
    process.stdout.write(JSON.stringify(result, null, 2) + EOL)
  }),
})
