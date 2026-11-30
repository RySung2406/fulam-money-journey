-- The calendar and submission RPC both read the same make-up schedule.
update public.check_in_days
set is_open = true
where day_number between 1 and 21 and not is_open;

create or replace function public.get_check_in_schedule()
returns table(day_number integer, is_open boolean)
language sql stable security invoker set search_path = '' as $$
  select d.day_number, d.is_open
  from public.check_in_days d
  order by d.day_number;
$$;

comment on function public.get_check_in_schedule() is
  'Programme days 1 through 21 are open for make-up check-ins.';
