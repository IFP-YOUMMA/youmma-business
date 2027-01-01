/**
 * state.js — État partagé de l'application : session, boutiques de l'utilisateur,
 * boutique active, membre courant (rôle) et calcul de la licence.
 */
import { sb } from './supabase.js';
import { lireStockage, ecrireStockage, ecartJours, capitaliser } from './utils.js';

const CLE_BOUTIQUE_ACTIVE = 'yb_boutique_active';
export const COLONNES_BOUTIQUE = 'id, nom, type_activite, ville, commune, telephone, logo_url, licence_formule, licence_fin, modules, compteur_ventes, message_recu, created_at';

/** État global (une seule instance). */
export const etat = {
  session: null,
  /** Administrateur de la plateforme YOUMMA (vérifié une fois après connexion). */
  adminPlateforme: false,
  /** [{ boutique, membre }] */
  boutiques: [],
  boutique: null,
  membre: null,
  /** État de la licence de la boutique active (RPC etat_licence) : { formule, fin, jours_restants, etat, … }. */
  licence: null,
  /** État de la plateforme (RPC etat_plateforme) : { maintenance, message, support_whatsapp }. */
  plateforme: null,
  /** Étape 20 — mon_entree() : { mode: 'direction' | 'boutique' | 'aucune', moi?, boutique?, raison? }. */
  entree: null,
  /** Accès de dépannage ouvert depuis la direction (entrer_dans_boutique) : { id, boutique_id, expire_le, droits }. */
  depannage: null
};

const CLE_DANS_BOUTIQUE = 'yb_dans_boutique';

/**
 * Étape 20 — premier appel après la connexion : mon_entree() décide où l'on arrive.
 * direction → tableau de bord #/ (même si la personne est aussi membre d'une boutique) ; boutique → cette boutique ;
 * aucune → « Rejoindre une boutique avec un code ». Sans réponse (réseau), on garde l'entrée d'avant : la boutique.
 */
export async function chargerEntree() {
  etat.entree = null;
  // Ouverture sans réseau : on garde la boutique mémorisée (aucune requête, elle attendrait le réseau).
  if (ouvertHorsLigne) return etat.entree;
  try {
    const { data, error } = await sb.rpc('mon_entree');
    if (error) throw error;
    etat.entree = (Array.isArray(data) ? data[0] : data) || null;
  } catch (err) {
    console.warn('[YOUMMA] mon_entree indisponible :', err?.message || err);
  }
  if (etat.entree?.mode === 'boutique' && etat.entree.boutique?.id) choisirBoutique(etat.entree.boutique.id);
  if (etat.entree?.mode !== 'direction') sortirDeBoutique();
  return etat.entree;
}

/**
 * Espace de la boutique active (« marche_monde » pour les boutiques des vendeurs du marché), lu une fois par boutique.
 * Lecture à part, sans toucher au chargement des boutiques ; en cas d'échec : null.
 */
const espaces = new Map();
export async function espaceBoutique(id = etat.boutique?.id) {
  if (!id) return null;
  if (!espaces.has(id)) {
    espaces.set(id, sb.from('boutiques').select('espace').eq('id', id).maybeSingle()
      .then(({ data, error }) => (error ? null : data?.espace || null), () => null));
  }
  return espaces.get(id);
}

/** Vrai si la personne arrive sur le tableau de bord de direction. */
export const estDirection = () => etat.entree?.mode === 'direction';

/** Route d'arrivée après la connexion. */
export function routeEntree() {
  if (estDirection()) return '';
  if (etat.entree?.mode === 'aucune' || !etat.boutique) return 'rejoindre';
  return 'aujourdhui';
}

/** Direction : boutique dans laquelle on est entré par une porte (sinon, les écrans de boutique renvoient à #/). */
export function dansBoutique() {
  try { return sessionStorage.getItem(CLE_DANS_BOUTIQUE); } catch { return null; }
}
export function entrerDansBoutique(id) {
  try { sessionStorage.setItem(CLE_DANS_BOUTIQUE, id); } catch { /* navigation privée */ }
}
export function sortirDeBoutique() {
  try { sessionStorage.removeItem(CLE_DANS_BOUTIQUE); } catch { /* navigation privée */ }
}

