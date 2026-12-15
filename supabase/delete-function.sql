-- Let a student delete their own cloud backup (Settings → Delete my data).
-- Run in the Supabase SQL editor after schema.sql. Only the
-- Worker's secret key may call it, and the Worker passes only the signed-in
-- student's own one-way subject, so nobody can delete someone else's row.
-- Safe to run again.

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

-- Check: one row, anon_can_call = false, server_can_call = true.
select has_function_privilege('anon', 'public.ta_delete(text)', 'execute') as anon_can_call,
       has_function_privilege('service_role', 'public.ta_delete(text)', 'execute') as server_can_call;
