// Appelée après la connexion Google : applique la règle d'adresse IP
// et renvoie les infos de la page « Mon compte » (quota, abonnement, historique, adresse IP masquée).
import { cors, dailyLimit, guard, json, maskIp, usedToday } from "../_shared/guard.ts";
import { settle } from "../_shared/payments.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const g = await guard(req);
  if (!g.ok) return g.res;

  // Paiements récents encore « en attente » : on redemande leur état au fournisseur,
  // au cas où sa notification ne serait pas (encore) arrivée.
  const since = new Date(Date.now() - 2 * 86400_000).toISOString();
  const { data: pending } = await g.admin.from("payments").select("id, provider, provider_ref, status")
    .eq("user_id", g.user.id).eq("status", "pending").gte("created_at", since);
  for (const p of pending ?? []) await settle(g.admin, p);

  const [limit, used, history, total, sub, plans] = await Promise.all([
    dailyLimit(g.admin, g.user.id).catch(() => 0),
    usedToday(g.admin, g.user.id),
    g.admin.from("download_log").select("video_id, title, category, created_at")
      .eq("user_id", g.user.id).order("created_at", { ascending: false }).limit(50),
    g.admin.from("download_log").select("id", { count: "exact", head: true }).eq("user_id", g.user.id),
    g.admin.from("subscriptions").select("plan_id, current_period_end").eq("user_id", g.user.id).maybeSingle(),
    g.admin.from("plans").select("id, name, daily_limit, price_xof").eq("active", true).order("sort"),
  ]);

  const active = sub.data && new Date(sub.data.current_period_end) > new Date() ? sub.data : null;

  return json({
    email: g.user.email,
    limit,
    remaining: Math.max(0, limit - used),
    plan: active ? active.plan_id : "gratuit",
    plan_end: active ? active.current_period_end : null,
    plans: plans.data ?? [],
    member_since: g.account.created_at,
    ip_masked: maskIp(g.account.ip),
    total: total.count ?? 0,
    history: history.data ?? [],
  });
});
