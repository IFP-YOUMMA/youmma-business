/**
 * cloture.js — Onglet « Clôture » de « Caisse & ventes » : ouverture de la caisse avec le fond du matin, entrées et
 * sorties d'argent avec motif, comptage à l'aveugle, explication de l'écart, historique et rapport imprimable.
 *
 * Droits (contrôlés par le serveur, fonctions caisse_*) :
 *  - tout membre ouvre la caisse, note une entrée ou une sortie, compte et ferme ;
 *  - le montant attendu n'est envoyé qu'au gérant et au propriétaire : le vendeur ne le voit jamais, même en
 *    interrogeant le serveur ; il voit l'écart seulement après avoir validé son comptage, qui ne change plus ;
 *  - historique complet, rapport et corrections : gérant et propriétaire.
 * Une clôture ne se modifie ni ne se supprime : une correction s'ajoute, datée et signée.
 *
 * #/cloture : la caisse du jour et l'historique · #/cloture/<id> : le rapport (gérant, propriétaire).
 */
import { sb } from './supabase.js';
import { etat } from './state.js';
import { naviguer } from './router.js';
import { poserOngletsVente } from './onglets-vente.js';
import { etatCaisse, memoriserEtatCaisse } from './caisse-jour.js';
import { documentClotureHTML, imprimerClotureA4, imprimerClotureTicket } from './cloture-impression.js';
import {
  esc, icone, toast, confirmer, ouvrirModale, boutonOccupe, messageErreur, formatGNF, formatDate, formaterSaisieMontant
} from './utils.js';

/** « + 20 000 GNF », « − 9 000 GNF », « 0 GNF ». */
export const signeGNF = (n) => `${Number(n) > 0 ? '+ ' : Number(n) < 0 ? '− ' : ''}${formatGNF(Math.abs(Number(n) || 0))}`;
const classeEcart = (n) => (Number(n) < 0 ? 'texte-danger' : Number(n) > 0 ? 'texte-alerte' : 'texte-succes');
const texteEcart = (n) => (Number(n) === 0 ? 'Caisse juste' : Number(n) < 0 ? `Il manque ${formatGNF(-n)}` : `${formatGNF(n)} en trop`);

export function afficherCloture(conteneur, params) {
  const id = params.get('id');
  if (id) return afficherRapport(conteneur, id);
  return afficherJournee(conteneur);
}

/* ======================================================================= La caisse du jour */

