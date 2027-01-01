/**
 * hors-ligne.js — Vente sans réseau (cahier, section 6).
 *
 *  - Photo de la boutique gardée sur le téléphone (articles, prix, stock, clients, réglages du reçu), mise à jour
 *    à chaque ouverture de la caisse avec le réseau : la caisse s'ouvre et vend sans réseau.
 *  - File des ventes en attente (localStorage, par utilisateur) : gardée après fermeture de l'application ou coupure
 *    de courant. Chaque vente a un identifiant créé sur le téléphone : la fonction serveur enregistrer_vente renvoie
 *    la même vente si elle la reçoit deux fois (envoi coupé puis recommencé) — jamais de doublon.
 *  - Envoi automatique au retour du réseau (événement « online », retour sur l'application, toutes les 30 s).
 *  - Une vente refusée par le serveur reste dans la file, visible, avec la raison : rien n'est perdu ni effacé sans
 *    confirmation. Les droits sont contrôlés par le serveur à l'envoi.
 */
import { sb } from './supabase.js';
import { etat, utilisateur, sessionGardee } from './state.js';
import { lireStockage, ecrireStockage, esc, icone, messageErreur, formatGNF, formatDate, ouvrirModale, confirmer, toast } from './utils.js';

const EVENEMENT = 'yb:file-ventes';
const cleFile = (uid) => `yb_hl_file_${uid}`;
const cleEnvoyees = (uid) => `yb_hl_envoyees_${uid}`;
const clePhoto = (idBoutique) => `yb_hl_photo_${idBoutique}`;
const MAX_ENVOYEES = 30;

/* ======================================================= Réseau */

/** Vrai si l'erreur vient du réseau (pas de connexion, requête coupée) et non d'un refus du serveur. */
export function estErreurReseau(err) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const brut = String(err?.message || err || '');
  return /failed to fetch|networkerror|load failed|network request failed|fetch failed|aborted|timeout/i.test(brut);
}

/**
 * Réponse Supabase avec un délai maximum : au-delà, { data: null, error: « délai dépassé » } (traitée comme une
 * coupure de réseau). Sert quand le téléphone se dit connecté mais qu'internet ne répond pas.
 */
export function avecDelai(promesse, ms) {
  let minuterie;
  const delai = new Promise((resolve) => { minuterie = setTimeout(() => resolve({ data: null, error: new Error('Network request failed (délai dépassé)') }), ms); });
  return Promise.race([Promise.resolve(promesse).then((r) => r, (err) => ({ data: null, error: err })), delai]).finally(() => clearTimeout(minuterie));
}

/** Vrai si le téléphone se dit hors ligne (indication seulement : une requête peut échouer même « en ligne »). */
export const horsLigne = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/* ======================================================= Photo de la boutique */

/** { le, produits, categories, unites: [[id, [...]]], clients, reglages } ou null. */
export const photoBoutique = (idBoutique = etat.boutique?.id) => (idBoutique ? lireStockage(clePhoto(idBoutique)) : null);

export function garderPhoto(idBoutique, morceaux) {
  const avant = photoBoutique(idBoutique) || {};
  const photo = { ...avant, ...morceaux, le: new Date().toISOString() };
  if (!ecrireStockage(clePhoto(idBoutique), photo)) {
    // Stockage plein : on garde l'essentiel (articles et clients), sans les réglages.
    ecrireStockage(clePhoto(idBoutique), { le: photo.le, produits: photo.produits, categories: photo.categories, unites: photo.unites, clients: photo.clients });
  }
}

/** Stock de la photo diminué après une vente faite sans réseau (la caisse suivante le voit). */
export function retirerDuStockPhoto(idBoutique, lignes) {
  const photo = photoBoutique(idBoutique);
  if (!photo?.produits) return;
  lignes.forEach((l) => {
    const p = photo.produits.find((x) => x.id === l.produit_id);
    if (p && !p.sur_commande) p.stock = Number(p.stock) - Number(l.base ?? l.quantite);
  });
  ecrireStockage(clePhoto(idBoutique), photo);
}

/** Dette connue du client augmentée après une vente à crédit faite sans réseau. */
export function ajouterDetteClientPhoto(idBoutique, idClient, montant) {
  const photo = photoBoutique(idBoutique);
  const c = photo?.clients?.find((x) => x.id === idClient);
  if (!c) return;
  c.solde_credit = Number(c.solde_credit || 0) + Number(montant || 0);
  ecrireStockage(clePhoto(idBoutique), photo);
}

/* ======================================================= File des ventes en attente */

const uidCourant = () => utilisateur()?.id || sessionGardee()?.user?.id || null;

