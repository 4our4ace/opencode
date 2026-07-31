import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260731120000_session_goal_amendments",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`goal_amendment\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          \`session_id\` text NOT NULL,
          \`text\` text NOT NULL,
          \`time_created\` integer NOT NULL,
          CONSTRAINT \`fk_goal_amendment_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
        );
      `)
      yield* tx.run(`CREATE INDEX \`goal_amendment_session_id_id_idx\` ON \`goal_amendment\` (\`session_id\`,\`id\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
