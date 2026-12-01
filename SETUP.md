# Activer l'espace compte (Google + une adresse IP par compte)

Le site est hébergé sur GitHub Pages, qui n'a pas de serveur. La connexion Google, la règle
« un compte par adresse IP » et le quota de 35 téléchargements par jour sont donc gérés par
**Supabase** (offre gratuite). Compte environ 20 minutes de configuration.

## 1. Créer le projet Supabase
1. Va sur https://supabase.com et crée un compte, puis un nouveau projet (offre gratuite).
2. Note le **Project ref** : c'est la partie `xxxx` de l'adresse `https://xxxx.supabase.co`.

## 2. Créer les tables
1. Dans Supabase : **SQL Editor** > **New query**.
2. Colle tout le contenu de `supabase/schema.sql`, puis clique sur **Run**.

## 3. Créer l'identifiant Google
1. Va sur https://console.cloud.google.com et crée un projet.
2. **API et services** > **Écran de consentement OAuth** : choisis **Externe**, remplis le nom
   de l'appli (Creative Toolkit) et ton adresse e-mail, puis publie l'application.
3. **Identifiants** > **Créer des identifiants** > **ID client OAuth** > **Application Web**.
   - Origines JavaScript autorisées : `https://warma226.github.io`
   - URI de redirection autorisés : `https://xxxx.supabase.co/auth/v1/callback`
     (remplace `xxxx` par ton Project ref)
4. Copie l'**ID client** et le **code secret du client**.

## 4. Brancher Google dans Supabase
1. **Authentication** > **Sign In / Providers** > **Google** : active-le, colle l'ID client
   et le code secret, puis enregistre.
2. **Authentication** > **URL Configuration** :
   - Site URL : `https://warma226.github.io/Creative-Toolkit/`
   - Redirect URLs : ajoute `https://warma226.github.io/Creative-Toolkit/`

## 5. Déployer les fonctions serveur

**Sans terminal (le plus simple)** : dans Supabase, **Edge Functions** > **Deploy a new function** > **Via Editor**.
1. Nomme la fonction `account`, efface le code d'exemple, colle tout `supabase/dashboard/account.ts`, puis **Deploy**.
2. Recommence avec une fonction nommée `download` et le fichier `supabase/dashboard/download.ts`.

**Avec un terminal** : sur ton ordinateur, avec Node.js installé, dans le dossier du projet :

```
npx supabase login
npx supabase link --project-ref xxxx
npx supabase functions deploy account
npx supabase functions deploy download
```

## 6. Relier la page à Supabase
1. Dans Supabase : **Project Settings** > **API**. Copie la **Project URL** et la clé **anon public**.
2. Mets-les dans `docs/config.js`, puis envoie le fichier sur GitHub.
   La clé « anon » est faite pour être publique ; ne mets **jamais** la clé `service_role` dans ce fichier.

