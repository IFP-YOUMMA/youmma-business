// @ts-nocheck
// abonnement-chapchap — Fonction Edge de YOUMMA Business : paiement de l'abonnement par ChapChap Pay.
//
// Vérification du JWT DÉSACTIVÉE au déploiement (« Verify JWT » décoché, ou --no-verify-jwt) :
// ChapChap Pay appelle cette fonction sans jeton Supabase. Les droits sont contrôlés autrement :
//   - « payer » et « verifier » : le jeton de l'utilisateur est transmis à la base, qui vérifie
//     qu'il est propriétaire ou gérant de la boutique (demander_paiement_abonnement,
//     paiement_abonnement_a_verifier) ;
//   - notification de ChapChap Pay : son contenu n'est JAMAIS cru. Elle sert seulement à savoir
//     quel paiement vérifier ; le serveur demande alors lui-même l'état de l'opération à
//     ChapChap Pay (GET /api/ecommerce/{operation_id}) avec la clé API.
// La boutique n'est activée que par confirmer_paiement_chapchap, appelée ici avec la clé de
// service, après cette vérification : statut « success », même commande, montant suffisant,
// paiement compté une seule fois.
//
// Documentation suivie : https://chapchappay.com/guide/ et https://chapchappay.com/llms-full.txt
//   POST https://chapchappay.com/api/ecommerce/create   (en-tête CCP-Api-Key)
//   GET  https://chapchappay.com/api/ecommerce/{operation_id}
//   GET  https://chapchappay.com/api/ecommerce/order/{order_id}
//   Notification : POST signé (CCP-HMAC-Signature = HMAC-SHA256 hexadécimal du corps brut,
//   avec l'« Encryption Password » du tableau de bord).
//
// Secrets (Supabase → Edge Functions → Secrets), AUCUNE valeur dans ce fichier :
//   CHAPCHAP_API_KEY   clé API ChapChap Pay (clé de TEST d'abord, puis clé de production)
//   CHAPCHAP_HMAC_KEY  facultatif : « Encryption Password », pour refuser les notifications non signées
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY : fournis automatiquement par Supabase.

const API = 'https://chapchappay.com/api';
const ORIGINES = ['https://ifp-youmma.github.io'];
const DUREES = [1, 3, 6, 12];

function enTetesCors(req) {
  const origine = req.headers.get('origin') ?? '';
  const autorisee = ORIGINES.includes(origine) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origine);
  return {
    'Access-Control-Allow-Origin': autorisee ? origine : ORIGINES[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

const env = (k) => Deno.env.get(k) ?? '';

class Erreur extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

/** Appel d'une fonction de la base (PostgREST), au nom de l'utilisateur (son jeton) ou du serveur (clé de service). */
async function rpc(nom, params, jeton) {
  const cle = jeton ? env('SUPABASE_ANON_KEY') : env('SUPABASE_SERVICE_ROLE_KEY');
  const rep = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/${nom}`, {
    method: 'POST',
    headers: { apikey: cle, Authorization: `Bearer ${jeton || cle}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const corps = await rep.text();
  const data = corps ? JSON.parse(corps) : null;
  if (!rep.ok) {
    const message = String(data?.message || data?.error || rep.status);
    const code = message.match(/ACCES_REFUSE|TYPE_INVALIDE|BOUTIQUE_SUSPENDUE|TROP_DE_DEMANDES|PAIEMENT_INTROUVABLE|PAIEMENT_EN_LIGNE_FERME/)?.[0];
    if (code) throw new Erreur(code, code === 'ACCES_REFUSE' || code === 'PAIEMENT_EN_LIGNE_FERME' ? 403 : 400);
    if (rep.status === 401 || /JWT|jwt/.test(message)) throw new Erreur('SESSION', 401);
    throw new Erreur('BASE', 500);
  }
  return data;
}

async function chapchap(chemin, options = {}) {
  const cle = env('CHAPCHAP_API_KEY');
  if (!cle) throw new Erreur('CLE_CHAPCHAP_MANQUANTE', 503);
  const rep = await fetch(`${API}${chemin}`, {
    ...options,
    headers: { 'CCP-Api-Key': cle, Accept: 'application/json', 'Content-Type': 'application/json', ...(options.headers || {}) },
    signal: AbortSignal.timeout(20000),
  });
  const texte = await rep.text();
  let data = null;
  try { data = texte ? JSON.parse(texte) : null; } catch { data = null; }
  return { ok: rep.ok, status: rep.status, data };
}

/** Demande à ChapChap Pay l'état réel du paiement, puis l'enregistre (jamais sur la parole du téléphone). */
async function verifier(paiement) {
  const chemin = paiement.operation_id
    ? `/ecommerce/${encodeURIComponent(paiement.operation_id)}`
    : `/ecommerce/order/${encodeURIComponent(paiement.order_id)}`;
  const r = await chapchap(chemin, { method: 'GET' });
  if (!r.ok || !r.data) {
    // Opération jamais créée chez ChapChap Pay (404) : rien n'est payé, on le dit. Sinon : on réessaiera.
    return { resultat: r.status === 404 && !paiement.operation_id ? 'introuvable_chapchap' : 'verification_impossible' };
  }
  const d = r.data;
  const statut = typeof d.status === 'object' && d.status ? d.status.code : d.status;
  const montant = Number(d.amount);
  const res = await rpc('confirmer_paiement_chapchap', {
    p_paiement: paiement.id,
    p_order: d.order_id ?? null,
    p_operation: d.operation_id ?? null,
    p_statut: String(statut ?? ''),
    p_montant: Number.isFinite(montant) ? montant : null,
    p_reference: d.transaction?.payment_reference ?? null,
  });
  return res;
}

/** Signature HMAC-SHA256 (hexadécimal) du corps brut, comparée en temps constant. */
async function signatureValide(corpsBrut, signature, cle) {
  if (!signature) return false;
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(cle), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(corpsBrut)));
  const attendu = Array.from(mac, (o) => o.toString(16).padStart(2, '0')).join('');
  const recu = signature.trim().toLowerCase();
  if (recu.length !== attendu.length) return false;
  let diff = 0;
  for (let i = 0; i < attendu.length; i++) diff |= attendu.charCodeAt(i) ^ recu.charCodeAt(i);
  return diff === 0;
}

