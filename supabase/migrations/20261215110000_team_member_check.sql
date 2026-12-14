-- Lets the account page show the team dashboard link to team members only.
-- Returns true or false for the signed-in account's own email and nothing else:
-- no list of members and no figures. The data itself stays behind team_dashboard().
create function public.am_i_team_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select dashboard_private.is_team_member();
$$;

revoke all on function public.am_i_team_member() from public, anon;
grant execute on function public.am_i_team_member() to authenticated;
