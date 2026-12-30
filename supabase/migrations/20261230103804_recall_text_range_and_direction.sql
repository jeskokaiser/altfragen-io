-- Writing down an exam together: four small gaps, closed before the first room opens.
-- 1. A text keeps no characters that turn the direction of writing.
-- 2. A range is another text than a list: T1a-T1c is not "T1a, T1c".
-- 3. Whoever may not write in a room is turned away before texts are compared.
-- 4. ANALYZE does not compare texts for statistics nobody uses.

set local lock_timeout = '3s';

create or replace function private.recall_text_key(p_text text)
returns text
language plpgsql
immutable
parallel safe
set search_path = ''
as $function$
declare
  -- One letter or a Roman number, like IV or IIb. Two of them run together make a
  -- third, so what stands between them stays: I-II, "I, II", "I II" and III differ.
  c_code constant text := '(?:[[:alpha:]]|[ivx]+[a-d]?)';
  v_text text := lower(normalize(p_text, NFC));
begin
  -- Without invisible characters, and with one kind of dash, quote, micro and space.
  v_text := regexp_replace(v_text, '[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]', '', 'g');
  v_text := regexp_replace(v_text, '[\u2010-\u2015\u2212]', '-', 'g');
  v_text := regexp_replace(v_text, '[\u2018-\u201b\u2032]', '''', 'g');
  v_text := regexp_replace(v_text, '[\u201c-\u201f\u2033\u00ab\u00bb]', '"', 'g');
  v_text := replace(v_text, chr(181), chr(956));
  -- Marks around words count as a space. Not a point before a digit (.5), a colon
  -- between two (1:10), or a quote after one (5'-Ende).
  v_text := regexp_replace(v_text, '\.(?![0-9])|(?<![0-9]):|:(?![0-9])|(?<![0-9])[''"]|[!?()\[\]{}\u2026]', ' ', 'g');
  v_text := regexp_replace(v_text, '[\s\u00a0\u2000-\u200a\u202f]+', ' ', 'g');
  -- What stands between two codes, or between a code and a number, gets a sign of its own.
  v_text := regexp_replace(v_text, '(?<=[0-9]|\m' || c_code || ') ?[,;] ?(?=' || c_code || '\M)|(?<=\m' || c_code || ') ?[,;] ?(?=[0-9])', '|', 'g');
  v_text := regexp_replace(v_text, '(?<=\m' || c_code || ') ?- ?(?=' || c_code || '\M)', '|-|', 'g');
  -- So does the hyphen of a range whose first part ends in a number and a letter: T1a-T1c,
  -- T1a-c. Not one within a word: HbA1c-Wert, CD45RO-T-Zelle.
  v_text := regexp_replace(v_text, '(?<=[0-9][[:alpha:]]+) ?- ?(?=[a-h]\M|[[:alpha:]]+[0-9])', '|-|', 'g');
  v_text := regexp_replace(v_text, '(?<=\m' || c_code || ') (?=' || c_code || '\M)', '||', 'g');
  -- All other commas (not 1,5) and hyphens within words count as a space, and spaces
  -- count only between two digits.
  v_text := regexp_replace(v_text, ',(?![0-9])|;|(?<=[[:alpha:]])-(?=[[:alpha:]])', ' ', 'g');
  return regexp_replace(regexp_replace(v_text, ' +', ' ', 'g'), '(?<![0-9]) | (?![0-9])', '', 'g');
end;
$function$;

create or replace function private.add_recall_entry(p_card_id uuid, p_kind text, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  -- Without the characters that turn the direction of writing: they could make a text
  -- look like another one. Nothing has checked the length yet, and this is quick for any.
  v_body constant text := btrim(
    translate(p_body, E'\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069', ''),
    E' \t\r\n' || chr(160)
  );
  v_key text;
  v_room_id uuid;
  v_entry_id uuid;
  v_is_new boolean;
begin
  -- Nobody else gets as far as comparing texts, which takes time. lock_recall_card asks
  -- again: the room may be closed while it waits.
  perform private.check_recall_room((select c.room_id from public.recall_cards as c where c.id = p_card_id));
  -- The length first, by itself and before the lock: see recall_text_key.
  if not coalesce(
    case p_kind
      when 'topic' then length(v_body) <= 200
      when 'question' then length(v_body) <= 2000
      when 'answer' then length(v_body) <= 2000
      when 'number' then v_body ~ '^[1-9][0-9]{0,2}$'
    end, false)
  then
    raise exception 'add_recall_entry: needs a topic (200 characters), a question or answer (2000), or a number up to 999'
      using errcode = '22023';
  end if;
  v_key := private.recall_text_key(v_body);
  if v_key = '' then
    raise exception 'add_recall_entry: the text says nothing' using errcode = '22023';
  end if;
  v_key := md5(v_key);

  v_room_id := private.lock_recall_card(p_card_id);
  select e.id into v_entry_id from public.recall_entries as e
  where e.card_id = p_card_id and e.kind = p_kind and md5(private.recall_text_key(e.body)) = v_key;
  v_is_new := not found;
  if v_is_new then
    -- 120 questions with everything there is to say about them are about 1000 texts.
    -- What somebody has taken back counts as well.
    if (
      select count(*) from public.recall_confirmations as c
      join public.recall_entries as e on e.id = c.entry_id
      where c.user_id = v_user_id and c.is_author and e.room_id = v_room_id
    ) >= 2000 then
      raise exception 'add_recall_entry: too many texts of one person in this room' using errcode = '22023';
    end if;
    insert into public.recall_entries (room_id, card_id, kind, body)
    values (v_room_id, p_card_id, p_kind, v_body)
    returning id into v_entry_id;
  end if;

  insert into public.recall_confirmations (entry_id, user_id, is_author)
  values (v_entry_id, v_user_id, v_is_new)
  on conflict (entry_id, user_id) do update set confirmed = true;
  perform private.count_recall_entry(p_card_id, v_entry_id);
  return v_entry_id;
end;
$function$;

-- Column 3 is the key. The index is unique, so the planner expects one row anyway.
alter index public.recall_entries_same_text_key alter column 3 set statistics 0;
-- The index holds keys of the old function.
reindex index public.recall_entries_same_text_key;
