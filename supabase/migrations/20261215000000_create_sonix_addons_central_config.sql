-- Central configuration table for SONIX ADDONS (sole source of truth for client apps).
-- Managed strictly through admin-api and read by sonix-device-api using service_role.
-- Completely isolated from legacy per-device M3U sources (device_audio_sources).

create table if not exists public.sonix_addon_settings (
  id text primary key default 'sonix_addons'
    check (id = 'sonix_addons'),
  manifest_url text
    check (
      manifest_url is null or (
        length(btrim(manifest_url)) between 10 and 2048
        and manifest_url ~* '^https?://'
      )
    ),
  is_enabled boolean not null default true,
  is_cleared boolean not null default false,
  channel_order jsonb not null default '[]'::jsonb
    check (jsonb_typeof(channel_order) = 'array' and jsonb_array_length(channel_order) <= 250),
  revision bigint not null default 1
    check (revision >= 1),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  constraint sonix_addon_settings_cleared_consistency check (
    (not is_cleared) or (not is_enabled and manifest_url is null)
  ),
  constraint sonix_addon_settings_enabled_requires_url check (
    (not is_enabled) or (not is_cleared and manifest_url is not null and length(btrim(manifest_url)) > 0)
  )
);

create or replace function public.bump_sonix_addon_settings_revision()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.revision := old.revision + 1;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_sonix_addon_settings_revision on public.sonix_addon_settings;
create trigger trg_sonix_addon_settings_revision
  before update on public.sonix_addon_settings
  for each row
  execute function public.bump_sonix_addon_settings_revision();

insert into public.sonix_addon_settings (
  id,
  manifest_url,
  is_enabled,
  is_cleared,
  channel_order,
  revision
)
values (
  'sonix_addons',
  'https://sonix-addons-docker.baby-beamup.club/manifest.json',
  true,
  false,
  '[]'::jsonb,
  1
)
on conflict (id) do nothing;

alter table public.sonix_addon_settings enable row level security;
revoke all on table public.sonix_addon_settings from anon, authenticated;
grant all on table public.sonix_addon_settings to service_role;

comment on table public.sonix_addon_settings is
  'Central configuration for SONIX ADDONS (Manifest URL, enabled/cleared flags, beIN SPORTS & ALWAN audio addon channel ordering, and monotonic revision). Access only via Edge Functions.';
