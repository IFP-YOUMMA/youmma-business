/**
 * bilan.js — « Bilan du jour » (onglet « Jour » de l'écran Rapports) : calculé par le serveur (bilan_jour) à partir de
 * ce qui est enregistré dans l'application, sans caisse à ouvrir ni argent à compter.
 *
 * Droits (contrôlés par le serveur) : propriétaire et gérant ; bénéfice pour le propriétaire seulement.
 * « Autres entrées » : argent reçu qui n'est pas une vente (noter_entree) ; une entrée ne se supprime pas, elle
 * s'annule avec un motif (annuler_entree) et l'annulation reste visible.
 * Impression A4 (zone #zone-bilan, feuille « impression-bilan »), ticket 80 mm (zone #recu), PDF par « Enregistrer en
 * PDF », et partage d'un texte court par WhatsApp.
 */
import { sb } from './supabase.js';
import { etat } from './state.js';
import {
  esc, icone, toast, ouvrirModale, boutonOccupe, messageErreur, formatGNF, formatDate, formatTelephone,
  formaterSaisieMontant, dateISO, decalerDate, capitaliser, logoSymbole, imagesPretes
} from './utils.js';

const MODES = [['especes', 'Espèces'], ['orange_money', 'Orange Money'], ['mtn_momo', 'MTN MoMo']];
const libelleMode = (m) => (MODES.find(([c]) => c === m) || [null, m])[1];
const n = (v) => Number(v) || 0;
const lieu = (b) => [b?.commune, b?.ville].filter(Boolean).join(', ');
const jourLong = (iso) => capitaliser(formatDate(`${iso}T12:00:00Z`, 'long'));
const jourCourt = (iso) => formatDate(`${iso}T12:00:00Z`, 'court');

/** Lignes « argent reçu » : [libellé, montant]. */
function lignesRecu(b) {
  const r = b.recu || {};
  return [
    ['Ventes en espèces', r.ventes_especes],
    ['Ventes Orange Money', r.ventes_orange_money],
    ['Ventes MTN MoMo', r.ventes_mtn_momo],
    ['Crédits remboursés', r.credits_rembourses],
    ['Versements de chantier', r.chantier],
    ['Autres entrées', r.autres_entrees]
  ];
}

/** Lignes « argent sorti » (dépenses par mode de paiement). */
function lignesSorti(b) {
  const s = b.sorti || {};
  return [['Dépenses en espèces', s.especes], ['Dépenses Orange Money', s.orange_money], ['Dépenses MTN MoMo', s.mtn_momo]];
}

/** Texte court à envoyer par WhatsApp (jamais le bénéfice). */
export function texteBilan(b) {
  const v = b.ventes || {};
  return [
    `${b.boutique?.nom || 'Boutique'} · Bilan du ${jourCourt(b.jour)}`,
    `Ventes : ${formatGNF(v.total)} (${n(v.nb)} vente${n(v.nb) > 1 ? 's' : ''})`,
    `Argent reçu : ${formatGNF(b.recu?.total)}`,
    `Argent sorti : ${formatGNF(b.sorti?.total)}`,
    `Reste du jour : ${formatGNF(b.reste)}`,
    ...(n(b.a_encaisser?.total) ? [`Vendu à crédit (à encaisser) : ${formatGNF(b.a_encaisser.total)}`] : []),
    '— YOUMMA Business'
  ].join('\n');
}

