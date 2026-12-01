// Version tout-en-un à coller dans Supabase : Edge Functions > Deploy a new function > Via Editor.
// Nom de la fonction : payment-webhook
// Réglage : désactive « Enforce JWT verification » pour cette fonction.
// Fichier généré par scripts/build-dashboard.mjs : modifier plutôt supabase/functions/.

import { SupabaseClient, createClient } from "jsr:@supabase/supabase-js@2";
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

// Reçoit les notifications du fournisseur de paiement.
// À déployer SANS vérification JWT (le fournisseur n'a pas de session Supabase).
// La notification n'est jamais crue sur parole : on redemande l'état réel du paiement au fournisseur.

Deno.serve(async (req) => {
  // Certains fournisseurs testent l'adresse avec un simple GET : on répond 200.
  if (req.method !== "POST") return new Response("ok");

  const p = provider();
  const ref = p ? await p.refFromWebhook(req) : null;
  if (!p || !ref) return new Response("ok");

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: pay } = await admin.from("payments").select("id, provider, provider_ref, status")
    .eq("provider", p.name).eq("provider_ref", ref).maybeSingle();
  if (pay) await settle(admin, pay);

  return new Response("ok");
});
