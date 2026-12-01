// Reçoit les notifications du fournisseur de paiement.
// À déployer SANS vérification JWT (le fournisseur n'a pas de session Supabase).
// La notification n'est jamais crue sur parole : on redemande l'état réel du paiement au fournisseur.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { provider, settle } from "../_shared/payments.ts";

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
