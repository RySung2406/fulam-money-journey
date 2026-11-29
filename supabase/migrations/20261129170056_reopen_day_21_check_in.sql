-- The regular November window has ended. Reopen only the final question.
create or replace function public.get_check_in_schedule()
returns table(day_number integer, is_open boolean)
language sql stable security invoker set search_path = '' as $$
  select d.day_number, d.day_number = 21
  from public.check_in_days d
  order by d.day_number;
$$;

comment on function public.get_check_in_schedule() is
  'Day 21 is open for make-up check-ins. Days 1 through 20 closed on 29 November 2026 at 00:00 Hong Kong time.';

create or replace function private.submit_check_in(p_day_number integer, p_student_confirmed boolean, p_choice text)
returns table (day_number integer, checked_in_at timestamptz, student_confirmed boolean, choice text)
language plpgsql volatile security definer set search_path = '' as $$
declare
  member_id uuid := auth.uid();
  existing_choice text;
begin
  if member_id is null or not private.is_verified_school_user() then
    raise exception 'check_in_auth_required' using errcode = '42501';
  end if;
  if p_student_confirmed is distinct from true then
    raise exception 'check_in_student_confirmation_required' using errcode = '42501';
  end if;
  if p_day_number is null or p_day_number < 1 or p_day_number > 21 then
    raise exception 'check_in_day_invalid' using errcode = '22023';
  end if;
  if p_choice is null or p_choice not in ('A', 'B', 'C') then
    raise exception 'check_in_choice_invalid' using errcode = '22023';
  end if;

  select c.choice into existing_choice
    from public.check_ins c
    where c.user_id = member_id and c.day_number = p_day_number;
  if found then
    if existing_choice is null then
      update public.check_ins c
        set choice = p_choice
        where c.user_id = member_id and c.day_number = p_day_number and c.choice is null;
    end if;
  else
    if not exists (
      select 1 from public.get_check_in_schedule() d
      where d.day_number = p_day_number and d.is_open
    ) then
      raise exception 'check_in_day_closed' using errcode = 'P0001';
    end if;

    insert into public.check_ins(user_id, day_number, checked_in_at, student_confirmed, choice)
      values (member_id, p_day_number, clock_timestamp(), true, p_choice)
      on conflict on constraint check_ins_pkey do nothing;
  end if;

  return query select c.day_number, c.checked_in_at, c.student_confirmed, c.choice
    from public.check_ins c
    where c.user_id = member_id and c.day_number = p_day_number;
end;
$$;