export function afficherBilan(conteneur) {
  const s = { jour: dateISO(), bilan: null, jeton: 0 };
  const zone = (nom) => conteneur.querySelector(`[data-zone="${nom}"]`);

  conteneur.innerHTML = `
    <div class="bl">
      <div class="bl-barre-date">
        <button type="button" class="bl-fleche" data-action="veille" aria-label="Jour précédent">${'<span aria-hidden="true">‹</span>'}</button>
        <label class="bl-date">
          <span class="bl-date-texte" data-zone="date-texte"></span>
          <input type="date" class="bl-date-input" data-ref="date" max="${dateISO()}" value="${s.jour}" aria-label="Choisir le jour">
        </label>
        <button type="button" class="bl-fleche" data-action="lendemain" aria-label="Jour suivant">${'<span aria-hidden="true">›</span>'}</button>
      </div>
      <div class="bl-actions">
        <button type="button" class="btn btn-secondaire" data-action="a4">${icone('imprimante', 18, 2)} Imprimer A4</button>
        <button type="button" class="btn btn-secondaire" data-action="ticket">${icone('imprimante', 18, 2)} Ticket 80 mm</button>
        <button type="button" class="btn btn-primaire" data-action="partager">${icone('whatsapp', 18, 2)} Partager</button>
      </div>
      <div class="bl-corps" data-zone="corps"></div>
    </div>`;

  function majBarreDate() {
    zone('date-texte').textContent = s.jour === dateISO() ? `Aujourd’hui · ${jourCourt(s.jour)}` : jourLong(s.jour);
    conteneur.querySelector('[data-ref="date"]').value = s.jour;
    conteneur.querySelector('[data-action="lendemain"]').disabled = s.jour >= dateISO();
  }

  async function charger() {
    majBarreDate();
    const jeton = ++s.jeton;
    zone('corps').innerHTML = '<div class="squelette" style="height:132px;border-radius:18px"></div><div class="squelette" style="height:240px;border-radius:18px;margin-top:12px"></div>';
    const { data, error } = await sb.rpc('bilan_jour', { p_boutique: etat.boutique.id, p_jour: s.jour });
    if (jeton !== s.jeton) return;
    if (error) {
      s.bilan = null;
      const absent = error.code === 'PGRST202' || /bilan_jour/.test(error.message || '');
      zone('corps').innerHTML = `<p class="bloc-erreur">${icone('alerte', 18, 2)} ${absent ? 'Le bilan du jour n’est pas encore installé sur le serveur.' : esc(messageErreur(error))}</p>`;
      return;
    }
    s.bilan = data;
    rendre();
  }

  function ligne(libelle, montant, classe = '') {
    return `<div class="bl-ligne ${classe} ${n(montant) ? '' : 'bl-zero'}"><span>${esc(libelle)}</span><strong>${formatGNF(montant)}</strong></div>`;
  }

  function rendre() {
    const b = s.bilan;
    const v = b.ventes || {};
    const reste = n(b.reste);
    const entrees = b.entrees || [];
    const benef = b.benefice;
    zone('corps').innerHTML = `
      <section class="bl-heros ${reste < 0 ? 'negatif' : ''}" aria-label="Reste du jour">
        <span class="bl-heros-libelle">Reste du jour</span>
        <span class="bl-heros-valeur">${formatGNF(reste)}</span>
        <span class="bl-heros-calcul">Reçu ${formatGNF(b.recu?.total)} − sorti ${formatGNF(b.sorti?.total)}</span>
        <span class="bl-heros-ventes">${icone('panier', 15, 2)} Ventes : <strong>${formatGNF(v.total)}</strong> · ${n(v.nb)} vente${n(v.nb) > 1 ? 's' : ''}</span>
      </section>

      <section class="carte bl-bloc">
        <div class="bl-bloc-titre"><h2>Argent reçu</h2><strong class="texte-succes">${formatGNF(b.recu?.total)}</strong></div>
        ${lignesRecu(b).map(([l, m]) => ligne(l, m)).join('')}
        ${entrees.length ? `<ul class="bl-entrees">${entrees.map((e) => `
          <li class="${e.annulee ? 'annulee' : ''}">
            <div><span class="gras">${esc(e.motif)}</span><span class="discret">${esc(formatDate(e.le, 'heure'))} · ${esc(libelleMode(e.mode))} · ${esc(e.par)}${e.annulee ? ` · annulée par ${esc(e.annulee_par || '—')} : ${esc(e.motif_annulation || '')}` : ''}</span></div>
            <strong>${e.annulee ? '<s>' : '+ '}${formatGNF(e.montant)}${e.annulee ? '</s>' : ''}</strong>
            ${e.annulee ? '' : `<button type="button" class="btn-lien" data-annuler="${esc(e.id)}">Annuler</button>`}
          </li>`).join('')}</ul>` : ''}
        ${b.aujourdhui ? `<button type="button" class="btn btn-secondaire btn-bloc bl-noter" data-action="noter">${icone('plus', 18, 2.4)} Noter une autre entrée</button>` : ''}
      </section>

      <section class="carte bl-bloc">
        <div class="bl-bloc-titre"><h2>Argent sorti</h2><strong class="texte-danger">− ${formatGNF(b.sorti?.total)}</strong></div>
        ${lignesSorti(b).map(([l, m]) => ligne(l, m)).join('')}
        ${n(b.sorti?.nb) ? '' : '<p class="discret">Aucune dépense ce jour-là.</p>'}
      </section>

      <section class="bl-credit ${n(b.a_encaisser?.total) ? '' : 'vide'}">
        <div><span class="bl-credit-libelle">Vendu à crédit · à encaisser</span><span class="discret">Pas compté dans l’argent reçu</span></div>
        <strong>${formatGNF(b.a_encaisser?.total)}${n(b.a_encaisser?.nb_clients) ? ` <span class="discret">· ${n(b.a_encaisser.nb_clients)} client${n(b.a_encaisser.nb_clients) > 1 ? 's' : ''}</span>` : ''}</strong>
      </section>
      ${n(v.chantier) ? `<p class="discret bl-note">Ventes sur compte chantier : ${formatGNF(v.chantier)} (l’argent avait été reçu au moment du versement).</p>` : ''}

      ${benef ? `
      <section class="carte bl-bloc bl-benefice">
        <div class="bl-bloc-titre"><h2>Bénéfice <span class="bl-badge">Propriétaire</span></h2><strong class="${n(benef.benefice) < 0 ? 'texte-danger' : 'texte-succes'}">${formatGNF(benef.benefice)}</strong></div>
        ${ligne('Marge sur les ventes', benef.marge)}
        ${ligne('− Dépenses', benef.depenses)}
        ${n(benef.nb_lignes_sans_prix_achat) ? `<p class="note-alerte">${icone('alerte', 16, 2)} <span>${n(benef.nb_lignes_sans_prix_achat)} ligne${n(benef.nb_lignes_sans_prix_achat) > 1 ? 's' : ''} vendue${n(benef.nb_lignes_sans_prix_achat) > 1 ? 's' : ''} sans prix d’achat, non comptée${n(benef.nb_lignes_sans_prix_achat) > 1 ? 's' : ''} dans la marge.</span></p>` : ''}
      </section>` : ''}

      <section class="carte bl-bloc">
        <h2>Les plus vendus</h2>
        ${(b.top_articles || []).length ? `<ol class="bl-top">${b.top_articles.slice(0, 5).map((a) => `
          <li><span class="bl-top-nom">${esc(a.nom)}</span><span class="discret">× ${esc(String(Number(a.quantite)).replace('.', ','))} ${esc(a.unite || '')}</span><strong>${formatGNF(a.total)}</strong></li>`).join('')}</ol>` : '<p class="discret">Aucune vente ce jour-là.</p>'}
      </section>

      <section class="carte bl-bloc">
        <h2>Par vendeur</h2>
        ${(b.par_vendeur || []).length ? b.par_vendeur.map((x) => `
          <div class="bl-ligne"><span>${esc(x.nom)} <span class="discret">· ${n(x.nb)} vente${n(x.nb) > 1 ? 's' : ''}</span></span><strong>${formatGNF(x.total)}</strong></div>`).join('') : '<p class="discret">Aucune vente ce jour-là.</p>'}
      </section>

      <p class="discret bl-note">Calculé par le serveur à partir des opérations enregistrées. Ventes annulées non comptées.</p>`;
  }

  /* ---------------- Autres entrées */

  function noterEntree() {
    let mode = 'especes';
    let montant = null;
    const { el, fermer } = ouvrirModale({
      titre: 'Noter une autre entrée',
      contenu: `
        <form class="form-modale" novalidate>
          <p class="discret">Argent reçu qui n’est pas une vente : apport du patron, remboursement d’un fournisseur… Pour une vente, utilisez l’onglet Caisse.</p>
          <div class="champ">
            <label for="bl-montant">Montant (GNF)</label>
            <input id="bl-montant" class="input input-montant" type="text" inputmode="numeric" autocomplete="off" placeholder="0" data-ref="montant">
          </div>
          <div class="champ">
            <span class="etiquette" id="bl-mode">Reçu en</span>
            <div class="puces" role="group" aria-labelledby="bl-mode">
              ${MODES.map(([c, l]) => `<button type="button" class="puce ${c === mode ? 'active' : ''}" data-mode="${c}" aria-pressed="${c === mode}">${esc(l)}</button>`).join('')}
            </div>
          </div>
          <div class="champ">
            <label for="bl-motif">Motif (obligatoire)</label>
            <input id="bl-motif" class="input" type="text" maxlength="200" placeholder="Ex. apport du patron pour la monnaie" data-ref="motif">
          </div>
          <p class="erreur-form" role="alert" hidden></p>
          <div class="modale-actions">
            <button type="button" class="btn btn-secondaire" data-fermer>Annuler</button>
            <button type="submit" class="btn btn-primaire">Enregistrer</button>
          </div>
        </form>`
    });
    const form = el.querySelector('form');
    const erreur = form.querySelector('.erreur-form');
    form.querySelector('[data-ref="montant"]').addEventListener('input', (ev) => { montant = formaterSaisieMontant(ev.target); });
    form.addEventListener('click', (ev) => {
      const puce = ev.target.closest('[data-mode]');
      if (!puce) return;
      mode = puce.dataset.mode;
      form.querySelectorAll('[data-mode]').forEach((p) => { p.classList.toggle('active', p === puce); p.setAttribute('aria-pressed', String(p === puce)); });
    });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const motif = form.querySelector('[data-ref="motif"]').value.trim();
      if (!(montant > 0)) { erreur.textContent = 'Indiquez un montant supérieur à 0.'; erreur.hidden = false; return; }
      if (motif.length < 3) { erreur.textContent = 'Indiquez le motif.'; erreur.hidden = false; return; }
      const bouton = form.querySelector('[type=submit]');
      boutonOccupe(bouton, true, 'Enregistrement…');
      const { data, error } = await sb.rpc('noter_entree', { p_boutique: etat.boutique.id, p_montant: montant, p_mode: mode, p_motif: motif });
      boutonOccupe(bouton, false);
      if (error) { erreur.textContent = messageErreur(error); erreur.hidden = false; return; }
      fermer();
      s.jour = dateISO();
      s.bilan = data;
      majBarreDate();
      rendre();
      toast(`Entrée de ${formatGNF(montant)} notée.`, 'succes');
    });
  }

  function annulerEntree(id) {
    const e = (s.bilan?.entrees || []).find((x) => x.id === id);
    if (!e) return;
    const { el, fermer } = ouvrirModale({
      titre: 'Annuler cette entrée',
      contenu: `
        <form class="form-modale" novalidate>
          <p><strong>${formatGNF(e.montant)}</strong> · ${esc(e.motif)}</p>
          <p class="discret">L’entrée n’est pas effacée : elle reste visible, barrée, avec le motif de l’annulation.</p>
          <div class="champ">
            <label for="bl-motif-annul">Pourquoi l’annuler ? (obligatoire)</label>
            <input id="bl-motif-annul" class="input" type="text" maxlength="200" placeholder="Ex. saisie en double" data-ref="motif">
          </div>
          <p class="erreur-form" role="alert" hidden></p>
          <div class="modale-actions">
            <button type="button" class="btn btn-secondaire" data-fermer>Retour</button>
            <button type="submit" class="btn btn-danger">Annuler l’entrée</button>
          </div>
        </form>`
    });
    const form = el.querySelector('form');
    const erreur = form.querySelector('.erreur-form');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const motif = form.querySelector('[data-ref="motif"]').value.trim();
      if (motif.length < 5) { erreur.textContent = 'Indiquez la raison en quelques mots.'; erreur.hidden = false; return; }
      const bouton = form.querySelector('[type=submit]');
      boutonOccupe(bouton, true, 'Annulation…');
      const { data, error } = await sb.rpc('annuler_entree', { p_entree: id, p_motif: motif });
      boutonOccupe(bouton, false);
      if (error) { erreur.textContent = messageErreur(error); erreur.hidden = false; return; }
      fermer();
      s.bilan = data;
      rendre();
      toast('Entrée annulée.', 'succes');
    });
  }

  /* ---------------- Impression et partage */

  function pret() {
    if (!s.bilan) { toast('Le bilan n’est pas encore chargé.', 'info'); return false; }
    return true;
  }

  async function imprimerA4() {
    if (!pret()) return;
    let zoneA4 = document.getElementById('zone-bilan');
    if (!zoneA4) { zoneA4 = document.createElement('div'); zoneA4.id = 'zone-bilan'; document.body.appendChild(zoneA4); }
    zoneA4.innerHTML = documentBilanHTML(s.bilan);
    await imagesPretes(zoneA4);
    document.body.classList.add('impression-rapport', 'impression-bilan');
    const retirer = () => document.body.classList.remove('impression-rapport', 'impression-bilan');
    window.addEventListener('afterprint', retirer, { once: true });
    window.print();
    setTimeout(retirer, 1000);
  }

  function partager() {
    if (!pret()) return;
    window.open(`https://wa.me/?text=${encodeURIComponent(texteBilan(s.bilan))}`, '_blank', 'noopener');
  }

  conteneur.addEventListener('click', (ev) => {
    const annuler = ev.target.closest('[data-annuler]');
    if (annuler) { annulerEntree(annuler.dataset.annuler); return; }
    const action = ev.target.closest('[data-action]')?.dataset.action;
    if (action === 'veille') { s.jour = decalerDate(s.jour, -1); charger(); }
    if (action === 'lendemain' && s.jour < dateISO()) { s.jour = decalerDate(s.jour, 1); charger(); }
    if (action === 'noter') noterEntree();
    if (action === 'a4') imprimerA4();
    if (action === 'ticket' && pret()) imprimerBilanTicket(s.bilan);
    if (action === 'partager') partager();
  });
  conteneur.querySelector('[data-ref="date"]').addEventListener('change', (ev) => {
    const v = ev.target.value;
    if (!v) return;
    s.jour = v > dateISO() ? dateISO() : v;
    charger();
  });

  charger();
}

