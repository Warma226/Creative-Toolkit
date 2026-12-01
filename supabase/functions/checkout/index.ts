// Démarre le paiement d'un abonnement : crée la ligne « payments » puis renvoie
// l'adresse de la page de paiement du fournisseur (mobile money ou carte).
import { cors, guard, json } from "../_shared/guard.ts";
import { provider } from "../_shared/payments.ts";

const SITE_URL = Deno.env.get("SITE_URL") ?? "https://warma226.github.io/Creative-Toolkit/";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const g = await guard(req);
  if (!g.ok) return g.res;

  const p = provider();
  if (!p) return json({ error: "Le paiement n'est pas encore configuré. Réessaie plus tard.", code: "no_provider" }, 503);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* corps vide */ }
  const planId = typeof body.plan_id === "string" ? body.plan_id : "";

  const { data: plan } = await g.admin.from("plans").select("id, name, price_xof").eq("id", planId).eq("active", true).maybeSingle();
  if (!plan || plan.price_xof <= 0) return json({ error: "Offre inconnue." }, 400);

  const { data: pay, error } = await g.admin.from("payments")
    .insert({ user_id: g.user.id, plan_id: plan.id, amount: plan.price_xof, provider: p.name })
    .select("id").single();
  if (error || !pay) return json({ error: "Erreur serveur. Réessaie." }, 500);

  const returnUrl = new URL(SITE_URL);
  returnUrl.searchParams.set("paiement", pay.id);
  returnUrl.hash = "compte";

  try {
    const { ref, url } = await p.create({
      paymentId: pay.id,
      amount: plan.price_xof,
      description: `Abonnement ${plan.name} Creative Toolkit (30 jours)`,
      email: g.user.email ?? "",
      returnUrl: returnUrl.toString(),
      notifyUrl: `${Deno.env.get("SUPABASE_URL")}/functions/v1/payment-webhook`,
    });
    await g.admin.from("payments").update({ provider_ref: ref }).eq("id", pay.id);
    return json({ url });
  } catch (_e) {
    await g.admin.from("payments").update({ status: "failed" }).eq("id", pay.id);
    return json({ error: "Le service de paiement ne répond pas. Réessaie dans un instant." }, 502);
  }
});