/** Ventes en attente de l'utilisateur connecté (toutes boutiques). */
export function lireFile(uid = uidCourant()) {
  return uid ? lireStockage(cleFile(uid), []) : [];
}
function ecrireFile(liste, uid = uidCourant()) {
  if (!uid) return false;
  const ok = ecrireStockage(cleFile(uid), liste);
  window.dispatchEvent(new CustomEvent(EVENEMENT));
  return ok;
}

/** Nombre de ventes pas encore enregistrées par le serveur (une boutique, ou toutes). */
export function nbEnAttente(idBoutique = null) {
  return lireFile().filter((v) => !idBoutique || v.params.p_boutique === idBoutique).length;
}

/**
 * Ajoute une vente à la file. vente : { id, params (arguments de enregistrer_vente), recu (reçu local), resume }.
 * Renvoie false si le téléphone n'a plus de place (la vente n'est alors PAS gardée : l'appelant le dit).
 */
export function mettreEnFile(vente) {
  const liste = lireFile();
  if (liste.some((v) => v.id === vente.id)) return true;
  liste.push({ ...vente, etat: 'attente', raison: null, essais: 0, cree_le: new Date().toISOString() });
  return ecrireFile(liste);
}

/** Dernières ventes envoyées depuis la file (numéro provisoire → numéro définitif, alertes). */
export const ventesEnvoyees = () => {
  const uid = uidCourant();
  return uid ? lireStockage(cleEnvoyees(uid), []) : [];
};

let envoiEnCours = null;

/**
 * Envoie les ventes en attente, dans l'ordre où elles ont été faites. S'arrête au premier problème de réseau ou de
 * session (reprise plus tard). Une vente refusée par le serveur (droits, licence, article retiré…) est marquée
 * « refusée » avec la raison et reste dans la file. Renvoie { envoyees, refusees, reste }.
 */
export function envoyerFile({ forcer = false } = {}) {
  if (envoiEnCours) return envoiEnCours;
  envoiEnCours = (async () => {
    const bilan = { envoyees: 0, refusees: 0, reste: 0, session: false };
    const uid = uidCourant();
    if (!uid) return bilan;
    const aEnvoyer = lireFile(uid).filter((v) => v.etat === 'attente' || (forcer && v.etat === 'refusee'));
    if (!aEnvoyer.length || horsLigne()) { bilan.reste = lireFile(uid).length; return bilan; }
    // Session renouvelée d'abord : sans elle, le serveur refuserait la vente comme venant d'un visiteur.
    {
      const { data, error } = await avecDelai(sb.auth.getSession(), 15000);
      if (error) { bilan.reste = lireFile(uid).length; return bilan; } // pas de réseau : on reprendra
      if (!data?.session || data.session.user?.id !== uid) { bilan.session = true; bilan.reste = lireFile(uid).length; return bilan; }
    }
    for (const vente of aEnvoyer) {
      let resultat;
      try {
        const controle = new AbortController();
        const minuterie = setTimeout(() => controle.abort(), 30000); // réseau qui ne répond plus : on reprendra
        const { data, error } = await avecDelai(sb.rpc('enregistrer_vente', vente.params).abortSignal(controle.signal), 30000);
        clearTimeout(minuterie);
        if (error) throw error;
        resultat = (Array.isArray(data) ? data[0] : data) || {};
      } catch (err) {
        if (estErreurReseau(err)) break; // plus de réseau : on reprendra
        const brut = String(err?.message || '');
        if (/jwt|NON_CONNECTE|session|refresh token|401|permission denied for function/i.test(brut) || err?.status === 401) { bilan.session = true; break; }
        // Refus du serveur (code métier) : gardée avec la raison. Autre erreur (serveur indisponible) : on reprendra.
        if (err?.code === 'P0001' || /ACCES_REFUSE|LICENCE_EXPIREE|INTROUVABLE|INCONNU|MODULE_INACTIF|INVALIDE|REQUIS|PANIER_VIDE/.test(brut)) {
          majVenteFile(uid, vente.id, { etat: 'refusee', raison: raisonRefus(err), code: brut.slice(0, 120), essais: (vente.essais || 0) + 1 });
          bilan.refusees++;
          continue;
        }
        majVenteFile(uid, vente.id, { essais: (vente.essais || 0) + 1, derniere_erreur: messageErreur(err) });
        break;
      }
      // Enregistrée (ou déjà reçue) : retirée de la file, gardée dans la liste des envoyées.
      retirerVenteFile(uid, vente.id);
      const envoyees = lireStockage(cleEnvoyees(uid), []);
      envoyees.unshift({
        id: vente.id, boutique: vente.params.p_boutique, provisoire: vente.recu?.numero, numero: resultat.numero,
        total: resultat.total, alertes: resultat.alertes || [], deja: Boolean(resultat.deja), le: new Date().toISOString()
      });
      ecrireStockage(cleEnvoyees(uid), envoyees.slice(0, MAX_ENVOYEES));
      bilan.envoyees++;
    }
    bilan.reste = lireFile(uid).length;
    window.dispatchEvent(new CustomEvent(EVENEMENT, { detail: bilan }));
    return bilan;
  })().finally(() => { envoiEnCours = null; });
  return envoiEnCours;
}