function afficherJournee(conteneur) {
  const boutique = etat.boutique;
  const s = { etat: null, historique: null, occupe: false };

  conteneur.innerHTML = `
    <div class="page page-cloture">
      <header class="page-entete">
        <div class="page-titres"><h1>Caisse du jour</h1></div>
      </header>
      <section class="carte cl-carte" data-zone="caisse"><span class="squelette" style="height:22px;width:60%"></span><span class="squelette" style="height:48px"></span></section>
      <section class="carte cl-historique">
        <h2>Historique des clôtures</h2>
        <div data-zone="historique"><span class="squelette" style="height:18px"></span></div>
      </section>
    </div>`;
  poserOngletsVente(conteneur, 'cloture');
  const zone = (nom) => conteneur.querySelector(`[data-zone="${nom}"]`);

  /* ---------------- Rendu de la carte principale */

  function render() {
    const e = s.etat;
    const c = e?.caisse;
    if (!e) { zone('caisse').innerHTML = `<p class="bloc-erreur">${icone('alerte', 18, 2)} La caisse n’est pas encore disponible sur ce serveur.</p>`; return; }
    if (!c) return renderFermee(e);
    if (c.statut === 'comptee') return renderAExpliquer(e, c);
    return renderOuverte(e, c);
  }

  function renderFermee(e) {
    const d = e.derniere;
    zone('caisse').innerHTML = `
      <h2>Aucune caisse ouverte</h2>
      <form class="cl-form" data-form="ouvrir" novalidate>
        <div class="champ">
          <label for="cl-fond">Fond de caisse du matin (GNF)</label>
          <input id="cl-fond" class="input input-montant" type="text" inputmode="numeric" autocomplete="off" placeholder="0" data-ref="montant">
          <span class="aide">L’argent déjà dans le tiroir avant la première vente (0 s’il est vide).</span>
        </div>
        <p class="erreur-form" role="alert" hidden></p>
        <button type="submit" class="btn btn-primaire btn-grand">Ouvrir la caisse</button>
      </form>
      ${d ? `<p class="discret">Dernière clôture : ${esc(d.numero)}, le ${esc(formatDate(d.fermee_le, 'complet'))}${d.ecart !== null && d.ecart !== undefined ? ` · <span class="${classeEcart(d.ecart)}">${esc(texteEcart(d.ecart))}</span>` : ''}</p>` : ''}`;
    brancherMontant(zone('caisse').querySelector('[data-form="ouvrir"]'), async (fond) => {
      const { data, error } = await sb.rpc('ouvrir_caisse', { p_boutique: boutique.id, p_fond: fond });
      if (error) throw error;
      appliquerEtat(data);
      toast(`Caisse ${data?.caisse?.numero || ''} ouverte avec ${formatGNF(fond)}.`, 'succes');
    }, { zeroPermis: true });
  }

  function renderOuverte(e, c) {
    const detail = c.detail;
    zone('caisse').innerHTML = `
      <div class="cl-entete">
        <div>
          <h2>Caisse ouverte · ${esc(c.numero)}</h2>
          <span class="discret">Ouverte à ${esc(formatDate(c.ouverte_le, 'heure'))} le ${esc(formatDate(c.ouverte_le, 'court'))} par ${esc(c.ouverte_par)} · fond ${formatGNF(c.fond)}</span>
        </div>
        <div class="cl-actions">
          <button type="button" class="btn btn-secondaire" data-action="entree">${icone('plus', 18, 2.4)} Entrée d’argent</button>
          <button type="button" class="btn btn-secondaire" data-action="sortie">− Sortie d’argent</button>
        </div>
      </div>
      <div>
        <h3 class="cl-sous-titre">Entrées et sorties</h3>
        ${mouvementsHTML(c.mouvements)}
      </div>
      ${e.responsable && detail ? `
        <div class="cl-attendu">
          <div class="cl-attendu-total"><span>Espèces attendues en ce moment</span><strong>${formatGNF(c.attendu)}</strong></div>
          ${detailHTML(detail)}
          <span class="aide">Visible seulement par le gérant et le propriétaire. Le vendeur compte sans voir ce montant.</span>
        </div>` : ''}
      <button type="button" class="btn btn-primaire btn-grand" data-action="fermer">Fermer la caisse</button>`;
  }

  function renderAExpliquer(e, c) {
    if (!c.peut_expliquer) {
      zone('caisse').innerHTML = `
        <h2>Caisse ${esc(c.numero)} : comptage validé</h2>
        <p>Comptée par ${esc(c.comptee_par || '—')} à ${esc(formatDate(c.comptee_le, 'heure'))}. Elle attend l’explication de l’écart par cette personne, le gérant ou le propriétaire.</p>`;
      return;
    }
    zone('caisse').innerHTML = `
      <h2>Caisse ${esc(c.numero)} : il y a un écart</h2>
      <div class="cl-resultat">
        <div><span>Argent compté</span><strong>${formatGNF(c.compte)}</strong></div>
        ${e.responsable ? `<div><span>Espèces attendues</span><strong>${formatGNF(c.attendu)}</strong></div>` : ''}
        <div class="cl-resultat-ecart"><span>Écart</span><strong class="${classeEcart(c.ecart)}">${signeGNF(c.ecart)}</strong></div>
      </div>
      <p class="cl-verrou">${icone('cadenas', 16, 2)} Le montant compté est enregistré : il ne peut plus être changé.</p>
      <form class="cl-form" data-form="expliquer" novalidate>
        <div class="champ">
          <label for="cl-explication">Expliquez l’écart (obligatoire)</label>
          <textarea id="cl-explication" class="input" rows="3" maxlength="500" placeholder="Ex. monnaie rendue en trop à un client" data-ref="texte"></textarea>
        </div>
        <p class="erreur-form" role="alert" hidden></p>
        <button type="submit" class="btn btn-primaire btn-grand">Enregistrer l’explication et fermer</button>
      </form>`;
    const form = zone('caisse').querySelector('[data-form="expliquer"]');
    const zoneErreur = form.querySelector('.erreur-form');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const texte = form.querySelector('[data-ref="texte"]').value.trim();
      if (texte.length < 5) { zoneErreur.textContent = 'Écrivez une explication d’au moins quelques mots.'; zoneErreur.hidden = false; return; }
      const bouton = form.querySelector('[type=submit]');
      boutonOccupe(bouton, true, 'Enregistrement…');
      const { data, error } = await sb.rpc('expliquer_ecart', { p_caisse: c.id, p_explication: texte });
      boutonOccupe(bouton, false);
      if (error) { zoneErreur.textContent = messageErreur(error); zoneErreur.hidden = false; if (/PAS_A_EXPLIQUER/.test(error.message)) recharger(); return; }
      appliquerEtat(data);
      toast(`Caisse ${c.numero} fermée.`, 'succes');
      chargerHistorique();
    });
  }

  const mouvementsHTML = (liste) => (liste?.length ? `
    <ul class="cl-mouvements">
      ${liste.map((m) => `
        <li>
          <span class="discret">${esc(formatDate(m.le, 'heure'))}</span>
          <span class="cl-mvt-motif">${esc(m.motif)} <span class="discret">· ${esc(m.par)}</span></span>
          <strong class="${m.type === 'entree' ? 'texte-succes' : 'texte-danger'}">${m.type === 'entree' ? '+' : '−'} ${formatGNF(m.montant)}</strong>
        </li>`).join('')}
    </ul>` : '<p class="discret">Aucune entrée ni sortie pour l’instant.</p>');

  /* ---------------- Actions */

  async function mouvement(type) {
    const c = s.etat?.caisse;
    if (!c) return;
    const { el, fermer } = ouvrirModale({
      titre: type === 'entree' ? 'Entrée d’argent' : 'Sortie d’argent',
      contenu: `
        <form class="form-modale" novalidate>
          ${type === 'entree' ? '<p class="discret" data-ref="note-vente">Pour une vente, utilisez l’onglet Caisse.</p>' : ''}
          <div class="champ">
            <label for="cl-mvt-montant">Montant (GNF)</label>
            <input id="cl-mvt-montant" class="input input-montant" type="text" inputmode="numeric" autocomplete="off" placeholder="0" data-ref="montant">
          </div>
          <div class="champ">
            <label for="cl-mvt-motif">Motif (obligatoire)</label>
            <input id="cl-mvt-motif" class="input" type="text" maxlength="200" placeholder="${type === 'entree' ? 'Ex. apport du patron pour la monnaie' : 'Ex. achat de sacs, remise au patron'}" data-ref="motif">
          </div>
          <p class="erreur-form" role="alert" hidden></p>
          <div class="modale-actions">
            <button type="button" class="btn btn-secondaire" data-fermer>Annuler</button>
            <button type="submit" class="btn btn-primaire">Enregistrer</button>
          </div>
        </form>`
    });
    const form = el.querySelector('form');
    let montant = null;
    form.querySelector('[data-ref="montant"]').addEventListener('input', (ev) => { montant = formaterSaisieMontant(ev.target); });
    const zoneErreur = form.querySelector('.erreur-form');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const motif = form.querySelector('[data-ref="motif"]').value.trim();
      if (!(montant > 0)) { zoneErreur.textContent = 'Indiquez un montant supérieur à 0.'; zoneErreur.hidden = false; return; }
      if (motif.length < 3) { zoneErreur.textContent = 'Indiquez le motif.'; zoneErreur.hidden = false; return; }
      const bouton = form.querySelector('[type=submit]');
      boutonOccupe(bouton, true, 'Enregistrement…');
      const { data, error } = await sb.rpc('mouvement_caisse', { p_caisse: c.id, p_type: type, p_montant: montant, p_motif: motif });
      boutonOccupe(bouton, false);
      if (error) { zoneErreur.textContent = messageErreur(error); zoneErreur.hidden = false; return; }
      fermer();
      appliquerEtat(data);
      toast(`${type === 'entree' ? 'Entrée' : 'Sortie'} de ${formatGNF(montant)} notée.`, 'succes');
    });
  }

  function fermerCaisse() {
    const c = s.etat?.caisse;
    if (!c) return;
    const { el, fermer } = ouvrirModale({
      titre: 'Fermer la caisse',
      contenu: `
        <form class="form-modale" novalidate>
          <p class="texte-modale">Comptez tout l’argent du tiroir, billets et pièces, puis écrivez le total.</p>
          <div class="champ">
            <label for="cl-compte">Argent compté (GNF)</label>
            <input id="cl-compte" class="input input-montant input-montant-grand" type="text" inputmode="numeric" autocomplete="off" placeholder="0" data-ref="montant">
          </div>
          <p class="aide">Une fois validé, ce montant ne pourra plus être changé.</p>
          <p class="erreur-form" role="alert" hidden></p>
          <div class="modale-actions">
            <button type="button" class="btn btn-secondaire" data-fermer>Annuler</button>
            <button type="submit" class="btn btn-primaire">Valider le comptage</button>
          </div>
        </form>`
    });
    const form = el.querySelector('form');
    let montant = null;
    form.querySelector('[data-ref="montant"]').addEventListener('input', (ev) => { montant = formaterSaisieMontant(ev.target); });
    const zoneErreur = form.querySelector('.erreur-form');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      if (montant === null) { zoneErreur.textContent = 'Écrivez le montant compté (0 si le tiroir est vide).'; zoneErreur.hidden = false; return; }
      const saisi = montant;
      fermer();
      const ok = await confirmer(`Vous avez compté ${formatGNF(saisi)}. Ce montant sera enregistré et ne pourra plus être changé.`, { titre: 'Valider le comptage', libelleOk: 'Valider' });
      if (!ok) return fermerCaisse();
      const { data, error } = await sb.rpc('compter_caisse', { p_caisse: c.id, p_compte: saisi });
      if (error) {
        toast(messageErreur(error), 'erreur', 6000);
        if (/DEJA_COMPTEE/.test(error.message)) recharger();
        return;
      }
      if (data.statut === 'fermee') toast(`Caisse juste : ${formatGNF(saisi)}. Caisse ${data.numero} fermée.`, 'succes', 6000);
      await recharger();
      chargerHistorique();
    });
  }

  /* ---------------- Historique */

  function renderHistorique() {
    const liste = s.historique;
    const resp = s.etat?.responsable;
    if (!liste) return;
    if (!liste.length) { zone('historique').innerHTML = `<p class="discret">${resp ? 'Aucune clôture pour l’instant.' : 'Vous n’avez encore fermé aucune caisse.'}</p>`; return; }
    zone('historique').innerHTML = `
      <ul class="cl-liste">
        ${liste.map((h) => {
          const corrige = h.nb_corrections > 0 && h.ecart_corrige !== h.ecart;
          const contenu = `
            <span class="cl-liste-num"><strong>${esc(h.numero)}</strong><span class="discret">${esc(formatDate(h.ouverte_le, 'court'))} · ${esc(h.comptee_par !== '—' ? h.comptee_par : h.ouverte_par)}</span></span>
            <span class="cl-liste-montant">${h.compte !== null && h.compte !== undefined ? formatGNF(h.compte) : '<span class="discret">en cours</span>'}</span>
            <span class="cl-liste-ecart">${h.ecart !== null && h.ecart !== undefined ? `<strong class="${classeEcart(h.ecart)}">${esc(signeGNF(h.ecart))}</strong>${corrige ? `<span class="discret">corrigé : ${esc(signeGNF(h.ecart_corrige))}</span>` : ''}` : ''}
              ${h.change_depuis ? '<span class="texte-alerte petit">une opération a changé depuis</span>' : ''}</span>`;
          return `<li>${resp && h.statut !== 'ouverte' ? `<a class="cl-liste-ligne" href="#/cloture/${encodeURIComponent(h.id)}">${contenu}<span aria-hidden="true">›</span></a>` : `<div class="cl-liste-ligne">${contenu}</div>`}</li>`;
        }).join('')}
      </ul>`;
  }

  /* ---------------- Données */

  function appliquerEtat(data) {
    s.etat = data;
    memoriserEtatCaisse(boutique.id, data);
    render();
  }

  async function recharger() {
    try { appliquerEtat(await etatCaisse(boutique.id, { force: true })); } catch (err) {
      zone('caisse').innerHTML = `<p class="bloc-erreur">${icone('alerte', 18, 2)} ${esc(messageErreur(err))}</p>`;
    }
  }

  async function chargerHistorique() {
    const { data, error } = await sb.rpc('historique_caisses', { p_boutique: boutique.id, p_limite: 60 });
    if (error) { zone('historique').innerHTML = `<p class="bloc-erreur">${esc(messageErreur(error))}</p>`; return; }
    s.historique = data || [];
    renderHistorique();
  }

  conteneur.addEventListener('click', (ev) => {
    const action = ev.target.closest('[data-action]')?.dataset.action;
    if (action === 'entree' || action === 'sortie') mouvement(action);
    else if (action === 'fermer') fermerCaisse();
  });

  recharger().then(chargerHistorique);
}

