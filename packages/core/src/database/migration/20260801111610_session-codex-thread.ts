import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260801111610_session-codex-thread",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`session_codex_thread\` (
          \`session_id\` text PRIMARY KEY,
          \`thread_id\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          CONSTRAINT \`fk_session_codex_thread_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(
        `CREATE UNIQUE INDEX \`session_codex_thread_thread_idx\` ON \`session_codex_thread\` (\`thread_id\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
