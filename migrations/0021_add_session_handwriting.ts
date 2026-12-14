import { Kysely } from "kysely";
import { addIdColumn, isPostgres } from "./_helpers";

export async function up(kysely: Kysely<unknown>) {
  await addIdColumn(kysely, kysely.schema.createTable("session_pages"))
    .addColumn("sessionId", "integer", (col) => col.notNull().references("sessions.id"))
    .addColumn("position", "integer", (col) => col.notNull())
    .addColumn("strokes", "text", (col) => col.notNull()) // JSON: Stroke[]
    // JSON: base64 PNGs, one per written line in reading order; set when the session is ended
    .addColumn("lineImages", "text", (col) => col.defaultTo(null))
    .addColumn(
      "createdAt",
      "text",
      (col) => col.notNull().defaultTo(isPostgres(kysely) ? "now()" : "CURRENT_TIMESTAMP")
    )
    .execute();

  await kysely.schema
    .createIndex("session_pages_session_id_position")
    .on("session_pages")
    .columns(["sessionId", "position"])
    .unique()
    .execute();

  // SQLite only allows a single column per ALTER TABLE ADD COLUMN statement
  await kysely.schema
    .alterTable("sessions")
    .addColumn("transcription", "text", (col) => col.defaultTo(null))
    .execute();
  await kysely.schema
    .alterTable("sessions")
    .addColumn("transcriptionStatus", "text", (col) => col.defaultTo(null))
    .execute();
}

export async function down(kysely: Kysely<unknown>) {
  await kysely.schema.alterTable("sessions").dropColumn("transcriptionStatus").execute();
  await kysely.schema.alterTable("sessions").dropColumn("transcription").execute();
  await kysely.schema.dropTable("session_pages").execute();
}
