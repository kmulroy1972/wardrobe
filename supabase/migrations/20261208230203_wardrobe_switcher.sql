create table public.wardrobes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  display_name text not null check (length(btrim(display_name)) > 0),
  height text,
  sizes jsonb not null default '{}',
  fit_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id)
);
create unique index wardrobes_owner_name on public.wardrobes (user_id, lower(btrim(display_name)));
alter table public.wardrobes enable row level security;
revoke all on public.wardrobes from anon, authenticated;
grant select on public.wardrobes to authenticated;
grant update (display_name, height, sizes, fit_notes, updated_at) on public.wardrobes to authenticated;
create policy wardrobes_read_owned on public.wardrobes for select to authenticated
  using (user_id = (select auth.uid()));
create policy wardrobes_update_owned on public.wardrobes for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Null scope preserves the existing primary wardrobe and older app clients.
alter table public.garments add column wardrobe_id uuid;
alter table public.outfits add column wardrobe_id uuid;
alter table public.wishlist add column wardrobe_id uuid;
alter table public.garments alter column location drop not null;
alter table public.garments
  add constraint garments_wardrobe_owner_fkey foreign key (user_id, wardrobe_id) references public.wardrobes (user_id, id),
  add constraint garments_primary_location check (wardrobe_id is not null or location is not null);
alter table public.outfits
  add constraint outfits_wardrobe_owner_fkey foreign key (user_id, wardrobe_id) references public.wardrobes (user_id, id);
alter table public.wishlist
  add constraint wishlist_wardrobe_owner_fkey foreign key (user_id, wardrobe_id) references public.wardrobes (user_id, id);
create index garments_by_wardrobe on public.garments (user_id, wardrobe_id, created_at desc);
create index outfits_by_wardrobe on public.outfits (user_id, wardrobe_id, created_at desc);
create index wishlist_by_wardrobe on public.wishlist (user_id, wardrobe_id, created_at desc);

-- Cached clients predate scoped reads. Keep them on the primary wardrobe.
-- This is a compatibility gate. Existing owner policies still authorize access.
create function public.wardrobe_client_supports_scope()
returns boolean language sql stable set search_path = ''
as $$
  select coalesce(nullif(current_setting('request.headers', true), '')::jsonb ->> 'x-client-info', '') = 'wardrobe-web/switcher-v1';
$$;
revoke all on function public.wardrobe_client_supports_scope() from public;
grant execute on function public.wardrobe_client_supports_scope() to authenticated;
create policy garments_client_scope on public.garments as restrictive for all to authenticated
  using (wardrobe_id is null or (select public.wardrobe_client_supports_scope()))
  with check (wardrobe_id is null or (select public.wardrobe_client_supports_scope()));
create policy outfits_client_scope on public.outfits as restrictive for all to authenticated
  using (wardrobe_id is null or (select public.wardrobe_client_supports_scope()))
  with check (wardrobe_id is null or (select public.wardrobe_client_supports_scope()));
create policy wishlist_client_scope on public.wishlist as restrictive for all to authenticated
  using (wardrobe_id is null or (select public.wardrobe_client_supports_scope()))
  with check (wardrobe_id is null or (select public.wardrobe_client_supports_scope()));

create function public.keep_wardrobe_scope()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if new.wardrobe_id is distinct from old.wardrobe_id then
    raise exception 'A saved record must stay in its own wardrobe.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger garments_keep_scope before update of wardrobe_id on public.garments
  for each row execute function public.keep_wardrobe_scope();
create trigger outfits_keep_scope before update of wardrobe_id on public.outfits
  for each row execute function public.keep_wardrobe_scope();
create trigger wishlist_keep_scope before update of wardrobe_id on public.wishlist
  for each row execute function public.keep_wardrobe_scope();

create function public.check_outfit_wardrobe()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.outfits o join public.garments g on g.id = new.garment_id
    where o.id = new.outfit_id
      and g.user_id = o.user_id
      and g.wardrobe_id is not distinct from o.wardrobe_id
  ) then
    raise exception 'Outfits and garments must belong to the same wardrobe.' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger outfit_items_check_wardrobe before insert or update of outfit_id, garment_id on public.outfit_items
  for each row execute function public.check_outfit_wardrobe();

insert into storage.buckets (id, name, public)
values ('wardrobe-photos', 'wardrobe-photos', false);

create policy wardrobe_photos_owned on storage.objects for all to authenticated
  using (
    bucket_id = 'wardrobe-photos' and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.wardrobes w
      where w.id::text = (storage.foldername(name))[2] and w.user_id = (select auth.uid())
    )
  )
  with check (
    bucket_id = 'wardrobe-photos' and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.wardrobes w
      where w.id::text = (storage.foldername(name))[2] and w.user_id = (select auth.uid())
    )
  );

create function public.scoped_garment_photos_match(
  owner_id uuid, scope_id uuid, garment_id uuid, cover text, gallery text[]
)
returns boolean language sql immutable set search_path = ''
as $$
  select not exists (
    select 1
    from unnest(array_append(gallery, cover)) as photos(ref)
    where ref is not null and not starts_with(
      ref, 'wardrobe-photo:' || owner_id || '/' || scope_id || '/' || garment_id || '/'
    )
  );
$$;
alter table public.garments add constraint garments_scoped_photos
  check (wardrobe_id is null or public.scoped_garment_photos_match(user_id, wardrobe_id, id, photo_url, photos));
