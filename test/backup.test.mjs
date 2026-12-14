import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const sql = (name) => readFileSync(new URL("../supabase/" + name + ".sql", import.meta.url), "utf8");
const installers = ["schema", "notes", "delete-function"];

test("all standalone setup scripts install the same complete deletion function", () => {
  const functions = installers.map((name) => sql(name).match(/create or replace function public\.ta_delete[\s\S]*?grant execute on function public\.ta_delete\(text\) to service_role;/i)?.[0]);
  assert.ok(functions[0]);
  assert.equal(new Set(functions).size, 1);
});

// An isolated temporary cluster, Unix socket only. Never use a configured
// database URL, Supabase connection, existing cluster or real student row.
const bin = spawnSync("pg_config", ["--bindir"], { encoding: "utf8" }).stdout?.trim();
const installed = process.platform === "linux" && process.getuid() !== 0 && bin &&
  ["initdb", "pg_ctl", "psql"].every((name) => existsSync(join(bin, name)));

test("fresh and repeated SQL installs keep backups private and delete only one student's data", {
  skip: installed ? false : "requires local PostgreSQL server binaries and an unprivileged Linux user",
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "ta-db-"));
  const data = join(dir, "data");
  const run = (name, args, input) => execFileSync(join(bin, name), args, {
    env: { PATH: process.env.PATH, LC_ALL: "C" }, encoding: "utf8", timeout: 30000, input,
  });
  let running = false;
  try {
    run("initdb", ["-D", data, "-U", "test_admin", "-E", "UTF8", "--auth-local=trust", "--auth-host=reject"]);
    run("pg_ctl", ["-D", data, "-l", join(dir, "server.log"), "-o", "-F -c listen_addresses='' -k '" + dir.replaceAll("'", "'\\''") + "'", "-w", "start"]);
    running = true;
    const query = (input) => run("psql", ["-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-w", "-h", dir, "-U", "test_admin", "-d", "postgres"], input).trim();
    query("create role anon; create role authenticated; create role service_role;");
    query(sql("schema"));
    assert.equal(query("select public.ta_delete('1111111111111111')"), "f");
    query(sql("notes"));
    query(sql("lock-functions"));
    for (const installer of installers) {
      query(sql(installer));
      assert.equal(query(`
        select count(*) from pg_proc where proname in ('ta_load','ta_save','ta_delete','ta_notes_load','ta_notes_save')
          and not has_function_privilege('anon',oid,'EXECUTE')
          and not has_function_privilege('authenticated',oid,'EXECUTE')
          and has_function_privilege('service_role',oid,'EXECUTE');
        select count(*) from pg_class where relname in ('teachassist_student_data','teachassist_notes','teachassist_notebooks')
          and relrowsecurity and not has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE')
          and not has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE');
      `), "5\n3");
      query(`
        set role service_role;
        select public.ta_save('1111111111111111', p_marks => '[{"currentMark":81}]');
        select public.ta_save('2222222222222222', p_marks => '[{"currentMark":90}]');
        select public.ta_notes_save('1111111111111111', '[{"id":"note-1111","body":"study"}]', '[{"id":"math"}]');
        select public.ta_notes_save('3333333333333333', '[{"id":"cal-3333","notebook":"ta-calendar","deleted":true,"title":"private","tags":["unit"],"body":"details","course":"math"}]');
      `);
      assert.equal(query(`
        select count(*) from public.teachassist_notes where id = 'cal-3333' and deleted
          and notebook = 'ta-calendar' and title = '' and body = '' and course = '' and tags = '[]'::jsonb;
      `), "1");
      assert.equal(query(`
        set role service_role;
        select public.ta_load('1111111111111111')->'marks'->0->>'currentMark';
        select public.ta_delete('1111111111111111');
        select public.ta_delete('1111111111111111');
        select public.ta_delete('3333333333333333');
        select public.ta_load('2222222222222222')->'marks'->0->>'currentMark';
        reset role;
        select count(*) from public.teachassist_student_data;
        select count(*) from public.teachassist_notes;
        select count(*) from public.teachassist_notebooks;
      `), "81\nt\nf\nt\n90\n1\n0\n0", installer);
    }
  } finally {
    if (running) run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  }
});