async function payer(corps, jeton) {
  const mois = Number(corps.mois);
  if (!DUREES.includes(mois) || typeof corps.boutique !== 'string') throw new Erreur('TYPE_INVALIDE');
  if (!env('CHAPCHAP_API_KEY')) throw new Erreur('CLE_CHAPCHAP_MANQUANTE', 503);
  // Le montant est calculé par la base, selon le tarif de l'administrateur.
  const demande = await rpc('demander_paiement_abonnement', { p_boutique: corps.boutique, p_mois: mois }, jeton);
  const appli = String(corps.retour || '').startsWith('http://localhost') ? String(corps.retour) : 'https://ifp-youmma.github.io/youmma-business/';
  const retour = `${appli.split('#')[0]}#/licence?paiement=${demande.id}`;
  const r = await chapchap('/ecommerce/create', {
    method: 'POST',
    body: JSON.stringify({
      amount: Number(demande.montant),
      description: demande.description,
      order_id: demande.order_id,
      return_url: retour,
      cancel_url: retour,
      callback_url: `${env('SUPABASE_URL')}/functions/v1/abonnement-chapchap`,
    }),
  });
  if (!r.ok || !r.data?.payment_url || !r.data?.operation_id) {
    await rpc('confirmer_paiement_chapchap', {
      p_paiement: demande.id, p_order: demande.order_id, p_operation: null, p_statut: 'error', p_montant: null, p_reference: null,
    });
    throw new Erreur('CHAPCHAP_INDISPONIBLE', 502);
  }
  await rpc('noter_operation_chapchap', { p_paiement: demande.id, p_operation: String(r.data.operation_id), p_url: String(r.data.payment_url) });
  return { paiement: demande.id, montant: demande.montant, url: r.data.payment_url };
}

async function notification(corpsBrut, req) {
  const cleHmac = env('CHAPCHAP_HMAC_KEY');
  if (cleHmac && !(await signatureValide(corpsBrut, req.headers.get('ccp-hmac-signature'), cleHmac))) {
    throw new Erreur('SIGNATURE_INVALIDE', 401);
  }
  let d = {};
  try { d = JSON.parse(corpsBrut || '{}'); } catch { throw new Erreur('TYPE_INVALIDE'); }
  const order = typeof d.order_id === 'string' ? d.order_id : null;
  const operation = typeof d.operation_id === 'string' ? d.operation_id : null;
  if (!order && !operation) throw new Erreur('TYPE_INVALIDE');
  const paiement = await rpc('paiement_chapchap_par_commande', { p_order: order, p_operation: operation });
  if (!paiement) return { recu: true };          // pas un paiement d'abonnement : ignoré
  return { recu: true, ...(await verifier(paiement)) };
}

Deno.serve(async (req) => {
  const cors = enTetesCors(req);
  const json = (corps, status = 200) => new Response(JSON.stringify(corps), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ erreur: 'METHODE' }, 405);
  try {
    const corpsBrut = await req.text();
    let corps = {};
    try { corps = JSON.parse(corpsBrut || '{}'); } catch { corps = {}; }
    const auth = req.headers.get('authorization') ?? '';
    const jeton = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const estUtilisateur = jeton && jeton !== env('SUPABASE_ANON_KEY') && (corps.action === 'payer' || corps.action === 'verifier');
    if (!estUtilisateur) return json(await notification(corpsBrut, req));
    if (corps.action === 'payer') return json(await payer(corps, jeton));
    const paiement = await rpc('paiement_abonnement_a_verifier', { p_paiement: corps.paiement }, jeton);
    if (paiement.statut === 'valide') return json({ resultat: 'deja_valide' });
    return json(await verifier(paiement));
  } catch (e) {
    const code = e instanceof Erreur ? e.code : 'ERREUR';
    if (!(e instanceof Erreur)) console.error('abonnement-chapchap', e?.message ?? e);
    return json({ erreur: code }, e instanceof Erreur ? e.status : 500);
  }
});
