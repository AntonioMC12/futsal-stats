-- Only settings and markers. Media stays on the recording device.
create table public.match_video (
  match_id uuid not null references public.matches(id) on delete cascade,
  id uuid not null,
  updated_ms bigint not null,
  metadata jsonb not null check (octet_length(metadata::text) < 8192
    and metadata->>'kind' in ('clip','setup')),
  primary key (match_id,id)
);
alter table public.match_video enable row level security;
revoke all on public.match_video from public, anon, authenticated;
grant select,insert,update on public.match_video to authenticated;
create policy video_read on public.match_video for select to authenticated using (
 exists(select 1 from public.matches m where m.id=match_id and private.can_access_team(m.team_id))
);
create policy video_insert on public.match_video for insert to authenticated with check (
 exists(select 1 from public.matches m where m.id=match_id and private.can_access_team(m.team_id,true))
);
create policy video_update on public.match_video for update to authenticated using (
 exists(select 1 from public.matches m where m.id=match_id and private.can_access_team(m.team_id,true))
);
-- A stale offline device must not resurrect a deleted marker.
create function private.keep_latest_video() returns trigger language plpgsql set search_path='' as $$
begin
 if old.metadata->>'deleted'='true' or (old.updated_ms > new.updated_ms and new.metadata->>'deleted' is distinct from 'true') then
   return old;
 end if;
 return new;
end $$;
create trigger keep_latest_video before update on public.match_video
for each row execute function private.keep_latest_video();
