-- Abonnements payants par paliers.
-- À exécuter une fois, APRÈS schema.sql : SQL Editor > New query > coller > Run.
-- Les paliers se modifient ensuite dans Table Editor > plans (prix, quota, nom).

-- Paliers d'abonnement. Le palier « gratuit » s'applique à tout compte sans abonnement actif.
create table if not exists public.plans (
  id          text primary key,
  name        text not null,
  daily_limit int  not null check (daily_limit >= 0),
  price_xof   int  not null default 0 check (price_xof >= 0),  -- prix par mois, en FCFA
  sort        int  not null default 0,
  active      boolean not null default true
);

-- Valeurs d'exemple : à ajuster dans Table Editor.
insert into public.plans (id, name, daily_limit, price_xof, sort) values
  ('gratuit', 'Gratuit',  5,    0, 0),
  ('basique', 'Basique',  35, 2000, 1),
  ('premium', 'Premium', 100, 5000, 2)
on conflict (id) do nothing;

-- Abonnement en cours de chaque compte (un seul à la fois).
create table if not exists public.subscriptions (
  user_id            uuid primary key references auth.users(id) on delete cascade,
  plan_id            text not null references public.plans(id),
  current_period_end timestamptz not null,
  updated_at         timestamptz not null default now()
);

-- Chaque tentative de paiement. Le statut ne passe à « paid » qu'après vérification
-- auprès du fournisseur de paiement (jamais sur la seule parole du navigateur).
create table if not exists public.payments (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  plan_id      text not null references public.plans(id),
  amount       int  not null,
  currency     text not null default 'XOF',
  provider     text not null,
  provider_ref text,
  status       text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  created_at   timestamptz not null default now(),
  paid_at      timestamptz
);
create index if not exists payments_user_idx on public.payments (user_id, created_at desc);
create unique index if not exists payments_provider_ref_idx on public.payments (provider, provider_ref);

-- Aucun accès direct depuis le navigateur : seules les fonctions serveur lisent et écrivent.
alter table public.plans         enable row level security;
alter table public.subscriptions enable row level security;
alter table public.payments      enable row level security;

-- Quota du jour d'un compte : celui de son abonnement actif, sinon celui du palier gratuit.
create or replace function public.user_daily_limit(p_user uuid)
returns int
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select p.daily_limit from subscriptions s join plans p on p.id = s.plan_id
      where s.user_id = p_user and s.current_period_end > now()),
    (select daily_limit from plans where id = 'gratuit'),
    0
  );
$$;

-- Valide un paiement vérifié et prolonge l'abonnement de 30 jours.
-- Idempotent : un paiement déjà validé ne prolonge pas deux fois.
-- Même palier encore actif : on ajoute 30 jours à la fin en cours.
-- Autre palier (montée ou descente) : le nouveau palier démarre maintenant pour 30 jours.
create or replace function public.activate_payment(p_payment uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare pay payments%rowtype; sub subscriptions%rowtype;
begin
  update payments set status = 'paid', paid_at = now()
   where id = p_payment and status = 'pending'
   returning * into pay;
  if not found then
    return false;
  end if;

  select * into sub from subscriptions where user_id = pay.user_id for update;
  if found and sub.plan_id = pay.plan_id and sub.current_period_end > now() then
    update subscriptions set current_period_end = sub.current_period_end + interval '30 days', updated_at = now()
     where user_id = pay.user_id;
  else
    insert into subscriptions (user_id, plan_id, current_period_end)
    values (pay.user_id, pay.plan_id, now() + interval '30 days')
    on conflict (user_id) do update
      set plan_id = excluded.plan_id, current_period_end = excluded.current_period_end, updated_at = now();
  end if;
  return true;
end;
$$;

revoke execute on function public.user_daily_limit(uuid) from public, anon, authenticated;
revoke execute on function public.activate_payment(uuid) from public, anon, authenticated;

-- Les offres sont publiques : la page d'accueil les affiche même sans connexion.
grant select on public.plans to anon, authenticated;
drop policy if exists "offres visibles par tous" on public.plans;
create policy "offres visibles par tous" on public.plans for select using (active);