/* ======================================================================= Documents imprimables */

function enteteA4(b) {
  const bt = b.boutique || {};
  return `
    <header class="releve-entete">
      <div class="releve-boutique cl-doc-boutique">
        ${bt.logo_url ? `<img class="cl-doc-logo" src="${esc(bt.logo_url)}" alt="">` : ''}
        <div>
          <span class="releve-nom-boutique">${esc(bt.nom || '')}</span>
          <span class="discret">${esc([lieu(bt), bt.telephone ? formatTelephone(bt.telephone) : ''].filter(Boolean).join(' · '))}</span>
        </div>
      </div>
      <div class="releve-titre">
        <span class="doc-logiciel">${logoSymbole(20)}<span>Logiciel YOUMMA Business</span></span>
        <span class="releve-grand-titre">BILAN DU JOUR</span>
        <span class="tres-gras">${esc(jourLong(b.jour))}</span>
      </div>
    </header>`;
}

const tableA4 = (lignes, total) => `
  <table class="releve-table cl-doc-table"><tbody>
    ${lignes.map(([l, m]) => `<tr><td>${esc(l)}</td><td class="droite">${formatGNF(m)}</td></tr>`).join('')}
    ${total ? `<tr class="releve-total"><td>${esc(total[0])}</td><td class="droite">${formatGNF(total[1])}</td></tr>` : ''}
  </tbody></table>`;