/** Utilisateur Supabase connecté (ou null). */
export function utilisateur() {
  return etat.session?.user ?? null;
}

/**
 * Session gardée par Supabase sur le téléphone, lue directement (sans réseau) : sert seulement à savoir qui est
 * connecté pour ouvrir l'application hors ligne (vente sans réseau). Le jeton est renouvelé au retour du réseau.
 */
export function sessionGardee() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const cle = localStorage.key(i);
      if (!/^sb-.*-auth-token$/.test(cle)) continue;
      const s = JSON.parse(localStorage.getItem(cle));
      const session = s?.currentSession || s;
      if (session?.user?.id && session?.refresh_token) return session;
    }
  } catch { /* stockage illisible */ }
  return null;
}

/** Vrai si l'application a été ouverte sans réseau (données gardées sur le téléphone). */
export let ouvertHorsLigne = false;
if (typeof window !== 'undefined') window.addEventListener('online', () => { ouvertHorsLigne = false; });
const erreurReseau = (err) => navigator.onLine === false || /failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(String(err?.message || err || ''));

/** Récupère la session enregistrée par Supabase dans le navigateur (sans réseau : la session gardée). */
export async function chargerSession() {
  let data = null;
  let error = null;
  // Jeton expiré et pas d'internet : Supabase peut réessayer ~30 s avant de répondre. Au-delà de 6 s, la session
  // gardée sur le téléphone suffit pour ouvrir l'appli (vente sans réseau) ; Supabase la renouvellera au retour du réseau.
  const delai = new Promise((resolve) => setTimeout(() => resolve({ data: null, error: new Error('Network request failed (délai dépassé)') }), 6000));
  try { ({ data, error } = await Promise.race([sb.auth.getSession(), delai])); } catch (err) { error = err; }
  if ((error || !data?.session) && (error ? erreurReseau(error) : navigator.onLine === false)) {
    const gardee = sessionGardee();
    if (gardee) { etat.session = gardee; ouvertHorsLigne = true; return etat.session; }
  }
  if (error) throw error;
  etat.session = data.session;
  return etat.session;
}

const cleBoutiques = (uid) => `yb_hl_boutiques_${uid}`;

/** Charge les boutiques dont l'utilisateur est membre actif, puis réactive la dernière utilisée. */
export async function chargerBoutiques() {
  etat.boutiques = [];
  etat.boutique = null;
  etat.membre = null;
  const uid = utilisateur()?.id;
  if (!uid) return etat.boutiques;
  etat.adminPlateforme = ouvertHorsLigne ? false : await verifierAdminPlateforme();

  let membres;
  let boutiques;
  try {
    // Session reprise sans réseau : directement les boutiques gardées (une requête attendrait le réseau ~30 s).
    if (ouvertHorsLigne && lireStockage(cleBoutiques(uid))) throw new Error('Failed to fetch (ouverture hors ligne)');
    const res = await sb.from('membres').select('id, boutique_id, role, nom, telephone, actif').eq('user_id', uid).eq('actif', true);
    if (res.error) throw res.error;
    membres = res.data;
    if (membres.length) {
      const resB = await sb.from('boutiques').select(COLONNES_BOUTIQUE).in('id', membres.map((m) => m.boutique_id)).order('created_at');
      if (resB.error) throw resB.error;
      boutiques = resB.data;
    } else boutiques = [];
    ecrireStockage(cleBoutiques(uid), { membres, boutiques, le: new Date().toISOString() });
  } catch (err) {
    // Sans réseau : les boutiques gardées lors de la dernière connexion (vente hors connexion).
    const gardees = erreurReseau(err) ? lireStockage(cleBoutiques(uid)) : null;
    if (!gardees) throw err;
    ({ membres, boutiques } = gardees);
    ouvertHorsLigne = true;
  }
  if (!membres.length) return etat.boutiques;

  etat.boutiques = boutiques.map((b) => ({ boutique: b, membre: membres.find((m) => m.boutique_id === b.id) }));
  if (etat.boutiques.length) {
    const memorisee = lireStockage(CLE_BOUTIQUE_ACTIVE);
    const existe = etat.boutiques.some((x) => x.boutique.id === memorisee);
    choisirBoutique(existe ? memorisee : etat.boutiques[0].boutique.id);
  }
  return etat.boutiques;
}

