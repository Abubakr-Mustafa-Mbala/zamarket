-- Questions: every asker leaves a way to reach them. SQL 78.
-- "Stay anonymous" meant the answer could never reach the person, so it is
-- gone: they choose WhatsApp, a text message (SMS, sent by hand from the
-- team's phone) or email. Their name and contact are still never shown on the
-- site, unless they tick "show my first name": then a published question
-- shows their first name only (never surname, number or email). Unticked,
-- they stay anonymous. Old anonymous questions stay as they are.
-- Safe to run more than once.
alter table public.questions add column if not exists show_name boolean not null default false;
alter table public.questions drop constraint if exists questions_reply_by_check;
alter table public.questions add constraint questions_reply_by_check check (reply_by in ('email', 'whatsapp', 'sms', 'none'));

create or replace function public.ask_question(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_text text := left(trim(coalesce(payload->>'question', '')), 800);
  v_by text := case payload->>'reply_by' when 'email' then 'email' when 'whatsapp' then 'whatsapp' when 'sms' then 'sms' else 'none' end;
  v_name text := nullif(left(trim(coalesce(payload->>'name', '')), 80), '');
  v_email text := nullif(lower(trim(coalesce(payload->>'email', ''))), '');
  v_phone text := nullif(norm_phone(coalesce(payload->>'phone', '')), '');
  v_topic text := case when payload->>'topic' in ('general', 'ordering', 'delivery', 'payment', 'cars', 'food', 'sellers', 'returns', 'product') then payload->>'topic' else 'general' end;
  v_product uuid;
  v_lead uuid;
  r questions;
begin
  if length(v_text) < 8 then raise exception 'Please write your question in a few more words'; end if;
  if v_by = 'none' then raise exception 'Please leave a WhatsApp number, a phone number or an email so we can send you the answer'; end if;
  if v_by = 'email' and (v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'Please enter an email address we can send the answer to'; end if;
  if v_by in ('whatsapp', 'sms') and length(coalesce(v_phone, '')) < 10 then raise exception 'Please enter a full phone number, e.g. 0977 123 456'; end if;
  if v_by <> 'email' then v_email := null; end if;
  if v_by not in ('whatsapp', 'sms') then v_phone := null; end if;
  if v_by = 'none' then v_name := null; end if;
  if (select count(*) from questions where created_at > now() - interval '10 minutes') >= 60 then
    raise exception 'We are receiving a lot of questions right now. Please try again in a few minutes.';
  end if;
  if (v_email is not null or v_phone is not null) and (select count(*) from questions where (email = v_email or phone = v_phone) and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'We already have your questions. We will answer them soon.';
  end if;
  if (select count(*) from questions where asked = v_text and created_at > now() - interval '1 day') > 0 then
    raise exception 'We already have this question. We will answer it soon.';
  end if;
  begin v_product := nullif(payload->>'product_id', '')::uuid; exception when others then v_product := null; end;
  if v_product is not null and not exists (select 1 from products where id = v_product) then v_product := null; end if;
  if v_product is not null and v_topic = 'general' then v_topic := 'product'; end if;
  if v_phone is not null then
    v_lead := upsert_lead(v_name, v_phone, 'organic', left('Question: ' || v_text, 240), null, null, null, v_product, null, 'question');
  end if;
  insert into questions (asked, topic, product_id, page, name, email, phone, reply_by, lead_id, show_name)
  values (v_text, v_topic, v_product, nullif(left(payload->>'page', 200), ''), v_name, v_email, v_phone, v_by, v_lead,
          coalesce((payload->>'show_name')::boolean, false) and v_name is not null)
  returning * into r;
  return jsonb_build_object('ref', r.ref, 'reply_by', r.reply_by);
end $$;
revoke all on function public.ask_question(jsonb) from public;
grant execute on function public.ask_question(jsonb) to anon, authenticated;

create or replace function public.mark_question_sent(p_id uuid, p_via text)
returns void language plpgsql security definer set search_path = public as $$
declare r questions;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  update questions set sent_via = case when p_via in ('email', 'whatsapp', 'sms') then p_via else 'other' end, sent_at = now(), updated_at = now()
   where id = p_id returning * into r;
  if r.lead_id is not null then insert into lead_activities (lead_id, kind, note) values (r.lead_id, 'note', 'Answer to question ' || r.ref || ' sent by ' || coalesce(r.sent_via, 'message')); end if;
end $$;
revoke all on function public.mark_question_sent(uuid, text) from public;
grant execute on function public.mark_question_sent(uuid, text) to authenticated;

-- What the public sees: still never the email, phone or the original
-- wording; the first name only when they asked for it to be shown.
create or replace view public_questions as
 select q.slug, coalesce(q.public_question, q.asked) as question, q.answer, q.topic, q.video_url,
        q.published_at, q.created_at as asked_at, p.slug as product_slug, p.name as product_name,
        case when q.show_name then nullif(split_part(trim(coalesce(q.name, '')), ' ', 1), '') end as asked_by
   from questions q
   left join products p on p.id = q.product_id and p.status in ('published', 'out_of_stock')
  where q.status = 'published' and q.slug is not null and coalesce(q.answer, '') <> '';
grant select on public_questions to anon, authenticated;

select pg_get_functiondef('public.ask_question(jsonb)'::regprocedure) like '%sms%' as sms_ready,
       exists (select 1 from information_schema.columns where table_name = 'public_questions' and column_name = 'asked_by') as name_option_ready;
