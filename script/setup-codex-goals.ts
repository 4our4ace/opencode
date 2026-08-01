#!/usr/bin/env bun

import path from "node:path"

const args = process.argv.slice(2)
const usage = "Usage: bun run setup:codex-goals [--no-login]"

if (args.includes("--help") || args.includes("-h")) {
  console.log(usage)
  process.exit(0)
}

const unknown = args.find((arg) => arg !== "--no-login")
if (unknown) {
  console.error(`Unknown option: ${unknown}`)
  console.error(usage)
  process.exit(1)
}

const root = path.resolve(import.meta.dir, "..")
const codexDir = process.env.CODEX_FORK_DIR
  ? path.resolve(process.env.CODEX_FORK_DIR)
  : path.resolve(root, "..", "codex")
const codexWorkspace = path.join(codexDir, "codex-rs")
const codexDirExists = (
  await Array.fromAsync(new Bun.Glob("*").scan({ cwd: path.dirname(codexDir), onlyFiles: false }))
).includes(path.basename(codexDir))
const cargoFallback = process.env.HOME ? path.join(process.env.HOME, ".cargo", "bin", "cargo") : undefined
const cargo =
  Bun.which("cargo") ?? (cargoFallback && (await Bun.file(cargoFallback).exists()) ? cargoFallback : undefined)
if (!cargo) {
  console.error("Cargo is required. Install the Rust toolchain, or add cargo to PATH (or ~/.cargo/bin/cargo).")
  process.exit(1)
}

if (!(await Bun.file(path.join(codexWorkspace, "Cargo.toml")).exists())) {
  if (codexDirExists) {
    console.error(`CODEX_FORK_DIR is not a Codex checkout with codex-rs: ${codexDir}`)
    process.exit(1)
  }

  console.log(`Cloning Codex perpetual-goals fork into ${codexDir}...`)
  await run(["git", "clone", "--branch", "perpetual-goals", "https://github.com/4our4ace/codex.git", codexDir])
}

console.log("Building Codex CLI and app server...")
await run(
  [cargo, "build", "-p", "codex-cli", "--bin", "codex", "-p", "codex-app-server", "--bin", "codex-app-server"],
  codexWorkspace,
)

const codexBin = path.join(codexWorkspace, "target", "debug", "codex")
const appServer = path.join(codexWorkspace, "target", "debug", "codex-app-server")
if (!(await Bun.file(codexBin).exists()) || !(await Bun.file(appServer).exists())) {
  console.error("Codex build completed without the expected codex and codex-app-server binaries.")
  process.exit(1)
}

const configPath = path.join(root, "opencode.json")
const configFile = Bun.file(configPath)
const config = (await configFile.exists()) ? await configFile.json() : {}
if (!config || typeof config !== "object" || Array.isArray(config)) {
  console.error(`Expected ${configPath} to contain a JSON object.`)
  process.exit(1)
}

const currentCodex = (config as Record<string, unknown>).codex
if (currentCodex !== undefined && (!currentCodex || typeof currentCodex !== "object" || Array.isArray(currentCodex))) {
  console.error(`Expected ${configPath} codex field to contain a JSON object.`)
  process.exit(1)
}

await Bun.write(
  configPath,
  `${JSON.stringify({ ...config, codex: { ...currentCodex, command: [appServer] } }, null, 2)}\n`,
)
console.log(`Configured ${configPath} to use ${appServer}`)

if (!args.includes("--no-login")) {
  console.log("Starting Codex login...")
  await run([codexBin, "login"], undefined, true)
}

console.log("Setup complete. Start OpenCode with: bun run dev")

async function run(command: string[], cwd?: string, interactive = false) {
  const child = Bun.spawn(command, {
    cwd,
    stdin: interactive ? "inherit" : undefined,
    stdout: "inherit",
    stderr: "inherit",
  })
  const code = await child.exited
  if (code === 0) return
  process.exit(code)
}
