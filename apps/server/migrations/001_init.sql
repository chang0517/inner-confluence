-- Inner Confluence 초기 스키마
create extension if not exists pg_trgm;
create extension if not exists pgcrypto;

-- 사용자/그룹 ---------------------------------------------------------------
create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  display_name  text not null,
  password_hash text,
  is_admin      boolean not null default false,
  is_active     boolean not null default true,
  avatar_url    text,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz
);
create unique index users_email_uq on users (lower(email));

create table groups (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  description text,
  created_at timestamptz not null default now()
);
create unique index groups_name_uq on groups (lower(name));

create table group_members (
  group_id uuid not null references groups(id) on delete cascade,
  user_id  uuid not null references users(id) on delete cascade,
  primary key (group_id, user_id)
);
create index group_members_user_idx on group_members(user_id);

create table sessions (
  token_hash text primary key,
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ip         text,
  user_agent text
);
create index sessions_user_idx on sessions(user_id);

create table api_tokens (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users(id) on delete cascade,
  name         text not null,
  token_hash   text not null unique,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz,
  last_used_at timestamptz
);

-- 공간 ---------------------------------------------------------------------
create table spaces (
  id          uuid primary key default gen_random_uuid(),
  key         text not null,
  name        text not null,
  description text not null default '',
  homepage_id uuid,
  is_personal boolean not null default false,
  archived    boolean not null default false,
  created_by  uuid references users(id),
  created_at  timestamptz not null default now()
);
create unique index spaces_key_uq on spaces (upper(key));

