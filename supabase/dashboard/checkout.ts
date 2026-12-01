// Version tout-en-un à coller dans Supabase : Edge Functions > Deploy a new function > Via Editor.
// Nom de la fonction : checkout
// Fichier généré par scripts/build-dashboard.mjs : modifier plutôt supabase/functions/.

import { SupabaseClient, User, createClient } from "jsr:@supabase/supabase-js@2";
// Vérifications communes : utilisateur connecté + règle « un compte par adresse IP ».


// true  : le compte ne fonctionne que depuis l'adresse IP où il a été créé.
// false : on empêche seulement de créer deux comptes depuis la même adresse IP.
const STRICT_IP = (Deno.env.get("STRICT_IP") ?? "true") === "true";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

type Account = { ip: string; created_at: string };
type GuardOk = { ok: true; user: User; admin: SupabaseClient; account: Account };

// Masque l'adresse IP avant de l'afficher : 41.202.•••.••• ou 2a01:cb08:••••
function maskIp(ip: string): string {
  if (ip.includes(".")) { const p = ip.split("."); return `${p[0]}.${p[1]}.•••.•••`; }
  const p = ip.split(":"); return `${p[0]}:${p[1] ?? ""}:••••`;
}
type GuardErr = { ok: false; res: Response };

async function guard(req: Request): Promise<GuardOk | GuardErr> {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return { ok: false, res: json({ error: "Connecte-toi pour continuer." }, 401) };
  const user = data.user;

  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim();
  if (!ip) return { ok: false, res: json({ error: "Adresse IP introuvable." }, 400) };

  let { data: account } = await admin.from("accounts").select("ip, created_at").eq("user_id", user.id).maybeSingle();

  if (!account) {
    // Première connexion : on lie le compte à cette adresse IP, si elle est libre.
    const { data: created, error: insertError } = await admin.from("accounts")
      .insert({ user_id: user.id, email: user.email, ip }).select("ip, created_at").single();
    if (insertError || !created) {
      return { ok: false, res: json({ error: "Un compte existe déjà pour cette adresse IP.", code: "ip_taken" }, 403) };
    }
    account = created;
  } else if (STRICT_IP && account.ip !== ip) {
    return { ok: false, res: json({ error: "Ce compte est lié à une autre adresse IP.", code: "ip_mismatch" }, 403) };
  }

  return { ok: true, user, admin, account: account as Account };
}

// Quota du jour selon l'abonnement (palier gratuit si aucun abonnement actif). Voir billing.sql.
async function dailyLimit(admin: SupabaseClient, userId: string): Promise<number> {
  const { data, error } = await admin.rpc("user_daily_limit", { p_user: userId });
  if (error || typeof data !== "number") throw new Error("quota");
  return data;
}

async function usedToday(admin: SupabaseClient, userId: string): Promise<number> {
  const day = new Date().toISOString().slice(0, 10);
  const { data } = await admin.from("downloads").select("count").eq("user_id", userId).eq("day", day).maybeSingle();
  return data?.count ?? 0;
}

// Paiement des abonnements, avec un fournisseur interchangeable.
// Choisi par le secret PAYMENT_PROVIDER : "fedapay", "cinetpay" ou "test".
//   fedapay  : FEDAPAY_SECRET_KEY, FEDAPAY_ENV ("sandbox" ou "live")
//   cinetpay : CINETPAY_API_KEY, CINETPAY_SITE_ID
//   test     : aucun vrai paiement, tout paiement est accepté (à n'utiliser que pour essayer le parcours)

type PayStatus = "paid" | "pending" | "failed";

type CreateInput = {
  paymentId: string;   // identifiant de la ligne dans la table payments
  amount: number;      // en FCFA
  description: string;
  email: string;
  returnUrl: string;   // page où revient l'utilisateur
  notifyUrl: string;   // fonction payment-webhook
};

interface PaymentProvider {
  name: string;
  create(input: CreateInput): Promise<{ ref: string; url: string }>;
  verify(ref: string): Promise<PayStatus>;
  // Lit la référence de transaction dans la notification envoyée par le fournisseur.
  refFromWebhook(req: Request): Promise<string | null>;
}

const env = (k: string) => Deno.env.get(k) ?? "";

async function readBody(req: Request): Promise<Record<string, unknown>> {
  const type = req.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/json")) return await req.json();
    const form = await req.formData();
    return Object.fromEntries(form.entries());
  } catch {
    return {};
  }
}

