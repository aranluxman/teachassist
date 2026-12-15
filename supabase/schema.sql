-- TeachAssist cloud saving (dreams, goals, last-known marks).
-- Already applied to the Supabase project; kept here so it can be re-created.
-- Students are identified only by a one-way 16-hex subject (HMAC of the student
-- number made inside the Worker). The table is locked: all access goes through
-- ta_load / ta_save, which accept only that subject and only the server's
-- secret key may call.

create table if not exists public.teachassist_student_data (
  subject text primary key check (subject ~ '^[a-f0-9]{16}$'),
  dreams jsonb not null default '{}'::jsonb,
  goals jsonb not null default '[]'::jsonb,
  marks jsonb not null default '[]'::jsonb,
  marks_at timestamptz,
  updated_at timestamptz not null default now()
);
alter table public.teachassist_student_data enable row level security;
revoke all on public.teachassist_student_data from public, anon, authenticated;

create or replace function public.ta_load(p_subject text) returns jsonb
language sql security definer set search_path = '' as $$
  select to_jsonb(t) - 'subject' from public.teachassist_student_data t
  where p_subject ~ '^[a-f0-9]{16}$' and t.subject = p_subject
$$;

create or replace function public.ta_save(
  p_subject text, p_dreams jsonb default null, p_goals jsonb default null,
  p_marks jsonb default null, p_marks_at timestamptz default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_subject !~ '^[a-f0-9]{16}$' then raise exception 'invalid subject'; end if;
  if p_marks is not null and length(p_marks::text) > 300000 then raise exception 'marks too large'; end if;
  insert into public.teachassist_student_data as t (subject, dreams, goals, marks, marks_at, updated_at)
  values (p_subject, coalesce(p_dreams, '{}'::jsonb), coalesce(p_goals, '[]'::jsonb), coalesce(p_marks, '[]'::jsonb), p_marks_at, now())
  on conflict (subject) do update set
    dreams = coalesce(p_dreams, t.dreams), goals = coalesce(p_goals, t.goals),
    marks = coalesce(p_marks, t.marks), marks_at = coalesce(p_marks_at, t.marks_at), updated_at = now();
end; $$;

revoke all on function public.ta_load(text) from public;
revoke all on function public.ta_save(text, jsonb, jsonb, jsonb, timestamptz) from public;
-- Only the Worker's secret (service_role) key may call these; see lock-functions.sql.
revoke all on function public.ta_load(text) from anon, authenticated;
revoke all on function public.ta_save(text, jsonb, jsonb, jsonb, timestamptz) from anon, authenticated;
grant execute on function public.ta_load(text) to service_role;
grant execute on function public.ta_save(text, jsonb, jsonb, jsonb, timestamptz) to service_role;

-- Delete one student's backup (Settings → Delete my data); see delete-function.sql.
create or replace function public.ta_delete(p_subject text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  removed boolean := false;
begin
  if p_subject is null or p_subject !~ '^[a-f0-9]{16}$' then return false; end if;
  delete from public.teachassist_student_data where subject = p_subject;
  removed := found;
  -- Notes may be installed before or after this script. Calendar events use
  -- the same notes table. Always remove them, even with no marks row.
  if to_regclass('public.teachassist_notes') is not null then
    delete from public.teachassist_notes where subject = p_subject;
    removed := found or removed;
  end if;
  if to_regclass('public.teachassist_notebooks') is not null then
    delete from public.teachassist_notebooks where subject = p_subject;
    removed := found or removed;
  end if;
  return removed;
end;
$$;
revoke all on function public.ta_delete(text) from public, anon, authenticated;
grant execute on function public.ta_delete(text) to service_role;