/** Tableau du calcul des espèces (gérant, propriétaire). */
export function detailHTML(d) {
  const lignes = [
    ['Fond de caisse', d.fond, ''],
    ['Ventes en espèces', d.ventes_especes, '+'],
    ['Crédits encaissés en espèces', d.credits_especes, '+'],
    ['Versements chantier en espèces', d.chantier_especes, '+'],
    ['Entrées d’argent', d.entrees, '+'],
    ['Sorties d’argent', d.sorties, '−'],
    ['Dépenses payées en espèces', d.depenses_especes, '−']
  ];
  return `
    <table class="cl-detail">
      <tbody>
        ${lignes.map(([libelle, montant, signe]) => `<tr><td>${esc(libelle)}</td><td class="droite">${signe ? `${signe} ` : ''}${formatGNF(montant)}</td></tr>`).join('')}
        <tr class="cl-detail-total"><td>Espèces attendues</td><td class="droite">${formatGNF(d.attendu)}</td></tr>
      </tbody>
    </table>`;
}

/** Champ montant + bouton : appelle action(montant) ; affiche l'erreur du serveur en clair. */
function brancherMontant(form, action, { zeroPermis = false } = {}) {
  let montant = null;
  const champ = form.querySelector('[data-ref="montant"]');
  const zoneErreur = form.querySelector('.erreur-form');
  champ.addEventListener('input', () => { montant = formaterSaisieMontant(champ); });
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const valeur = montant === null && zeroPermis ? 0 : montant;
    if (valeur === null || (!zeroPermis && !(valeur > 0))) { zoneErreur.textContent = 'Indiquez un montant.'; zoneErreur.hidden = false; return; }
    const bouton = form.querySelector('[type=submit]');
    boutonOccupe(bouton, true, 'Enregistrement…');
    try { await action(valeur); } catch (err) { zoneErreur.textContent = messageErreur(err); zoneErreur.hidden = false; } finally { if (bouton.isConnected) boutonOccupe(bouton, false); }
  });
}