-- role: viewer(1) < commenter(2) < editor(3) < admin(4)
create table space_permissions (
  id             uuid primary key default gen_random_uuid(),
  space_id       uuid not null references spaces(id) on delete cascade,
  principal_type text not null check (principal_type in ('user', 'group', 'all_users', 'anonymous')),
  principal_id   uuid,
  role           text not null check (role in ('viewer', 'commenter', 'editor', 'admin'))
);
create unique index space_permissions_uq on space_permissions (space_id, principal_type, coalesce(principal_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- 페이지 / 형상관리 ---------------------------------------------------------
create table pages (
  id              uuid primary key default gen_random_uuid(),
  space_id        uuid not null references spaces(id) on delete cascade,
  parent_id       uuid references pages(id) on delete set null,
  title           text not null,
  body            text not null default '',
  body_text       text not null default '',
  position        integer not null default 0,
  current_version integer not null default 1,
  status          text not null default 'current' check (status in ('current', 'trashed')),
  created_by      uuid references users(id),
  created_at      timestamptz not null default now(),
  updated_by      uuid references users(id),
  updated_at      timestamptz not null default now(),
  trashed_at      timestamptz,
  trashed_by      uuid references users(id)
);
create unique index pages_title_uq on pages (space_id, lower(title)) where status = 'current';
create index pages_parent_idx on pages (parent_id, position);
create index pages_space_idx on pages (space_id, status);
create index pages_updated_idx on pages (updated_at desc);
create index pages_title_trgm on pages using gin (title gin_trgm_ops);
create index pages_text_trgm on pages using gin (body_text gin_trgm_ops);

alter table spaces add constraint spaces_homepage_fk foreign key (homepage_id) references pages(id) on delete set null;

-- 모든 저장은 불변 버전으로 남는다. pages.body 는 최신 버전의 캐시이다.
create table page_versions (
  page_id     uuid not null references pages(id) on delete cascade,
  version     integer not null,
  title       text not null,
  body        text not null,
  parent_id   uuid,
  message     text not null default '',
  minor_edit  boolean not null default false,
  author_id   uuid references users(id),
  created_at  timestamptz not null default now(),
  -- restore 등 다른 버전에서 파생된 경우
  restored_from integer,
  primary key (page_id, version)
);

-- 사용자별 자동 저장 초안
create table page_drafts (
  page_id      uuid references pages(id) on delete cascade,
  space_id     uuid not null references spaces(id) on delete cascade,
  user_id      uuid not null references users(id) on delete cascade,
  id           uuid primary key default gen_random_uuid(),
  parent_id    uuid,
  title        text not null default '',
  body         text not null default '',
  base_version integer,
  updated_at   timestamptz not null default now()
);
create unique index page_drafts_uq on page_drafts (page_id, user_id) where page_id is not null;

create table page_restrictions (
  id             uuid primary key default gen_random_uuid(),
  page_id        uuid not null references pages(id) on delete cascade,
  kind           text not null check (kind in ('view', 'edit')),
  principal_type text not null check (principal_type in ('user', 'group')),
  principal_id   uuid not null,
  unique (page_id, kind, principal_type, principal_id)
);

create table page_links (
  from_page_id uuid not null references pages(id) on delete cascade,
  to_page_id   uuid not null references pages(id) on delete cascade,
  primary key (from_page_id, to_page_id)
);
create index page_links_to_idx on page_links(to_page_id);

create table labels (
  page_id uuid not null references pages(id) on delete cascade,
  name    text not null,
  primary key (page_id, name)
);
create index labels_name_idx on labels(name);

create table comments (
  id          uuid primary key default gen_random_uuid(),
  page_id     uuid not null references pages(id) on delete cascade,
  parent_id   uuid references comments(id) on delete cascade,
  body        text not null,
  author_id   uuid references users(id),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- 인라인 댓글: 본문에서 선택한 텍스트
  inline_text text,
  resolved    boolean not null default false,
  deleted     boolean not null default false
);
create index comments_page_idx on comments(page_id, created_at);

create table attachments (
  id              uuid primary key default gen_random_uuid(),
  page_id         uuid not null references pages(id) on delete cascade,
  file_name       text not null,
  media_type      text not null,
  size            bigint not null,
  current_version integer not null default 1,
  created_by      uuid references users(id),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted         boolean not null default false
);
create unique index attachments_name_uq on attachments(page_id, lower(file_name)) where not deleted;

create table attachment_versions (
  attachment_id uuid not null references attachments(id) on delete cascade,
  version       integer not null,
  storage_key   text not null,
  size          bigint not null,
  sha256        text not null,
  media_type    text not null,
  comment       text not null default '',
  author_id     uuid references users(id),
  created_at    timestamptz not null default now(),
  primary key (attachment_id, version)
);

create table watches (
  user_id  uuid not null references users(id) on delete cascade,
  page_id  uuid references pages(id) on delete cascade,
  space_id uuid references spaces(id) on delete cascade,
  check ((page_id is null) <> (space_id is null))
);
create unique index watches_uq on watches(user_id, coalesce(page_id, space_id));

create table favorites (
  user_id uuid not null references users(id) on delete cascade,
  page_id uuid not null references pages(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, page_id)
);

create table notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  title      text not null,
  body       text,
  link       text,
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index notifications_user_idx on notifications(user_id, created_at desc);

create table templates (
  id          uuid primary key default gen_random_uuid(),
  space_id    uuid references spaces(id) on delete cascade,
  name        text not null,
  description text not null default '',
  body        text not null,
  created_by  uuid references users(id),
  created_at  timestamptz not null default now()
);

create table audit_log (
  id          bigserial primary key,
  actor_id    uuid,
  action      text not null,
  target_type text,
  target_id   text,
  details     jsonb not null default '{}',
  ip          text,
  created_at  timestamptz not null default now()
);
create index audit_log_created_idx on audit_log(created_at desc);
create index audit_log_target_idx on audit_log(target_type, target_id);

-- 플러그인 ------------------------------------------------------------------
create table plugin_settings (
  plugin_id text primary key,
  enabled   boolean not null default true,
  config    jsonb not null default '{}'
);

create table plugin_kv (
  plugin_id text not null,
  key       text not null,
  value     jsonb not null,
  primary key (plugin_id, key)
);

-- 이관 -----------------------------------------------------------------------
-- 원본 시스템 ID → 신규 ID 매핑. 재실행 시 멱등성, 링크 재작성, 구 URL 리다이렉트에 사용.
create table legacy_map (
  source    text not null,
  entity    text not null,
  legacy_id text not null,
  new_id    text not null,
  extra     jsonb not null default '{}',
  created_at timestamptz not null default now(),
  primary key (source, entity, legacy_id)
);
create index legacy_map_new_idx on legacy_map(entity, new_id);

-- 권한 함수 ------------------------------------------------------------------
create or replace function ic_role_rank(role text) returns integer language sql immutable as $$
  select case role when 'viewer' then 1 when 'commenter' then 2 when 'editor' then 3 when 'admin' then 4 else 0 end
$$;

-- 사용자의 공간 역할 등급 (0 = 접근 불가)
create or replace function ic_space_rank(p_space uuid, p_user uuid) returns integer language sql stable as $$
  select coalesce(max(ic_role_rank(sp.role)), 0)
  from space_permissions sp
  where sp.space_id = p_space
    and (
      sp.principal_type = 'anonymous'
      or (p_user is not null and sp.principal_type = 'all_users')
      or (p_user is not null and sp.principal_type = 'user' and sp.principal_id = p_user)
      or (p_user is not null and sp.principal_type = 'group' and sp.principal_id in (select group_id from group_members where user_id = p_user))
    )
$$;

-- 페이지 보기 제한 검사: 자신과 모든 상위 페이지의 view 제한을 만족해야 한다 (Confluence 상속 규칙).
create or replace function ic_page_visible(p_page uuid, p_user uuid) returns boolean language sql stable as $$
  with recursive chain as (
    select id, parent_id, 0 as depth from pages where id = p_page
    union all
    select p.id, p.parent_id, c.depth + 1 from pages p join chain c on p.id = c.parent_id where c.depth < 50
  )
  select not exists (
    select 1 from chain c
    where exists (select 1 from page_restrictions r where r.page_id = c.id and r.kind = 'view')
      and not exists (
        select 1 from page_restrictions r
        where r.page_id = c.id and r.kind = 'view'
          and p_user is not null
          and ((r.principal_type = 'user' and r.principal_id = p_user)
            or (r.principal_type = 'group' and r.principal_id in (select group_id from group_members where user_id = p_user)))
      )
  )
$$;

create or replace function ic_page_editable(p_page uuid, p_user uuid) returns boolean language sql stable as $$
  select p_user is not null and (
    not exists (select 1 from page_restrictions r where r.page_id = p_page and r.kind = 'edit')
    or exists (
      select 1 from page_restrictions r
      where r.page_id = p_page and r.kind = 'edit'
        and ((r.principal_type = 'user' and r.principal_id = p_user)
          or (r.principal_type = 'group' and r.principal_id in (select group_id from group_members where user_id = p_user)))
    )
  )
$$;
