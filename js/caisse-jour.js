/**
 * caisse-jour.js — État de la caisse du jour (ouverture, comptage, clôture), partagé par l'écran « Clôture », le rappel
 * de la caisse de vente et le démarrage de l'application.
 *
 * Tout passe par le serveur (caisse_etat) : le montant attendu n'y est renvoyé qu'au gérant et au propriétaire.
 * Si la base n'a pas encore les fonctions de caisse (SQL pas appliqué), tout reste silencieux : rien ne bloque la vente.
 */
import { sb } from './supabase.js';

const cache = new Map(); // boutique → { etat, quand }
const DUREE_CACHE = 60000;

/** État de la caisse : { responsable, caisse: {…} | null, derniere: {…} | null }, ou null si indisponible. */
export async function etatCaisse(boutiqueId, { force = false } = {}) {
  const memo = cache.get(boutiqueId);
  if (!force && memo && Date.now() - memo.quand < DUREE_CACHE) return memo.etat;
  const { data, error } = await sb.rpc('caisse_etat', { p_boutique: boutiqueId });
  if (error) {
    if (/caisse_etat|function|schema cache|PGRST202/i.test(error.message || '') || error.code === 'PGRST202') return null;
    throw error;
  }
  memoriserEtatCaisse(boutiqueId, data);
  return data;
}

export function memoriserEtatCaisse(boutiqueId, etat) {
  cache.set(boutiqueId, { etat, quand: Date.now() });
}

/** Comptage validé mais écart pas encore expliqué, et c'est à cette personne de l'expliquer. */
export const explicationEnAttente = (etat) => Boolean(etat?.caisse && etat.caisse.statut === 'comptee' && etat.caisse.peut_expliquer);

const verifiees = new Set();
/**
 * Au premier écran ouvert dans une boutique (ouverture ou rechargement de l'application) : si un comptage attend son
 * explication, on y retourne. Une seule fois par boutique et par ouverture de l'application.
 */
export async function verifierExplicationAuDemarrage(boutiqueId, naviguerVers) {
  if (verifiees.has(boutiqueId)) return;
  verifiees.add(boutiqueId);
  try {
    const etat = await etatCaisse(boutiqueId, { force: true });
    if (explicationEnAttente(etat)) naviguerVers('cloture');
  } catch { /* hors ligne : on redemandera à la prochaine ouverture */ verifiees.delete(boutiqueId); }
}
