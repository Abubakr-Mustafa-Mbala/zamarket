-- SQL 73: Questions and answers.
-- Anyone can ask a question from any page, without an account. Their name and
-- contact stay private: they are only used to send them the answer. The team
-- answers, can rewrite the question for the public page, and chooses whether
-- to publish it. Published answers get their own page that Google can index.

create table if not exists questions (
  id uuid primary key default gen_random_uuid(),
  ref text not null unique default ('Q' || upper(substr(md5(gen_random_uuid()::text), 1, 6))),
  slug text unique,
  asked text not null,
  public_question text,
  answer text,
  topic text not null default 'general' check (topic in ('general', 'ordering', 'delivery', 'payment', 'cars', 'food', 'sellers', 'returns', 'product')),
  product_id uuid references products(id) on delete set null,
  page text,
  name text,
  email text,
  phone text,
  reply_by text not null default 'none' check (reply_by in ('email', 'whatsapp', 'none')),
  status text not null default 'new' check (status in ('new', 'answered', 'published', 'hidden')),
  video_url text,
  sent_via text,
  sent_at timestamptz,
  lead_id uuid,
  answered_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists questions_status_idx on questions (status, created_at desc);
create index if not exists questions_product_idx on questions (product_id) where status = 'published';

alter table questions enable row level security;
drop policy if exists questions_staff on questions;
create policy questions_staff on questions for all using (is_staff()) with check (is_staff());

-- What the public sees: never the name, email, phone or the original wording.
create or replace view public_questions as
select q.slug, coalesce(q.public_question, q.asked) as question, q.answer, q.topic, q.video_url,
       q.published_at, q.created_at as asked_at, p.slug as product_slug, p.name as product_name
  from questions q left join products p on p.id = q.product_id and p.status in ('published', 'out_of_stock')
 where q.status = 'published' and q.slug is not null and coalesce(q.answer, '') <> '';
grant select on public_questions to anon, authenticated;

create or replace function public.ask_question(payload jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_text text := left(trim(coalesce(payload->>'question', '')), 800);
  v_by text := case payload->>'reply_by' when 'email' then 'email' when 'whatsapp' then 'whatsapp' else 'none' end;
  v_name text := nullif(left(trim(coalesce(payload->>'name', '')), 80), '');
  v_email text := nullif(lower(trim(coalesce(payload->>'email', ''))), '');
  v_phone text := nullif(norm_phone(coalesce(payload->>'phone', '')), '');
  v_topic text := case when payload->>'topic' in ('general', 'ordering', 'delivery', 'payment', 'cars', 'food', 'sellers', 'returns', 'product') then payload->>'topic' else 'general' end;
  v_product uuid;
  v_lead uuid;
  r questions;
begin
  if length(v_text) < 8 then raise exception 'Please write your question in a few more words'; end if;
  if v_by = 'email' and (v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'Please enter an email address we can send the answer to'; end if;
  if v_by = 'whatsapp' and length(coalesce(v_phone, '')) < 10 then raise exception 'Please enter a full WhatsApp number, e.g. 0977 123 456'; end if;
  if v_by <> 'email' then v_email := null; end if;
  if v_by <> 'whatsapp' then v_phone := null; end if;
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
  insert into questions (asked, topic, product_id, page, name, email, phone, reply_by, lead_id)
  values (v_text, v_topic, v_product, nullif(left(payload->>'page', 200), ''), v_name, v_email, v_phone, v_by, v_lead)
  returning * into r;
  return jsonb_build_object('ref', r.ref, 'reply_by', r.reply_by);
end $$;
revoke all on function public.ask_question(jsonb) from public;
grant execute on function public.ask_question(jsonb) to anon, authenticated;

-- The team saves an answer. Publishing gives the question its own page.
create or replace function public.answer_question(p_id uuid, p_public text, p_answer text, p_topic text, p_publish boolean, p_video text default null)
returns questions language plpgsql security definer set search_path = public as $$
declare r questions; v_slug text;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  select * into r from questions where id = p_id for update;
  if not found then raise exception 'Question not found'; end if;
  if p_publish and length(trim(coalesce(p_answer, ''))) < 2 then raise exception 'Write the answer before publishing'; end if;
  if p_publish and length(trim(coalesce(p_public, r.asked))) < 8 then raise exception 'Write the question as it should appear in public'; end if;
  if p_video is not null and trim(p_video) <> '' and trim(p_video) !~* '^https://' then raise exception 'The video link must start with https://'; end if;
  v_slug := r.slug;
  if p_publish and v_slug is null then
    v_slug := trim(both '-' from left(regexp_replace(lower(coalesce(nullif(trim(p_public), ''), r.asked)), '[^a-z0-9]+', '-', 'g'), 70)) || '-' || lower(r.ref);
  end if;
  update questions set
    public_question = nullif(trim(coalesce(p_public, '')), ''),
    answer = nullif(trim(coalesce(p_answer, '')), ''),
    topic = case when p_topic in ('general', 'ordering', 'delivery', 'payment', 'cars', 'food', 'sellers', 'returns', 'product') then p_topic else topic end,
    video_url = nullif(trim(coalesce(p_video, '')), ''),
    slug = v_slug,
    status = case when p_publish then 'published' when nullif(trim(coalesce(p_answer, '')), '') is not null then 'answered' else 'new' end,
    answered_at = case when nullif(trim(coalesce(p_answer, '')), '') is not null then coalesce(answered_at, now()) end,
    published_at = case when p_publish then coalesce(published_at, now()) end,
    updated_at = now()
  where id = p_id returning * into r;
  return r;
end $$;
revoke all on function public.answer_question(uuid, text, text, text, boolean, text) from public;
grant execute on function public.answer_question(uuid, text, text, text, boolean, text) to authenticated;

-- Hide a question (spam, rude, or not useful) or bring it back. Never deleted.
create or replace function public.hide_question(p_id uuid, p_hide boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  update questions set status = case when p_hide then 'hidden' when published_at is not null and answer is not null then 'published' when answer is not null then 'answered' else 'new' end,
    updated_at = now() where id = p_id;
end $$;
revoke all on function public.hide_question(uuid, boolean) from public;
grant execute on function public.hide_question(uuid, boolean) to authenticated;

-- Record that the answer went to the person who asked.
create or replace function public.mark_question_sent(p_id uuid, p_via text)
returns void language plpgsql security definer set search_path = public as $$
declare r questions;
begin
  if not is_staff() then raise exception 'Not allowed'; end if;
  update questions set sent_via = case when p_via in ('email', 'whatsapp') then p_via else 'other' end, sent_at = now(), updated_at = now()
   where id = p_id returning * into r;
  if r.lead_id is not null then insert into lead_activities (lead_id, kind, note) values (r.lead_id, 'note', 'Answer to question ' || r.ref || ' sent by ' || coalesce(r.sent_via, 'message')); end if;
end $$;
revoke all on function public.mark_question_sent(uuid, text) from public;
grant execute on function public.mark_question_sent(uuid, text) to authenticated;

create or replace function reserved_slug(p text) returns boolean
language sql immutable as $$
  select p = any (array['admin','sell','vendor','vendors','login','logout','account','apply','cart','checkout','order','orders','review','reviews',
    'search','sellers','store','stores','p','r','go','free','invite','rate','about','how-it-works','protection','saved','blog','journal','categories','v','a','api','help','about','terms','privacy','contact','zamarket','deals','marketing','settings','assets','static',
    'questions','ask','motors','lunch','giveaways','find','cars','buy','grow','affiliates']);
$$;

select (select count(*) from questions) as questions, has_table_privilege('anon', 'public_questions', 'select') as public_page_ready;
