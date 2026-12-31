-- Writing down an exam together: ANALYZE keeps no samples of what people have written.
--
-- It would store the most common texts next to the tables, where taking a text back or
-- hiding it does not reach them. As recall_comments has done for user_id, so that nothing
-- somebody has written is kept outside the rows themselves. Before the first room opens:
-- what has been sampled once stays there, whatever the setting is later.
-- See "Writing down an exam together: the database" in docs/modernisation.md.

set local lock_timeout = '3s';

alter table public.recall_entries
  alter column body set statistics 0,
  alter column text_key set statistics 0;
alter table public.recall_hidden_texts
  alter column body set statistics 0,
  alter column text_key set statistics 0;
alter table public.recall_comments alter column body set statistics 0;
alter table public.recall_hidden_comments alter column body set statistics 0;