// ---------- FedaPay (mobile money + carte, Afrique de l'Ouest) ----------
const fedapay: PaymentProvider = {
  name: "fedapay",
  async create(i) {
    const base = env("FEDAPAY_ENV") === "live" ? "https://api.fedapay.com/v1" : "https://sandbox-api.fedapay.com/v1";
    const headers = { Authorization: `Bearer ${env("FEDAPAY_SECRET_KEY")}`, "Content-Type": "application/json" };
    const r = await fetch(`${base}/transactions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        description: i.description,
        amount: i.amount,
        currency: { iso: "XOF" },
        callback_url: i.returnUrl,
        customer: { email: i.email },
        custom_metadata: { payment_id: i.paymentId },
      }),
    });
    if (!r.ok) throw new Error(`FedaPay ${r.status}`);
    const j = await r.json();
    const tx = j["v1/transaction"] ?? j.transaction ?? j;
    const t = await fetch(`${base}/transactions/${tx.id}/token`, { method: "POST", headers });
    if (!t.ok) throw new Error(`FedaPay token ${t.status}`);
    const tok = await t.json();
    return { ref: String(tx.id), url: tok.url };
  },
  async verify(ref) {
    const base = env("FEDAPAY_ENV") === "live" ? "https://api.fedapay.com/v1" : "https://sandbox-api.fedapay.com/v1";
    const r = await fetch(`${base}/transactions/${encodeURIComponent(ref)}`, {
      headers: { Authorization: `Bearer ${env("FEDAPAY_SECRET_KEY")}` },
    });
    if (!r.ok) return "pending";
    const j = await r.json();
    const status = String((j["v1/transaction"] ?? j.transaction ?? j).status ?? "");
    if (["approved", "transferred"].includes(status)) return "paid";
    if (["declined", "canceled", "refunded", "expired"].includes(status)) return "failed";
    return "pending";
  },
  async refFromWebhook(req) {
    // Corps : { name: "transaction.approved", entity: { id, ... } }. On ne croit pas le statut
    // envoyé : verify() redemande toujours l'état réel à FedaPay.
    const b = await readBody(req) as { entity?: { id?: unknown } };
    return b.entity?.id != null ? String(b.entity.id) : null;
  },
};

// ---------- CinetPay (mobile money + carte, zone FCFA) ----------
const cinetpay: PaymentProvider = {
  name: "cinetpay",
  async create(i) {
    const ref = i.paymentId; // CinetPay utilise notre identifiant comme transaction_id
    const r = await fetch("https://api-checkout.cinetpay.com/v2/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        apikey: env("CINETPAY_API_KEY"),
        site_id: env("CINETPAY_SITE_ID"),
        transaction_id: ref,
        amount: i.amount, // en XOF, multiple de 5
        currency: "XOF",
        description: i.description.replace(/[#/$_&]/g, " "),
        notify_url: i.notifyUrl,
        return_url: i.returnUrl,
        channels: "ALL",
        customer_email: i.email,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!j?.data?.payment_url) throw new Error(`CinetPay ${j?.code ?? r.status} ${j?.message ?? ""}`);
    return { ref, url: j.data.payment_url };
  },
  async verify(ref) {
    const r = await fetch("https://api-checkout.cinetpay.com/v2/payment/check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apikey: env("CINETPAY_API_KEY"), site_id: env("CINETPAY_SITE_ID"), transaction_id: ref }),
    });
    const j = await r.json().catch(() => ({}));
    const status = String(j?.data?.status ?? "");
    if (status === "ACCEPTED") return "paid";
    if (status === "REFUSED" || status === "CANCELED") return "failed";
    return "pending";
  },
  async refFromWebhook(req) {
    const b = await readBody(req);
    return b.cpm_trans_id ? String(b.cpm_trans_id) : null;
  },
};

// ---------- Test : pour essayer le parcours sans argent réel ----------
const test: PaymentProvider = {
  name: "test",
  create(i) {
    const url = new URL(i.returnUrl);
    url.searchParams.set("paiement_test", "1");
    return Promise.resolve({ ref: `test-${i.paymentId}`, url: url.toString() });
  },
  verify() {
    return Promise.resolve("paid");
  },
  async refFromWebhook(req) {
    const b = await readBody(req);
    return b.ref ? String(b.ref) : null;
  },
};

const PROVIDERS: Record<string, PaymentProvider> = { fedapay, cinetpay, test };

function provider(): PaymentProvider | null {
  return PROVIDERS[env("PAYMENT_PROVIDER").toLowerCase()] ?? null;
}

type PaymentRow = { id: string; provider: string; provider_ref: string | null; status: string };

// Vérifie un paiement auprès de son fournisseur et, s'il est payé, active l'abonnement.
async function settle(admin: SupabaseClient, pay: PaymentRow): Promise<PayStatus> {
  const p = PROVIDERS[pay.provider];
  if (!p || !pay.provider_ref || pay.status !== "pending") return pay.status as PayStatus;
  // Un paiement « test » n'est jamais validé quand le site utilise un vrai fournisseur.
  if (p.name === "test" && provider()?.name !== "test") return "pending";
  const status = await p.verify(pay.provider_ref).catch(() => "pending" as PayStatus);
  if (status === "paid") await admin.rpc("activate_payment", { p_payment: pay.id });
  if (status === "failed") await admin.from("payments").update({ status: "failed" }).eq("id", pay.id).eq("status", "pending");
  return status;
}

// Démarre le paiement d'un abonnement : crée la ligne « payments » puis renvoie
// l'adresse de la page de paiement du fournisseur (mobile money ou carte).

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