/** Raison d'un refus, dite pour une vente faite plus tôt sans réseau. */
function raisonRefus(err) {
  const brut = String(err?.message || '');
  if (/PRODUIT_INTROUVABLE|VARIANTE_INTROUVABLE|UNITE_INTROUVABLE/.test(brut)) return 'un article de cette vente a été retiré ou désactivé depuis. Réactivez-le puis touchez « Envoyer maintenant ».';
  if (/CLIENT_INCONNU/.test(brut)) return 'le client de cette vente n’existe plus dans la boutique.';
  if (/LICENCE_EXPIREE/.test(brut)) return 'la licence de la boutique avait expiré au moment de la vente.';
  if (/ACCES_REFUSE/.test(brut)) return 'ce compte n’a plus accès à cette boutique.';
  if (/MODULE_INACTIF/.test(brut)) return 'ce mode de vente (crédit ou prix de gros) n’est plus activé dans la boutique.';
  return messageErreur(err);
}

function majVenteFile(uid, id, changements) {
  ecrireFile(lireFile(uid).map((v) => (v.id === id ? { ...v, ...changements } : v)), uid);
}
function retirerVenteFile(uid, id) {
  ecrireFile(lireFile(uid).filter((v) => v.id !== id), uid);
}

/** Lance l'envoi automatique : au démarrage, au retour du réseau, au retour sur l'application et toutes les 30 s. */
let synchroDemarree = false;
export function demarrerSynchro() {
  if (synchroDemarree) return;
  synchroDemarree = true;
  const essayer = () => { if (lireFile().some((v) => v.etat === 'attente')) envoyerFile().then(annoncerBilan, () => {}); };
  window.addEventListener('online', essayer);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') essayer(); });
  setInterval(essayer, 30000);
  setTimeout(essayer, 1500);
}

function annoncerBilan(bilan) {
  if (!bilan) return;
  if (bilan.envoyees) toast(`${bilan.envoyees} vente${bilan.envoyees > 1 ? 's' : ''} faite${bilan.envoyees > 1 ? 's' : ''} hors connexion envoyée${bilan.envoyees > 1 ? 's' : ''}.`, 'succes', 6000);
  if (bilan.refusees) toast(`${bilan.refusees} vente${bilan.refusees > 1 ? 's' : ''} refusée${bilan.refusees > 1 ? 's' : ''} par le serveur : touchez « Voir » dans le bandeau.`, 'erreur', 9000);
}

/* ======================================================= Bandeau et liste des ventes en attente */

/** Bandeau du compteur (zone du shell) : mis à jour à chaque changement de la file et du réseau. */
export function brancherBandeau(zoneBandeau) {
  if (!zoneBandeau) return;
  const rendre = () => {
    if (!zoneBandeau.isConnected) return;
    const file = lireFile();
    const refusees = file.filter((v) => v.etat === 'refusee').length;
    const n = file.length;
    if (!n && !horsLigne()) { zoneBandeau.innerHTML = ''; return; }
    const texte = n
      ? `${n} vente${n > 1 ? 's' : ''} pas encore envoyée${n > 1 ? 's' : ''}${refusees ? ` · ${refusees} refusée${refusees > 1 ? 's' : ''}` : ''}${horsLigne() ? ' · pas de réseau' : ''}`
      : 'Pas de réseau : vous pouvez vendre, les ventes partiront au retour du réseau.';
    zoneBandeau.innerHTML = `
      <div class="bandeau-hors-ligne ${refusees ? 'avec-refus' : ''}" role="status">
        <span>${icone(refusees ? 'alerte' : 'horloge', 16, 2)} ${esc(texte)}</span>
        ${n ? '<button type="button" class="btn-lien" data-action="voir-attente-hl">Voir</button>' : ''}
      </div>`;
  };
  zoneBandeau.addEventListener('click', (e) => { if (e.target.closest('[data-action="voir-attente-hl"]')) ouvrirVentesEnAttente(); });
  window.addEventListener(EVENEMENT, rendre);
  window.addEventListener('online', rendre);
  window.addEventListener('offline', rendre);
  rendre();
}