## Réglage de la règle IP
Par défaut, un compte ne fonctionne que depuis l'adresse IP de sa première connexion.
Pour seulement empêcher la création de plusieurs comptes depuis la même adresse IP
(sans bloquer un compte si l'IP change) :

```
npx supabase secrets set STRICT_IP=false
```

Pour libérer l'adresse IP d'un utilisateur, supprime sa ligne dans la table `accounts`
(Table Editor). Il sera lié à sa nouvelle adresse IP à sa prochaine connexion.

## Limites à connaître
- **Les adresses IP changent.** Sur réseau mobile, et chez beaucoup de fournisseurs, l'adresse
  change souvent : en mode strict, ces utilisateurs seront bloqués. Plusieurs personnes d'un même
  foyer, d'une école ou d'un café partagent aussi la même adresse : une seule pourra créer un compte.
- **Les fichiers vidéo de `docs/uploads/` restent publics.** Quelqu'un qui connaît le lien direct
  d'un fichier peut le télécharger sans passer par le compteur. Pour l'empêcher, il faudra déplacer
  les vidéos dans Supabase Storage (bucket privé, liens temporaires).

## 7. Activer les abonnements payants (paliers)

Les offres (Gratuit, Basique, Premium…) vivent dans la table `plans` de Supabase. Chaque paiement
couvre **30 jours**. Le quota du jour de chaque compte dépend de son offre active ; sans offre active,
c'est le quota de l'offre `gratuit` qui s'applique.

### 7.1 Créer les tables
**SQL Editor** > **New query** : colle tout `supabase/billing.sql`, puis **Run**.
Les offres d'exemple sont créées : Gratuit (5/jour), Basique (35/jour, 2 000 FCFA), Premium (100/jour, 5 000 FCFA).
Modifie-les dans **Table Editor** > `plans` (nom, `daily_limit`, `price_xof`, `sort`, `active`).
Pour que tout soit payant, mets `daily_limit` = 0 sur la ligne `gratuit`.

> Attention : avant ce changement, tout le monde avait 35 téléchargements par jour. Avec les valeurs
> d'exemple, les comptes sans abonnement passent à 5 par jour.

### 7.2 Choisir le fournisseur de paiement
Le code fonctionne avec **FedaPay** ou **CinetPay** (mobile money + carte, en FCFA). Crée un compte
marchand chez l'un des deux, puis enregistre les secrets dans Supabase
(**Edge Functions** > **Secrets**, ou `npx supabase secrets set NOM=valeur`) :

| Fournisseur | Secrets à créer |
|---|---|
| FedaPay | `PAYMENT_PROVIDER=fedapay`, `FEDAPAY_SECRET_KEY=sk_...`, `FEDAPAY_ENV=sandbox` (puis `live`) |
| CinetPay | `PAYMENT_PROVIDER=cinetpay`, `CINETPAY_API_KEY=...`, `CINETPAY_SITE_ID=...` |
| Essai sans argent | `PAYMENT_PROVIDER=test` : chaque paiement est accepté. **Ne jamais laisser en ligne.** |

Ajoute aussi `SITE_URL=https://warma226.github.io/Creative-Toolkit/` (page où l'utilisateur revient après le paiement).

### 7.3 Déployer les deux nouvelles fonctions
**Sans terminal** : comme à l'étape 5, crée la fonction `checkout` avec `supabase/dashboard/checkout.ts`,
puis `payment-webhook` avec `supabase/dashboard/payment-webhook.ts`. Pour **payment-webhook uniquement**,
désactive **Enforce JWT verification** dans ses réglages : le fournisseur de paiement n'a pas de session.
Redéploie aussi `account` et `download` avec les nouveaux fichiers de `supabase/dashboard/`.

**Avec un terminal** :
```
npx supabase functions deploy account
npx supabase functions deploy download
npx supabase functions deploy checkout
npx supabase functions deploy payment-webhook --no-verify-jwt
```

### 7.4 Brancher la notification de paiement
- **FedaPay** : tableau de bord > **Webhooks** > nouveau webhook vers
  `https://xxxx.supabase.co/functions/v1/payment-webhook` (événements `transaction.*`).
- **CinetPay** : rien à faire, l'adresse est envoyée avec chaque paiement.

Le webhook ne croit jamais le contenu de la notification : il redemande l'état réel du paiement au
fournisseur avant d'activer l'offre. Si la notification n'arrive pas, la page « Mon compte » refait
cette vérification à chaque ouverture pendant 48 heures.

### Bon à savoir
- Changer d'offre en cours de période démarre la nouvelle offre tout de suite pour 30 jours :
  les jours restants de l'ancienne ne sont pas reportés.
- Les paiements sont dans la table `payments` (statut `pending`, `paid` ou `failed`), les offres
  actives dans `subscriptions`. Pour offrir un mois à quelqu'un, ajoute ou modifie sa ligne dans
  `subscriptions` (`current_period_end`).
- Les fichiers `supabase/dashboard/*.ts` sont générés : après une modification de `supabase/functions/`,
  lance `node scripts/build-dashboard.mjs`.