/* ======================================================================= Rapport d'une clôture */

function afficherRapport(conteneur, id) {
  const s = { r: null };
  conteneur.innerHTML = `<div class="page page-releve"><div class="releve-outils"><a class="lien-retour" href="#/cloture">← Caisse du jour</a></div><div class="releve-cadre" data-zone="doc"><span class="squelette" style="height:300px"></span></div></div>`;

  function render() {
    const r = s.r;
    const fermee = r.statut === 'fermee';
    conteneur.innerHTML = `
      <div class="page page-releve">
        <div class="releve-outils">
          <a class="lien-retour" href="#/cloture">← Caisse du jour</a>
          ${r.change_depuis ? `<p class="bandeau-devis bandeau-devis-alerte">Une vente, un paiement ou une dépense de cette période a changé après la clôture (par exemple une vente annulée). Recalculé aujourd’hui : ${formatGNF(r.attendu_recalcule)} au lieu de ${formatGNF(r.attendu)}. La clôture, elle, ne change pas : ajoutez une correction si besoin.</p>` : ''}
          <div class="rapport-actions">
            <button type="button" class="btn btn-secondaire" data-action="a4" ${fermee ? '' : 'disabled'}>${icone('imprimante', 18, 2)} Imprimer A4</button>
            <button type="button" class="btn btn-secondaire" data-action="ticket" ${fermee ? '' : 'disabled'}>${icone('imprimante', 18, 2)} Ticket 80 mm</button>
            <button type="button" class="btn btn-secondaire" data-action="corriger" ${fermee ? '' : 'disabled'}>Ajouter une correction</button>
          </div>
          <p class="aide">Pour un PDF : « Imprimer », puis choisissez « Enregistrer en PDF ».${fermee ? '' : ' La caisse n’est pas encore fermée.'}</p>
        </div>
        <div class="releve-cadre">${documentClotureHTML(r)}</div>
      </div>`;
  }

  async function charger() {
    const { data, error } = await sb.rpc('rapport_caisse', { p_caisse: id });
    if (error) {
      conteneur.querySelector('[data-zone="doc"], .releve-cadre').innerHTML = `<p class="bloc-erreur">${esc(messageErreur(error))}</p>`;
      return;
    }
    s.r = data;
    render();
  }

  function corriger() {
    const { el, fermer } = ouvrirModale({
      titre: `Correction de ${s.r.numero}`,
      contenu: `
        <form class="form-modale" novalidate>
          <p class="texte-modale">La clôture ne change pas : la correction s’ajoute en dessous, avec votre nom et la date.</p>
          <div class="segments segments-cadre" role="group" aria-label="Sens">
            <button type="button" class="segment actif" data-sens="1" aria-pressed="true">Ajoute à l’écart (+)</button>
            <button type="button" class="segment" data-sens="-1" aria-pressed="false">Retire de l’écart (−)</button>
          </div>
          <div class="champ">
            <label for="cl-cor-montant">Montant (GNF)</label>
            <input id="cl-cor-montant" class="input input-montant" type="text" inputmode="numeric" autocomplete="off" placeholder="0" data-ref="montant">
          </div>
          <div class="champ">
            <label for="cl-cor-motif">Motif (obligatoire)</label>
            <input id="cl-cor-motif" class="input" type="text" maxlength="500" placeholder="Ex. sortie de 9 000 pour le transport, oubliée" data-ref="motif">
          </div>
          <p class="erreur-form" role="alert" hidden></p>
          <div class="modale-actions">
            <button type="button" class="btn btn-secondaire" data-fermer>Annuler</button>
            <button type="submit" class="btn btn-primaire">Ajouter la correction</button>
          </div>
        </form>`
    });
    const form = el.querySelector('form');
    let montant = null; let sens = 1;
    form.querySelector('[data-ref="montant"]').addEventListener('input', (ev) => { montant = formaterSaisieMontant(ev.target); });
    form.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-sens]');
      if (!b) return;
      sens = Number(b.dataset.sens);
      form.querySelectorAll('[data-sens]').forEach((x) => { x.classList.toggle('actif', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    });
    const zoneErreur = form.querySelector('.erreur-form');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const motif = form.querySelector('[data-ref="motif"]').value.trim();
      if (!(montant > 0)) { zoneErreur.textContent = 'Indiquez un montant supérieur à 0.'; zoneErreur.hidden = false; return; }
      if (motif.length < 5) { zoneErreur.textContent = 'Expliquez la correction.'; zoneErreur.hidden = false; return; }
      const bouton = form.querySelector('[type=submit]');
      boutonOccupe(bouton, true, 'Enregistrement…');
      const { data, error } = await sb.rpc('corriger_caisse', { p_caisse: id, p_montant: sens * montant, p_motif: motif });
      boutonOccupe(bouton, false);
      if (error) { zoneErreur.textContent = messageErreur(error); zoneErreur.hidden = false; return; }
      fermer();
      s.r = data;
      render();
      toast('Correction ajoutée.', 'succes');
    });
  }

  conteneur.addEventListener('click', (ev) => {
    const action = ev.target.closest('[data-action]')?.dataset.action;
    if (!s.r) return;
    if (action === 'a4') imprimerClotureA4();
    else if (action === 'ticket') imprimerClotureTicket(s.r);
    else if (action === 'corriger') corriger();
  });

  charger().catch((err) => { toast(messageErreur(err), 'erreur'); naviguer('cloture'); });
}