/** Document A4 du bilan. */
export function documentBilanHTML(b) {
  const v = b.ventes || {};
  const entrees = (b.entrees || []);
  const benef = b.benefice;
  return `
    <article class="releve-document cl-doc bl-doc">
      ${enteteA4(b)}
      <section class="cl-doc-ecart ${n(b.reste) < 0 ? 'cl-doc-manque' : 'cl-doc-juste'}">
        <div><span>RESTE DU JOUR (reçu − sorti)</span><strong>${formatGNF(b.reste)}</strong></div>
      </section>
      <section>
        <h3 class="releve-section">VENTES</h3>
        ${tableA4([['Espèces', v.especes], ['Orange Money', v.orange_money], ['MTN MoMo', v.mtn_momo], ['Crédit', v.credit], ['Compte chantier', v.chantier]],
          [`Total des ventes (${n(v.nb)} vente${n(v.nb) > 1 ? 's' : ''})`, v.total])}
      </section>
      <section>
        <h3 class="releve-section">ARGENT REÇU</h3>
        ${tableA4(lignesRecu(b), ['Total reçu', b.recu?.total])}
      </section>
      ${entrees.length ? `
      <section>
        <h3 class="releve-section">AUTRES ENTRÉES</h3>
        <table class="releve-table releve-mouvements">
          <thead><tr><th>Heure</th><th>Motif</th><th>Par</th><th class="droite">Montant</th></tr></thead>
          <tbody>${entrees.map((e) => `<tr><td>${esc(formatDate(e.le, 'heure'))}</td><td>${esc(e.motif)} · ${esc(libelleMode(e.mode))}${e.annulee ? ` — ANNULÉE : ${esc(e.motif_annulation || '')}` : ''}</td><td>${esc(e.par)}</td><td class="droite">${e.annulee ? `<s>${formatGNF(e.montant)}</s>` : formatGNF(e.montant)}</td></tr>`).join('')}</tbody>
        </table>
      </section>` : ''}
      <section>
        <h3 class="releve-section">ARGENT SORTI</h3>
        ${tableA4(lignesSorti(b), ['Total sorti', b.sorti?.total])}
      </section>
      <section>
        <h3 class="releve-section">À ENCAISSER</h3>
        ${tableA4([[`Vendu à crédit${n(b.a_encaisser?.nb_clients) ? ` (${n(b.a_encaisser.nb_clients)} client${n(b.a_encaisser.nb_clients) > 1 ? 's' : ''})` : ''}`, b.a_encaisser?.total]])}
      </section>
      ${benef ? `
      <section>
        <h3 class="releve-section">BÉNÉFICE (PROPRIÉTAIRE)</h3>
        ${tableA4([['Marge sur les ventes', benef.marge], ['− Dépenses', benef.depenses]], ['Bénéfice', benef.benefice])}
      </section>` : ''}
      ${(b.top_articles || []).length ? `
      <section>
        <h3 class="releve-section">LES PLUS VENDUS</h3>
        <table class="releve-table releve-mouvements">
          <thead><tr><th>Article</th><th class="droite">Quantité</th><th class="droite">Montant</th></tr></thead>
          <tbody>${b.top_articles.map((a) => `<tr><td>${esc(a.nom)}</td><td class="droite">${esc(String(Number(a.quantite)).replace('.', ','))} ${esc(a.unite || '')}</td><td class="droite">${formatGNF(a.total)}</td></tr>`).join('')}</tbody>
        </table>
      </section>` : ''}
      ${(b.par_vendeur || []).length ? `
      <section>
        <h3 class="releve-section">VENTES PAR VENDEUR</h3>
        ${tableA4(b.par_vendeur.map((x) => [`${x.nom} (${n(x.nb)} vente${n(x.nb) > 1 ? 's' : ''})`, x.total]))}
      </section>` : ''}
      <p class="discret petit">Calculé par le serveur à partir des opérations enregistrées. Ventes annulées non comptées.</p>
      <footer class="releve-pied"><span>Édité le ${esc(formatDate(new Date(), 'complet'))} · YOUMMA Business</span></footer>
    </article>`;
}

