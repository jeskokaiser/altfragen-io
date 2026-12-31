-- One line per kind of object: how many there are and a hash of all their
-- definitions. Read-only. Run it as `postgres` on two databases and compare;
-- equal lines mean equal schemas. To find a difference, replace the last
-- select with `select * from items where kind = '...' order by item`.
with
items (kind, item) as (
  select 'column', format('%s.%s %s %s null=%s default=%s identity=%s generated=%s collation=%s storage=%s comment=%s',
      c.relname, row_number() over (partition by c.oid order by a.attnum), a.attname,
      format_type(a.atttypid, a.atttypmod), not a.attnotnull, pg_get_expr(d.adbin, d.adrelid),
      a.attidentity, a.attgenerated, a.attcollation::regcollation, a.attstorage, col_description(c.oid, a.attnum))
    from pg_class c
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    left join pg_attrdef d on d.adrelid = c.oid and d.adnum = a.attnum
    where c.relnamespace in ('public'::regnamespace, to_regnamespace('private')) and c.relkind in ('r', 'p', 'c')
  union all
  select 'table', format('%s %s owner=%s rls=%s force=%s options=%s comment=%s',
      relname, relkind, relowner::regrole, relrowsecurity, relforcerowsecurity, reloptions, obj_description(oid, 'pg_class'))
    from pg_class where relnamespace in ('public'::regnamespace, to_regnamespace('private')) and relkind not in ('i', 'I')
  union all
  select 'view', relname || ' ' || pg_get_viewdef(oid)
    from pg_class where relnamespace = 'public'::regnamespace and relkind in ('v', 'm')
  union all
  select 'constraint', format('%s %s %s valid=%s', conrelid::regclass, conname, pg_get_constraintdef(oid), convalidated)
    from pg_constraint where connamespace in ('public'::regnamespace, to_regnamespace('private')) and contype <> 'n'
  union all
  select 'index', format('%s valid=%s comment=%s', pg_get_indexdef(i.indexrelid), i.indisvalid, obj_description(i.indexrelid, 'pg_class'))
    from pg_index i join pg_class c on c.oid = i.indexrelid
    where c.relnamespace in ('public'::regnamespace, to_regnamespace('private'))
  union all
  select 'enum', format('%s %s', enumtypid::regtype, string_agg(enumlabel, ',' order by enumsortorder))
    from pg_enum join pg_type t on t.oid = enumtypid
    where t.typnamespace = 'public'::regnamespace group by enumtypid
  union all
  select 'function', format('%s owner=%s comment=%s', pg_get_functiondef(oid), proowner::regrole, obj_description(oid, 'pg_proc'))
    from pg_proc where pronamespace in ('public'::regnamespace, to_regnamespace('api'), to_regnamespace('private')) and prokind in ('f', 'p')
  union all
  select 'trigger', format('%s enabled=%s', pg_get_triggerdef(t.oid), t.tgenabled)
    from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
    where not t.tgisinternal
      and ('public'::regnamespace in (c.relnamespace, p.pronamespace) or c.oid = 'auth.users'::regclass)
  union all
  select 'policy', format('%s.%s %s %s %s to %s using %s check %s',
      schemaname, tablename, policyname, permissive, cmd, roles, qual, with_check)
    from pg_policies
    where schemaname in ('public', 'storage')
      -- For a role no client uses; the baseline leaves both out.
      and (schemaname, policyname) not in (
        ('storage', 'Upload from Backend 1cmuz8m_0'), ('storage', 'Upload from Backend 1cmuz8m_1'))
  union all
  select 'grant', format('%s %s %s', c.relname, g.grantee::regrole, string_agg(g.privilege_type || case when g.is_grantable then '*' else '' end, ',' order by g.privilege_type))
    from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) g
    where c.relnamespace in ('public'::regnamespace, to_regnamespace('private')) and c.relkind in ('r', 'p', 'v', 'm', 'S') and g.grantee <> c.relowner
    group by c.relname, g.grantee
  union all
  select 'grant', format('%s.%s %s %s', a.attrelid::regclass, a.attname, g.grantee::regrole, g.privilege_type || case when g.is_grantable then '*' else '' end)
    from pg_attribute a join pg_class c on c.oid = a.attrelid, aclexplode(a.attacl) g
    where c.relnamespace = 'public'::regnamespace
  union all
  select 'grant', format('%s %s %s', p.oid::regprocedure, g.grantee::regrole, g.privilege_type || case when g.is_grantable then '*' else '' end)
    from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) g
    where p.pronamespace in ('public'::regnamespace, to_regnamespace('api'), to_regnamespace('private')) and g.grantee <> p.proowner
  union all
  select 'grant', format('schema %s %s %s', n.nspname, g.grantee::regrole, g.privilege_type)
    from pg_namespace n, aclexplode(n.nspacl) g
    where n.nspname in ('public', 'api', 'private', 'backup') and g.grantee <> n.nspowner
  union all
  select 'default privilege', format('%s %s %s %s', defaclnamespace::regnamespace, defaclobjtype, g.grantee::regrole, string_agg(g.privilege_type || case when g.is_grantable then '*' else '' end, ',' order by g.privilege_type))
    from pg_default_acl, aclexplode(defaclacl) g
    where defaclnamespace in ('public'::regnamespace, 0) and defaclrole = 'postgres'::regrole and g.grantee <> defaclrole
    group by defaclnamespace, defaclobjtype, g.grantee
  union all
  -- What Realtime sends to the browsers.
  select 'publication', format('%s.%s in %s insert=%s update=%s delete=%s', t.schemaname, t.tablename, p.pubname, p.pubinsert, p.pubupdate, p.pubdelete)
    from pg_publication p join pg_publication_tables t using (pubname)
    where p.pubname = 'supabase_realtime'
  union all
  select 'bucket', format('%s public=%s limit=%s types=%s', id, public, file_size_limit, allowed_mime_types)
    from storage.buckets
)
select kind, count(*), md5(string_agg(item, E'\n' order by item collate "C")) as hash
from items group by kind order by kind;
