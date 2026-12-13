import { assertEquals } from "jsr:@std/assert@1";
import { PGlite } from "npm:@electric-sql/pglite@0.3.14";
import { NOTIFICATION_SCHEMA } from "./fixtures.ts";

// Chat mentions: the trigger that turns `mentions` into a notification for the
// people named, and for nobody else.
const FUNNEL = new URL(
  "../migrations/20270103000000_notifications_for_all_activity.sql",
  import.meta.url,
);
const CHAT = new URL(
  "../migrations/20270104000000_chat_mentions_and_commands.sql",
  import.meta.url,
);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const WORKSPACE = id(1);
const AUTHOR = id(101);
const MENTIONED = id(102);
const BYSTANDER = id(103);
const STRANGER = id(104);

const SCHEMA = NOTIFICATION_SCHEMA;

Deno.test("@mentions reach the people named, and only them", async (t) => {
  const db = new PGlite();
  try {
    await db.exec(SCHEMA);
    await db.exec(await Deno.readTextFile(FUNNEL));
    await db.exec(await Deno.readTextFile(CHAT));

    await db.query("insert into public.workspaces values ($1, 'Harare')", [WORKSPACE]);
    for (const [userId, name] of [
      [AUTHOR, "Tariro Moyo"],
      [MENTIONED, "Blessing Ncube"],
      [BYSTANDER, "Rudo Chuma"],
      [STRANGER, "Outside Person"],
    ] as const) {
      await db.query("insert into public.profiles (id, full_name, email) values ($1, $2, $3)", [
        userId,
        name,
        `${userId.slice(-3)}@example.com`,
      ]);
    }
    for (const [member, userId] of [
      [id(201), AUTHOR],
      [id(202), MENTIONED],
      [id(203), BYSTANDER],
    ] as const) {
      await db.query(
        "insert into public.workspace_members (id, workspace_id, user_id, role, status) values ($1, $2, $3, 'technician', 'active')",
        [member, WORKSPACE, userId],
      );
    }
    await db.exec("delete from public.notifications; delete from audit.activity_log;");

    const send = async (content: string, mentions: string[]) => {
      await db.query(
        "insert into public.chat_messages (workspace_id, user_id, content, mentions) values ($1, $2, $3, $4::uuid[])",
        [WORKSPACE, AUTHOR, content, mentions],
      );
    };

    await t.step("a mention notifies the person named and nobody else", async () => {
      await db.exec("set test.uid = ''");
      await send("please call the client @blessing", [MENTIONED]);
      const { rows } = await db.query<
        { user_id: string; title: string; body: string; metadata: Record<string, unknown>; actor_id: string | null }
      >("select user_id, title, body, metadata, actor_id from public.notifications");
      assertEquals(rows.length, 1);
      assertEquals(rows[0]!.user_id, MENTIONED);
      assertEquals(rows[0]!.title, "Tariro Moyo mentioned you");
      assertEquals(rows[0]!.body, "please call the client @blessing");
      assertEquals(rows[0]!.metadata.type, "chat_mention");
      assertEquals(rows[0]!.metadata.view, "teamChat");
      assertEquals(rows[0]!.actor_id, null);
    });

    await t.step("chat is not written to the audit log", async () => {
      const { rows } = await db.query<{ n: number }>("select count(*)::int as n from audit.activity_log");
      assertEquals(rows[0]!.n, 0, "the message row is its own record");
    });

    await t.step("the author mentioning themselves is not an event", async () => {
      await db.exec("delete from public.notifications");
      await db.exec("set test.uid = '" + AUTHOR + "'");
      await send("note to self @tariro", [AUTHOR]);
      const { rows } = await db.query<{ n: number }>("select count(*)::int as n from public.notifications");
      assertEquals(rows[0]!.n, 0);
    });

    await t.step("mentioning somebody outside the workspace notifies nobody", async () => {
      await db.exec("delete from public.notifications");
      await db.exec("set test.uid = ''");
      await send("hello @stranger", [STRANGER]);
      const { rows } = await db.query<{ n: number }>("select count(*)::int as n from public.notifications");
      assertEquals(rows[0]!.n, 0);
    });

    await t.step("a plain message notifies nobody, and a long one is previewed", async () => {
      await db.exec("delete from public.notifications");
      await send("just talking", []);
      const quiet = await db.query<{ n: number }>(
        "select count(*)::int as n from public.notifications",
      );
      assertEquals(quiet.rows[0]!.n, 0);

      const long = `${"line\n".repeat(60)}@rudo`;
      await send(long, [BYSTANDER]);
      const preview = await db.query<{ body: string }>("select body from public.notifications");
      assertEquals(preview.rows.length, 1);
      assertEquals(preview.rows[0]!.body.length, 160);
      assertEquals(preview.rows[0]!.body.includes("\n"), false, "the preview is one line");
    });

    await t.step("several people can be mentioned in one message", async () => {
      await db.exec("delete from public.notifications");
      await send("@blessing @rudo stand by", [MENTIONED, BYSTANDER]);
      const { rows } = await db.query<{ user_id: string }>(
        "select user_id from public.notifications order by user_id",
      );
      assertEquals(rows.map((row) => row.user_id), [MENTIONED, BYSTANDER]);
    });

    await t.step("the new columns accept the kinds the composer sends", async () => {
      await db.query(
        "insert into public.chat_messages (workspace_id, user_id, content, kind) values ($1, $2, 'on site', 'me')",
        [WORKSPACE, AUTHOR],
      );
      let failed = false;
      try {
        await db.query(
          "insert into public.chat_messages (workspace_id, user_id, content, kind) values ($1, $2, 'nope', 'shouting')",
          [WORKSPACE, AUTHOR],
        );
      } catch {
        failed = true;
      }
      assertEquals(failed, true, "the kind check refuses anything else");
    });

    await t.step("a reply survives as a real reference, and is cleared with its message", async () => {
      const { rows: inserted } = await db.query<{ id: string }>(
        "insert into public.chat_messages (workspace_id, user_id, content) values ($1, $2, 'the original') returning id",
        [WORKSPACE, AUTHOR],
      );
      const original = inserted[0]!.id;
      const { rows: replies } = await db.query<{ id: string }>(
        "insert into public.chat_messages (workspace_id, user_id, content, reply_to_id) values ($1, $2, 'answering that', $3) returning id",
        [WORKSPACE, MENTIONED, original],
      );
      assertEquals(replies.length, 1);

      await db.query("delete from public.chat_messages where id = $1", [original]);
      const { rows: after } = await db.query<{ reply_to_id: string | null }>(
        "select reply_to_id from public.chat_messages where id = $1",
        [replies[0]!.id],
      );
      assertEquals(after[0]!.reply_to_id, null, "the reply is kept, its dangling reference is not");
    });
  } finally {
    await db.close();
  }
});