/** Fenêtre « Ventes à envoyer » : ordre, montant, état, raison du refus ; Envoyer maintenant, Reçu, Retirer. */
export function ouvrirVentesEnAttente() {
  const { el, fermer } = ouvrirModale({ titre: 'Ventes à envoyer', contenu: '<div data-zone="file-hl"></div>' });
  const zoneFile = el.querySelector('[data-zone="file-hl"]');
  const rendre = () => {
    const file = lireFile();
    if (!file.length) {
      zoneFile.innerHTML = '<p class="discret">Toutes les ventes sont envoyées.</p>';
      return;
    }
    zoneFile.innerHTML = `
      <p class="discret">Ces ventes sont gardées sur ce téléphone, même s’il s’éteint. Elles partent toutes seules dès que le réseau revient.</p>
      <ul class="liste-hl">
        ${file.map((v) => `
          <li class="ligne-hl ${v.etat === 'refusee' ? 'refusee' : ''}">
            <div class="ligne-hl-haut">
              <strong>${esc(v.recu?.numero || 'Vente')}</strong>
              <span>${esc(formatGNF(v.recu?.total || 0))}</span>
            </div>
            <div class="discret">${esc(formatDate(v.params.p_vendue_le || v.cree_le, 'complet'))} · ${esc(v.resume || '')}</div>
            ${v.etat === 'refusee'
              ? `<p class="ligne-hl-raison">${icone('alerte', 14, 2)} Refusée par le serveur : ${esc(v.raison || '')}</p>`
              : `<p class="discret">En attente d’envoi${v.derniere_erreur ? ` (dernier essai : ${esc(v.derniere_erreur)})` : ''}</p>`}
            <div class="ligne-hl-actions">
              <button type="button" class="btn btn-secondaire btn-petit" data-recu-hl="${esc(v.id)}">Reçu</button>
              ${v.etat === 'refusee' ? `<button type="button" class="btn-lien" data-retirer-hl="${esc(v.id)}">Retirer…</button>` : ''}
            </div>
          </li>`).join('')}
      </ul>
      <button type="button" class="btn btn-primaire btn-bloc" data-action="envoyer-hl">Envoyer maintenant</button>`;
  };
  const surChangement = () => { if (el.isConnected) rendre(); else window.removeEventListener(EVENEMENT, surChangement); };
  window.addEventListener(EVENEMENT, surChangement);
  el.addEventListener('click', async (e) => {
    const bouton = e.target.closest('[data-action="envoyer-hl"]');
    if (bouton) {
      if (horsLigne()) { toast('Pas de réseau pour l’instant : les ventes partiront toutes seules au retour du réseau.', 'info', 6000); return; }
      bouton.disabled = true;
      const bilan = await envoyerFile({ forcer: true });
      annoncerBilan(bilan);
      if (bilan.session) toast('Votre session a expiré : reconnectez-vous pour envoyer les ventes (elles restent sur ce téléphone).', 'erreur', 9000);
      else if (!bilan.envoyees && !bilan.refusees && bilan.reste) toast('Envoi impossible pour l’instant. Réessayez dans un moment.', 'erreur');
      if (el.isConnected) rendre();
      return;
    }
    const recu = e.target.closest('[data-recu-hl]');
    if (recu) {
      const v = lireFile().find((x) => x.id === recu.dataset.recuHl);
      if (v) {
        const { imprimerRecuVente } = await import('./recu.js');
        imprimerRecuVente({ ...v.recu, client: v.recu.client?.nom || v.recu.client || null, vendeur: v.recu.vendeur || etat.membre?.nom }, { mentions: ['Vente hors connexion — numéro définitif à l’envoi'] });
      }
      return;
    }
    const retirer = e.target.closest('[data-retirer-hl]');
    if (retirer) {
      const v = lireFile().find((x) => x.id === retirer.dataset.retirerHl);
      if (!v) return;
      const ok = await confirmer(`La vente ${v.recu?.numero || ''} de ${formatGNF(v.recu?.total || 0)} n’a jamais été enregistrée par le serveur (${v.raison || 'refusée'}). La retirer de ce téléphone ? Elle ne comptera dans aucun chiffre.`,
        { libelleOk: 'Retirer la vente', danger: true });
      if (ok) { retirerVenteFile(uidCourant(), v.id); toast('Vente retirée de ce téléphone.', 'info'); }
    }
  });
  rendre();
  return { el, fermer };
}

/** Numéro provisoire d'une vente faite sans réseau (affiché sur le reçu) : HL-JJMM-HHMM-xx. */
export function numeroProvisoire(date = new Date()) {
  const d = (n) => String(n).padStart(2, '0');
  return `HL-${d(date.getDate())}${d(date.getMonth() + 1)}-${d(date.getHours())}${d(date.getMinutes())}-${Math.random().toString(36).slice(2, 4).toUpperCase()}`;
}

