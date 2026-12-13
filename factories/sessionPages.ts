import { Factory } from "fishery";
import { Insertable, Selectable } from "kysely";
import { getDb } from "@/initialize";
import { Database } from "@/db";
import { sessionFactory } from "./sessions";

type SessionPageRow = Database["session_pages"];
type SessionPageBuild = Omit<Insertable<SessionPageRow>, "id" | "createdAt" | "sessionId"> & {
  sessionId?: number;
};
type SessionPageCreated = Selectable<SessionPageRow>;

// Defaults to a page with one short pen stroke and no rendered line images yet.
export const sessionPageFactory = Factory.define<SessionPageBuild, unknown, SessionPageCreated>(
  ({ sequence }) => ({
    position: sequence - 1,
    strokes: JSON.stringify([
      { tool: "pen", width: 2, points: [[0.1, 0.1, 0.5], [0.2, 0.15, 0.6]] },
    ]),
    lineImages: null,
  }),
).onCreate(async (attrs) => {
  let { sessionId } = attrs;
  if (sessionId === undefined) {
    const session = await sessionFactory.create();
    sessionId = session.id;
  }
  const db = getDb();
  return db
    .insertInto("session_pages")
    .values({ ...attrs, sessionId })
    .returningAll()
    .executeTakeFirstOrThrow();
});