/** Vrai si l'utilisateur connecté est administrateur de la plateforme YOUMMA (faux en cas d'erreur). */
async function verifierAdminPlateforme() {
  try {
    const { data, error } = await sb.rpc('est_admin_plateforme');
    return !error && data === true;
  } catch {
    return false;
  }
}

/** Active une boutique (et mémorise le choix). Renvoie false si l'id est inconnu. */
export function choisirBoutique(id) {
  const entree = etat.boutiques.find((x) => x.boutique.id === id);
  if (!entree) return false;
  etat.boutique = entree.boutique;
  etat.membre = entree.membre;
  etat.licence = null;
  ecrireStockage(CLE_BOUTIQUE_ACTIVE, id);
  return true;
}

/** Réinitialise l'état (déconnexion). */
export function viderEtat() {
  etat.session = null;
  etat.adminPlateforme = false;
  etat.licence = null;
  etat.boutiques = [];
  etat.boutique = null;
  etat.membre = null;
  etat.entree = null;
  etat.depannage = null;
  sortirDeBoutique();
}

/** Vrai si le membre courant peut gérer le stock et les articles (propriétaire ou gérant). */
/* ------------------------------------------------------------ Droits par rôle */

const RESPONSABLES = ['proprietaire', 'gerant'];

/**
 * Qui peut faire quoi. Seule source de vérité côté interface : utiliser peut('…') partout.
 * (La sécurité réelle reste assurée par la RLS et les fonctions serveur.)
 */
const DROITS = {
  voir_chiffres_globaux: RESPONSABLES, // tableau de bord complet (CA, stock, crédits globaux)
  voir_toutes_ventes: RESPONSABLES,    // sinon : uniquement ses propres ventes
  voir_prix_achat: RESPONSABLES,
  gerer_stock: RESPONSABLES,           // ajouter / modifier / entrée / inventaire
  annuler_vente: RESPONSABLES,
  supprimer_depense: RESPONSABLES,
  rapports: RESPONSABLES,
  equipe: RESPONSABLES,                // inviter, désactiver / réactiver un vendeur
  nommer_gerant: ['proprietaire'],
  parametres_boutique: RESPONSABLES,   // « Ma boutique » et « Mes boutiques »
  ouvrir_boutique: ['proprietaire'],
  // Chantiers : tout le monde ouvre un chantier, fait des enlèvements et des versements, imprime.
  annuler_versement: RESPONSABLES,
  cloturer_chantier: RESPONSABLES,     // clôturer et rouvrir
  modifier_chantier: RESPONSABLES,
  // Messages SMS, campagnes, fournisseurs.
  'messages.voir': RESPONSABLES,
  'messages.modifier': RESPONSABLES,
  'campagnes.envoyer': RESPONSABLES,
  'fournisseurs.gerer': RESPONSABLES,
  'clients.relancer': ['proprietaire', 'gerant', 'vendeur'], // le serveur limite à 1 relance par jour et par client
  // Boutique en ligne, commandes, promos, photos, affiche du jour.
  'commandes.voir': ['proprietaire', 'gerant', 'vendeur'],
  'commandes.traiter': ['proprietaire', 'gerant', 'vendeur'], // confirmer, prête, livrer, refuser une nouvelle
  'commandes.annuler': RESPONSABLES,                           // annuler après confirmation
  'boutique_en_ligne.gerer': RESPONSABLES,
  'articles.photo': RESPONSABLES,
  'articles.promo': RESPONSABLES,
  'affiche.modifier': RESPONSABLES,
  'affiche.partager': ['proprietaire', 'gerant', 'vendeur'],
  // Documents A4 (facture, reçu, bon de livraison), devis et réglages des documents.
  'documents.imprimer': ['proprietaire', 'gerant', 'vendeur'],
  'devis.creer': ['proprietaire', 'gerant', 'vendeur'],
  'devis.statut': ['proprietaire', 'gerant', 'vendeur'],
  'documents.reglages': RESPONSABLES
};