/** Ticket 80 mm (zone #recu, comme les reçus). */
export async function imprimerBilanTicket(b) {
  const bt = b.boutique || {};
  const v = b.ventes || {};
  const benef = b.benefice;
  const l = (g, d, classe = '') => `<div class="recu-ligne ${classe}"><span>${esc(g)}</span><span>${esc(d)}</span></div>`;
  const zone = document.getElementById('recu');
  zone.innerHTML = `
    <div class="recu-entete">
      ${bt.logo_url ? `<img src="${esc(bt.logo_url)}" alt="" style="max-width:24mm;max-height:16mm;object-fit:contain">` : ''}
      <span class="recu-boutique">${esc(bt.nom || '')}</span>
      ${lieu(bt) ? `<span>${esc(lieu(bt))}</span>` : ''}
      ${bt.telephone ? `<span>${esc(formatTelephone(bt.telephone))}</span>` : ''}
    </div>
    <div class="recu-sep"></div>
    <p class="recu-titre">BILAN DU JOUR</p>
    ${l('Date', jourCourt(b.jour))}
    ${l(`Ventes (${n(v.nb)})`, formatGNF(v.total), 'recu-total')}
    <div class="recu-sep"></div>
    <p class="recu-titre">ARGENT REÇU</p>
    ${lignesRecu(b).map(([g, m]) => l(g, formatGNF(m))).join('')}
    ${l('Total reçu', formatGNF(b.recu?.total), 'recu-total')}
    <div class="recu-sep"></div>
    <p class="recu-titre">ARGENT SORTI</p>
    ${lignesSorti(b).map(([g, m]) => l(g, formatGNF(m))).join('')}
    ${l('Total sorti', formatGNF(b.sorti?.total), 'recu-total')}
    <div class="recu-sep"></div>
    ${l('RESTE DU JOUR', formatGNF(b.reste), 'recu-total')}
    ${l('À encaisser (crédit)', formatGNF(b.a_encaisser?.total))}
    ${benef ? l('Bénéfice', formatGNF(benef.benefice)) : ''}
    ${(b.top_articles || []).length ? `<div class="recu-sep"></div><p class="recu-titre">LES PLUS VENDUS</p>${b.top_articles.slice(0, 5).map((a) => l(`${a.nom} ×${String(Number(a.quantite)).replace('.', ',')}`, formatGNF(a.total))).join('')}` : ''}
    ${(b.par_vendeur || []).length ? `<div class="recu-sep"></div><p class="recu-titre">PAR VENDEUR</p>${b.par_vendeur.map((x) => l(`${x.nom} (${n(x.nb)})`, formatGNF(x.total))).join('')}` : ''}
    <p class="recu-pied">Ventes annulées non comptées.<br>Édité le ${esc(formatDate(new Date(), 'complet'))} · YOUMMA Business</p>`;
  await imagesPretes(zone);
  window.print();
}
