/**
 * licence.js — « Mon abonnement » (#/licence) : un seul tarif par boutique et par mois (réglé par
 * l'administrateur), carte verte avec les jours restants, ce qui est inclus, bouton « Payer »
 * (ChapChap Pay : Orange Money, MTN MoMo, carte) et historique des paiements.
 *
 * Le téléphone ne décide jamais qu'un paiement a réussi : au retour de ChapChap Pay
 * (#/licence?paiement=<id>), il demande à la fonction serveur « abonnement-chapchap » de
 * VÉRIFIER auprès de ChapChap Pay, puis affiche ce que le serveur a enregistré.
 * Données : mon_abonnement (état, tarif, historique pour le propriétaire et le gérant).
 */
import { sb } from './supabase.js';
import { etat } from './state.js';
import { chargerEtatLicence, lienSupport } from './plateforme.js';
import { esc, icone, toast, formatGNF, formatDate, messageErreur, boutonOccupe } from './utils.js';

const DUREES = [1, 3, 6, 12];
const ETATS = {
  active: { libelle: 'Active', classe: 'ok' },
  grace: { libelle: 'Délai de grâce', classe: 'grace' },
  lecture_seule: { libelle: 'Lecture seule', classe: 'fin' },
  suspendue: { libelle: 'Suspendue', classe: 'fin' }
};
const STATUTS = {
  valide: ['Payé', 'valide'],
  en_attente: ['En attente', 'attente'],
  a_valider: ['À valider par YOUMMA', 'attente'],
  echoue: ['Échoué', 'echoue'],
  refuse: ['Refusé', 'echoue']
};
const MODES = { chapchap: 'En ligne', orange_money: 'Orange Money', mtn_momo: 'MTN MoMo', especes: 'Espèces', virement: 'Virement', offert: 'Offert' };
const MESSAGES = {
  ACCES_REFUSE: 'Seuls le propriétaire et le gérant peuvent payer l’abonnement.',
  BOUTIQUE_SUSPENDUE: 'La boutique est suspendue : contactez YOUMMA.',
  TROP_DE_DEMANDES: 'Trop de tentatives en une heure. Réessayez un peu plus tard.',
  CLE_CHAPCHAP_MANQUANTE: 'Le paiement en ligne n’est pas encore ouvert. Contactez YOUMMA pour payer autrement.',
  PAIEMENT_EN_LIGNE_FERME: 'Le paiement en ligne n’est pas encore ouvert pour cette boutique. Payez par WhatsApp YOUMMA.',
  CHAPCHAP_INDISPONIBLE: 'ChapChap Pay ne répond pas pour le moment. Réessayez dans quelques minutes.',
  SESSION: 'Votre connexion a expiré : reconnectez-vous.'
};

export const prixAnnuel = (f) => Number(f.prix_mois || 0) * 12;
const libDuree = (m) => (m === 12 ? '12 mois' : `${m} mois`);

/** Erreur renvoyée par la fonction serveur : son code ({ erreur }) si possible. */
async function codeErreur(error) {
  try { const corps = await error?.context?.json?.(); if (corps?.erreur) return corps.erreur; } catch { /* réponse illisible */ }
  return navigator.onLine === false ? 'RESEAU' : 'ERREUR';
}
const texteErreur = (code) => MESSAGES[code] || (code === 'RESEAU' ? 'Pas de réseau : réessayez quand la connexion revient.' : 'Une erreur est survenue. Réessayez.');