/** Vrai si le membre courant a le droit demandé dans la boutique active. */
export function peut(action) {
  return (DROITS[action] || []).includes(etat.membre?.role);
}

/** Gérant ou propriétaire de la boutique active. */
export function estGerant() {
  return RESPONSABLES.includes(etat.membre?.role);
}

export function estProprietaire() {
  return etat.membre?.role === 'proprietaire';
}

/* ------------------------------------------------------------ Accès de dépannage (direction) */

/**
 * Pendant un dépannage, la boutique est ouverte avec les droits d'un VENDEUR (ceux que le serveur accorde) : elle
 * figure dans etat.boutiques avec un membre fictif { role: 'vendeur', depannage: true }, qui n'existe pas en base.
 */
export const enDepannage = () => Boolean(etat.depannage && etat.boutique && etat.depannage.boutique_id === etat.boutique.id);

/** Bouton de gérant : affiché selon le rôle, et pendant un dépannage affiché éteint (data-gerant, voir depannage.js). */
export const montrerGeste = (action) => peut(action) || enDepannage();

export function ajouterBoutiqueDepannage(boutique, acces, nom = '') {
  etat.boutiques = etat.boutiques.filter((x) => x.boutique.id !== boutique.id)
    .concat({ boutique, membre: { role: 'vendeur', nom, depannage: true } });
  etat.depannage = { ...acces, boutique_id: boutique.id };
}

export function oublierDepannage() {
  etat.boutiques = etat.boutiques.filter((x) => !x.membre?.depannage);
  if (etat.membre?.depannage) { etat.boutique = null; etat.membre = null; etat.licence = null; }
  etat.depannage = null;
}

export const LIBELLES_ROLES = { proprietaire: 'Propriétaire', gerant: 'Gérant', vendeur: 'Vendeur' };

const FORMULES = { essai: 'Essai', essentiel: 'Essentiel', pro: 'Pro', premium: 'Premium' };
/** Durée de référence de chaque formule (pour la barre de progression). */
const DUREES_JOURS = { essai: 14 };
const DUREE_PAR_DEFAUT = 30;

/**
 * Informations de licence d'une boutique :
 * { formule, fin, joursRestants, expiree, progression (0 → 1) }.
 */
export function infosLicence(boutique = etat.boutique) {
  const code = String(boutique?.licence_formule || 'essai').toLowerCase();
  const formule = FORMULES[code] || capitaliser(code);
  const fin = boutique?.licence_fin || null;
  if (!fin) return { formule, fin: null, joursRestants: null, expiree: false, progression: 0 };

  // licence_fin peut être une date (AAAA-MM-JJ, valable toute la journée) ou un horodatage précis.
  const ecart = ecartJours(fin);
  const expiree = String(fin).length <= 10 ? ecart < 0 : new Date(fin).getTime() < Date.now();
  const joursRestants = expiree ? 0 : Math.max(0, ecart);
  const duree = DUREES_JOURS[code] || DUREE_PAR_DEFAUT;
  return { formule, fin, joursRestants, expiree, progression: Math.min(1, Math.max(0, joursRestants / duree)) };
}

/** Vrai si la licence de la boutique active a expiré. */
export function licenceExpiree() {
  // État serveur (délai de grâce, suspension) s'il est connu ; sinon la date de fin.
  if (etat.licence?.etat) return etat.licence.etat === 'lecture_seule' || etat.licence.etat === 'suspendue';
  return infosLicence().expiree;
}
