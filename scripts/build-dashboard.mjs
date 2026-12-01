// Regénère les versions « tout-en-un » de supabase/dashboard/ (à coller dans l'éditeur
// Supabase) à partir de supabase/functions/. Lancer : node scripts/build-dashboard.mjs
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../supabase/", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
const FUNCTIONS = ["account", "download", "checkout", "payment-webhook"];
const NOTES = { "payment-webhook": "\n// Réglage : désactive « Enforce JWT verification » pour cette fonction." };

for (const name of FUNCTIONS) {
  const main = read(`functions/${name}/index.ts`);
  const shared = [...main.matchAll(/from "\.\.\/_shared\/(\w+)\.ts"/g)].map((m) => m[1]);
  // payments.ts n'importe que des types de supabase-js : on garde l'ordre guard puis payments.
  const order = ["guard", "payments"].filter((s) => shared.includes(s));
  const supaNames = new Set();
  const take = (src) => src.replace(/^import \{([^}]+)\} from "jsr:@supabase\/supabase-js@2";\n/m, (_, names) => {
    names.split(",").map((s) => s.trim()).filter(Boolean).forEach((n) => supaNames.add(n));
    return "";
  });
  const parts = order.map((s) => take(read(`functions/_shared/${s}.ts`)).replace(/^export /gm, ""));
  const body = take(main).replace(/^import .* from "\.\.\/_shared\/\w+\.ts";\n/gm, "");
  const header =
    `// Version tout-en-un à coller dans Supabase : Edge Functions > Deploy a new function > Via Editor.\n` +
    `// Nom de la fonction : ${name}${NOTES[name] ?? ""}\n` +
    `// Fichier généré par scripts/build-dashboard.mjs : modifier plutôt supabase/functions/.\n\n` +
    (supaNames.size ? `import { ${[...supaNames].sort().join(", ")} } from "jsr:@supabase/supabase-js@2";\n` : "");
  writeFileSync(new URL(`dashboard/${name}.ts`, root), header + parts.join("\n") + "\n" + body);
  console.log(`dashboard/${name}.ts`);
}