export function afficherLicence(conteneur, params) {
  const boutique = etat.boutique;
  const s = { infos: null, duree: 1, retour: params?.get?.('paiement') || null };
  conteneur.innerHTML = `
    <div class="page page-licence page-abonnement">
      <header class="page-titres">
        <a class="lien-retour" href="#/parametres">← Paramètres</a>
        <h1>Mon abonnement</h1>
        <span>${esc(boutique.nom)}</span>
      </header>
      <div data-zone="retour"></div>
      <section class="ab-carte" data-zone="carte"><span class="squelette" style="height:120px"></span></section>
      <section class="carte section-parametres" data-zone="payer" hidden></section>
      <section class="carte section-parametres" data-zone="inclus"></section>
      <section class="carte section-parametres" data-zone="historique" hidden></section>
    </div>`;
  const zone = (n) => conteneur.querySelector(`[data-zone="${n}"]`);

  function renderCarte() {
    const i = s.infos; const l = i.licence || {};
    const st = ETATS[l.etat] || ETATS.active;
    const jours = Number(l.jours_restants);
    const essai = (l.formule || boutique.licence_formule) === 'essai';
    const titre = l.etat === 'active' ? `${Math.max(jours, 0)} jour${jours > 1 ? 's' : ''}` : st.libelle;
    const sous = l.etat === 'active'
      ? `${essai ? 'd’essai gratuit' : 'd’abonnement'} · jusqu’au ${esc(formatDate(l.fin, 'court'))}`
      : l.etat === 'grace' ? `Payez avant le ${esc(formatDate(l.fin_grace, 'court'))} pour continuer à vendre`
        : l.etat === 'suspendue' ? esc(l.motif_suspension || 'Contactez YOUMMA') : 'Vos données sont gardées. Payez pour vendre à nouveau.';
    zone('carte').className = `ab-carte ab-${st.classe}`;
    zone('carte').innerHTML = `
      <div class="ab-carte-haut"><span class="ab-pastille">${esc(essai && l.etat === 'active' ? 'Essai' : st.libelle)}</span><span class="ab-prix">${formatGNF(i.prix_mois)} <small>/ mois</small></span></div>
      <strong class="ab-jours">${titre}</strong>
      <span class="ab-sous">${sous}</span>`;
  }

  function renderInclus() {
    const i = s.infos;
    zone('inclus').innerHTML = `
      <h2>Ce qui est inclus</h2>
      <ul class="ab-inclus">
        ${[
          'Tous les modules de l’application, sans option à payer en plus',
          'Vendeurs et gérants sans limite',
          `${i.sms_offerts_mois ? `${i.sms_offerts_mois} SMS offerts chaque mois payé` : 'SMS à recharger selon vos besoins'}`,
          'Vente même sans réseau, reçus, rapports et bilan du jour',
          'Vos données gardées, même après la fin de l’abonnement'
        ].map((t) => `<li>${icone('valide', 18, 2.4)}<span>${esc(t)}</span></li>`).join('')}
      </ul>
      <p class="discret">Un seul tarif : ${formatGNF(i.prix_mois)} par boutique et par mois. Après la date de fin, ${i.grace_jours} jour${i.grace_jours > 1 ? 's' : ''} de délai de grâce, puis lecture seule.</p>`;
  }

  function renderPayer() {
    const i = s.infos;
    const z = zone('payer');
    if (!i.peut_payer) {
      z.hidden = false;
      z.innerHTML = '<p class="discret">Le propriétaire ou le gérant de la boutique peut payer l’abonnement.</p>';
      return;
    }
    if (!i.paiement_en_ligne) {
      // Paiement en ligne pas encore ouvert à cette boutique (mode test ChapChap) : pas de bouton « Payer ».
      z.hidden = false;
      z.innerHTML = `
        <h2>Payer</h2>
        <p class="discret">Le paiement en ligne arrive bientôt. En attendant, YOUMMA active votre abonnement après paiement par Orange Money, MTN MoMo ou espèces.</p>
        <a class="btn btn-secondaire" href="${esc(lienSupport(`Bonjour YOUMMA, je souhaite payer l’abonnement de la boutique « ${boutique.nom} ».`))}" target="_blank" rel="noopener">Payer par WhatsApp YOUMMA</a>`;
      return;
    }
    const montant = Number(i.prix_mois) * s.duree;
    z.hidden = false;
    z.innerHTML = `
      <h2>Payer</h2>
      <div class="segments segments-cadre ab-durees" role="group" aria-label="Durée">
        ${DUREES.map((d) => `<button type="button" class="segment ${d === s.duree ? 'actif' : ''}" data-duree="${d}" aria-pressed="${d === s.duree}">${libDuree(d)}</button>`).join('')}
      </div>
      <p class="ab-total">${libDuree(s.duree)} · <strong>${formatGNF(montant)}</strong></p>
      <button type="button" class="btn btn-primaire btn-grand ab-payer" data-action="payer">Payer ${formatGNF(montant)}</button>
      <p class="discret ab-moyens">Orange Money, MTN MoMo ou carte, sur la page sécurisée de ChapChap Pay. La boutique est activée dès que ChapChap Pay confirme le paiement.</p>
      <a class="lien-discret" href="${esc(lienSupport(`Bonjour YOUMMA, je souhaite payer l’abonnement de la boutique « ${boutique.nom} » (${libDuree(s.duree)}) autrement qu’en ligne.`))}" target="_blank" rel="noopener">Payer autrement (WhatsApp YOUMMA)</a>`;
  }

  function renderHistorique() {
    const h = s.infos.historique;
    const z = zone('historique');
    if (!Array.isArray(h)) { z.hidden = true; return; }
    z.hidden = false;
    z.innerHTML = `<h2>Historique des paiements</h2>${h.length ? `<ul class="ab-historique">${h.map((p) => {
      const [lib, cls] = STATUTS[p.statut] || [p.statut, 'attente'];
      return `<li class="ab-paiement">
        <span class="ab-paiement-textes"><strong>${esc(p.mois ? libDuree(Number(p.mois)) : 'Abonnement')} · ${formatGNF(p.montant)}</strong>
          <span class="discret">${esc(formatDate(p.date, 'court'))} · ${esc(MODES[p.mode] || p.mode)}${p.statut === 'valide' && p.jusqu_au ? ` · jusqu’au ${esc(formatDate(p.jusqu_au, 'court'))}` : ''}${p.sms_offerts ? ` · ${p.sms_offerts} SMS offerts` : ''}</span>
          ${p.motif && p.statut !== 'valide' ? `<span class="ab-motif">${esc(p.motif)}</span>` : ''}</span>
        <span class="ab-statut ab-statut-${cls}">${esc(lib)}</span>
        ${p.statut === 'en_attente' && p.mode === 'chapchap' ? `<button type="button" class="btn btn-secondaire btn-petit" data-verifier="${esc(p.id)}">Vérifier</button>` : ''}
      </li>`;
    }).join('')}</ul>` : '<p class="discret">Aucun paiement pour le moment.</p>'}`;
  }

  function renderRetour(resultat) {
    const z = zone('retour');
    if (!resultat) { z.innerHTML = ''; return; }
    const blocs = {
      attente: ['attente', 'horloge', 'Paiement en cours de vérification', 'ChapChap Pay n’a pas encore confirmé. Si vous avez payé, la boutique sera activée automatiquement dans quelques minutes.', true],
      valide: ['valide', 'valide', 'Paiement confirmé', 'Merci ! Votre abonnement est prolongé.', false],
      echoue: ['echoue', 'alerte', 'Paiement non abouti', 'Aucun montant n’a été pris en compte. Vous pouvez réessayer.', false],
      montant: ['echoue', 'alerte', 'Montant incomplet', 'Le montant reçu ne correspond pas au prix : contactez YOUMMA avec votre reçu ChapChap Pay.', false],
      erreur: ['attente', 'alerte', 'Vérification impossible pour le moment', 'Réessayez dans un instant.', true]
    };
    const [cls, ic, titre, texte, bouton] = blocs[resultat] || blocs.erreur;
    z.innerHTML = `<div class="ab-retour ab-retour-${cls}" role="status">${icone(ic, 22, 2)}<span><strong>${esc(titre)}</strong><span>${esc(texte)}</span></span>
      ${bouton && s.retour ? `<button type="button" class="btn btn-secondaire btn-petit" data-verifier="${esc(s.retour)}">Vérifier</button>` : ''}</div>`;
  }

  function tout() { renderCarte(); renderInclus(); renderPayer(); renderHistorique(); }

  async function charger() {
    const { data, error } = await sb.rpc('mon_abonnement', { p_boutique: boutique.id });
    if (!conteneur.isConnected) return;
    if (error) { zone('carte').innerHTML = `<p class="bloc-erreur">${esc(messageErreur(error))}</p>`; return; }
    s.infos = data;
    tout();
  }

  async function verifier(id, bouton) {
    if (bouton) boutonOccupe(bouton, true, '…');
    const { data, error } = await sb.functions.invoke('abonnement-chapchap', { body: { action: 'verifier', paiement: id } });
    if (bouton?.isConnected) boutonOccupe(bouton, false);
    let r = 'erreur';
    if (!error) {
      const x = data?.resultat;
      r = x === 'valide' || x === 'deja_valide' ? 'valide' : x === 'echoue' || x === 'introuvable_chapchap' ? 'echoue' : x === 'montant_insuffisant' ? 'montant' : x === 'en_attente' ? 'attente' : 'erreur';
    } else if ((await codeErreur(error)) === 'ACCES_REFUSE') { toast(texteErreur('ACCES_REFUSE'), 'erreur'); return; }
    if (id === s.retour || !bouton) renderRetour(r);
    else toast(r === 'valide' ? 'Paiement confirmé.' : r === 'attente' ? 'Toujours en attente chez ChapChap Pay.' : r === 'echoue' ? 'Paiement non abouti.' : 'Vérification impossible pour le moment.', r === 'valide' ? 'succes' : 'info');
    if (r === 'valide') await chargerEtatLicence();
    await charger();
  }

  async function payer(bouton) {
    boutonOccupe(bouton, true, 'Ouverture de ChapChap Pay…');
    const { data, error } = await sb.functions.invoke('abonnement-chapchap', {
      body: { action: 'payer', boutique: boutique.id, mois: s.duree, retour: location.href.split('#')[0] }
    });
    if (error || !data?.url) {
      boutonOccupe(bouton, false);
      toast(texteErreur(error ? await codeErreur(error) : 'ERREUR'), 'erreur', 8000);
      charger();
      return;
    }
    window.location.href = data.url;
  }

  conteneur.addEventListener('click', (e) => {
    const d = e.target.closest('[data-duree]');
    if (d) { s.duree = Number(d.dataset.duree); renderPayer(); return; }
    if (e.target.closest('[data-action="payer"]')) { payer(e.target.closest('button')); return; }
    const v = e.target.closest('[data-verifier]');
    if (v) verifier(v.dataset.verifier, v);
  });

  (async () => {
    await charger();
    if (s.retour && s.infos) { renderRetour('attente'); await verifier(s.retour, null); }
  })();
}
