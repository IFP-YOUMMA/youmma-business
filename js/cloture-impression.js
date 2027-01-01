/**
 * cloture-impression.js — Rapport de clôture de caisse : A4 (page du rapport, feuille @media print « impression-rapport »)
 * et ticket 80 mm (zone #recu, comme les reçus). « Imprimer » puis « Enregistrer en PDF » donne le PDF.
 *
 * Contenu : en-tête de la boutique (logo, nom, adresse, téléphone), titre, numéro CL-année-0001, date, caissier, heures
 * d'ouverture et de fermeture ; mouvements d'espèces, écart bien visible et explication ; ventes par mode de paiement ;
 * corrections ajoutées ; signatures du caissier et du responsable ; date d'édition.
 */
import { esc, formatGNF, formatDate, formatTelephone, logoSymbole, imagesPretes } from './utils.js';

const signe = (n) => `${Number(n) > 0 ? '+ ' : Number(n) < 0 ? '− ' : ''}${formatGNF(Math.abs(Number(n) || 0))}`;
const libelleEcart = (n) => (Number(n) === 0 ? 'CAISSE JUSTE' : Number(n) < 0 ? 'MANQUE' : 'EXCÉDENT');
const classeEcart = (n) => (Number(n) < 0 ? 'cl-doc-manque' : Number(n) > 0 ? 'cl-doc-excedent' : 'cl-doc-juste');
const lieu = (b) => [b.commune, b.ville].filter(Boolean).join(', ');
const heure = (d) => (d ? formatDate(d, 'heure') : '—');

function lignesEspeces(r) {
  const d = r.detail || {};
  return [
    ['Fond de caisse (ouverture)', d.fond ?? r.fond, ''],
    ['Ventes en espèces', d.ventes_especes, '+'],
    ['Crédits clients encaissés en espèces', d.credits_especes, '+'],
    ['Versements chantier en espèces', d.chantier_especes, '+'],
    ['Entrées d’argent', d.entrees, '+'],
    ['Sorties d’argent', d.sorties, '−'],
    ['Dépenses payées en espèces', d.depenses_especes, '−']
  ];
}

function lignesModes(r) {
  const m = r.ventes_modes || {};
  return [
    ['Espèces', m.especes], ['Orange Money', m.orange_money], ['MTN MoMo', m.mtn_momo], ['Crédit', m.credit], ['Autres (chantier…)', m.autres]
  ];
}

/** Document A4 (aussi affiché à l'écran dans la page du rapport). */
export function documentClotureHTML(r) {
  const b = r.boutique || {};
  const ferme = r.statut === 'fermee';
  const m = r.ventes_modes || {};
  const corrige = (r.corrections || []).length > 0;
  return `
    <article class="releve-document cl-doc">
      <header class="releve-entete">
        <div class="releve-boutique cl-doc-boutique">
          ${b.logo_url ? `<img class="cl-doc-logo" src="${esc(b.logo_url)}" alt="">` : ''}
          <div>
            <span class="releve-nom-boutique">${esc(b.nom || '')}</span>
            <span class="discret">${esc([lieu(b), b.telephone ? formatTelephone(b.telephone) : ''].filter(Boolean).join(' · '))}</span>
          </div>
        </div>
        <div class="releve-titre">
          <span class="doc-logiciel">${logoSymbole(20)}<span>Logiciel YOUMMA Business</span></span>
          <span class="releve-grand-titre">CLÔTURE DE CAISSE</span>
          <span class="tres-gras">N° ${esc(r.numero)}</span>
          <span class="discret">Journée du ${esc(formatDate(r.ouverte_le, 'court'))}</span>
        </div>
      </header>

      <section class="releve-parties">
        <div><span class="releve-etiquette">CAISSIER</span><span class="tres-gras">${esc(r.comptee_par || r.ouverte_par || '—')}</span><span class="discret">Ouverte par ${esc(r.ouverte_par || '—')}</span></div>
        <div><span class="releve-etiquette">HORAIRES</span><span class="tres-gras">Ouverture ${esc(heure(r.ouverte_le))} · Fermeture ${esc(heure(r.fermee_le || r.comptee_le))}</span><span class="discret">Comptage à ${esc(heure(r.comptee_le))}</span></div>
      </section>

      <section>
        <h3 class="releve-section">MOUVEMENTS D’ESPÈCES</h3>
        <table class="releve-table cl-doc-table">
          <tbody>
            ${lignesEspeces(r).map(([libelle, montant, s]) => `<tr><td>${esc(libelle)}</td><td class="droite">${s ? `${s} ` : ''}${formatGNF(montant)}</td></tr>`).join('')}
            <tr class="releve-total"><td>Espèces attendues</td><td class="droite">${formatGNF(r.attendu)}</td></tr>
            <tr class="releve-total"><td>Argent compté</td><td class="droite">${r.compte !== null && r.compte !== undefined ? formatGNF(r.compte) : '—'}</td></tr>
          </tbody>
        </table>
      </section>

      ${r.ecart !== null && r.ecart !== undefined ? `
      <section class="cl-doc-ecart ${classeEcart(r.ecart)}">
        <div><span>ÉCART · ${libelleEcart(r.ecart)}</span><strong>${signe(r.ecart)}</strong></div>
        ${corrige ? `<div><span>Écart après corrections</span><strong>${signe(r.ecart_corrige)}</strong></div>` : ''}
      </section>` : ''}
      ${r.explication ? `<section class="cl-doc-explication"><span class="releve-etiquette">EXPLICATION DE L’ÉCART</span><p>${esc(r.explication)}</p><span class="discret">${esc(r.expliquee_par || '')}${r.expliquee_le ? `, le ${esc(formatDate(r.expliquee_le, 'complet'))}` : ''}</span></section>` : ''}

      ${(r.mouvements || []).length ? `
      <section>
        <h3 class="releve-section">ENTRÉES ET SORTIES D’ARGENT</h3>
        <table class="releve-table releve-mouvements">
          <thead><tr><th>Heure</th><th>Motif</th><th>Par</th><th class="droite">Montant</th></tr></thead>
          <tbody>${r.mouvements.map((x) => `<tr><td>${esc(heure(x.le))}</td><td>${esc(x.motif)}</td><td>${esc(x.par)}</td><td class="droite">${x.type === 'entree' ? '+' : '−'} ${formatGNF(x.montant)}</td></tr>`).join('')}</tbody>
        </table>
      </section>` : ''}

      <section>
        <h3 class="releve-section">VENTES PAR MODE DE PAIEMENT</h3>
        <table class="releve-table cl-doc-table">
          <tbody>
            ${lignesModes(r).map(([libelle, montant]) => `<tr><td>${esc(libelle)}</td><td class="droite">${formatGNF(montant)}</td></tr>`).join('')}
            <tr class="releve-total"><td>Total des ventes (${Number(m.nb) || 0} vente${Number(m.nb) > 1 ? 's' : ''})</td><td class="droite">${formatGNF(m.total)}</td></tr>
          </tbody>
        </table>
        <p class="discret petit">Ventes annulées non comptées.</p>
      </section>

      ${corrige ? `
      <section>
        <h3 class="releve-section">CORRECTIONS AJOUTÉES APRÈS LA CLÔTURE</h3>
        <table class="releve-table releve-mouvements">
          <thead><tr><th>Date</th><th>Motif</th><th>Par</th><th class="droite">Montant</th></tr></thead>
          <tbody>${r.corrections.map((k) => `<tr><td>${esc(formatDate(k.le, 'complet'))}</td><td>${esc(k.motif)}</td><td>${esc(k.par)}</td><td class="droite">${signe(k.montant)}</td></tr>`).join('')}</tbody>
        </table>
      </section>` : ''}

      ${ferme ? '' : '<p class="texte-alerte tres-gras">Caisse pas encore fermée : ce rapport est provisoire.</p>'}

      <section class="releve-signatures">
        <div>Signature du caissier<br><strong>${esc(r.comptee_par || '')}</strong></div>
        <div>Signature du responsable</div>
      </section>
      <footer class="releve-pied">
        <span>Édité le ${esc(formatDate(new Date(), 'complet'))} · YOUMMA Business</span>
      </footer>
    </article>`;
}

/** Impression A4 de la page du rapport affichée. */
export function imprimerClotureA4() {
  document.body.classList.add('impression-rapport');
  const retirer = () => document.body.classList.remove('impression-rapport');
  window.addEventListener('afterprint', retirer, { once: true });
  window.print();
  setTimeout(retirer, 1000);
}

/** Ticket 80 mm (zone #recu). */
export async function imprimerClotureTicket(r) {
  const b = r.boutique || {};
  const m = r.ventes_modes || {};
  const ligne = (g, d, classe = '') => `<div class="recu-ligne ${classe}"><span>${esc(g)}</span><span>${esc(d)}</span></div>`;
  const zone = document.getElementById('recu');
  zone.innerHTML = `
    <div class="recu-entete">
      ${b.logo_url ? `<img src="${esc(b.logo_url)}" alt="" style="max-width:24mm;max-height:16mm;object-fit:contain">` : ''}
      <span class="recu-boutique">${esc(b.nom || '')}</span>
      ${lieu(b) ? `<span>${esc(lieu(b))}</span>` : ''}
      ${b.telephone ? `<span>${esc(formatTelephone(b.telephone))}</span>` : ''}
    </div>
    <div class="recu-sep"></div>
    <p class="recu-titre">CLÔTURE DE CAISSE</p>
    ${ligne('N°', r.numero)}
    ${ligne('Date', formatDate(r.ouverte_le, 'court'))}
    ${ligne('Caissier', r.comptee_par || r.ouverte_par || '—')}
    ${ligne('Ouverture', heure(r.ouverte_le))}
    ${ligne('Fermeture', heure(r.fermee_le || r.comptee_le))}
    <div class="recu-sep"></div>
    ${lignesEspeces(r).map(([libelle, montant, s]) => ligne(libelle, `${s ? `${s} ` : ''}${formatGNF(montant)}`)).join('')}
    <div class="recu-sep"></div>
    ${ligne('Attendu', formatGNF(r.attendu), 'recu-total')}
    ${ligne('Compté', r.compte !== null && r.compte !== undefined ? formatGNF(r.compte) : '—', 'recu-total')}
    ${r.ecart !== null && r.ecart !== undefined ? ligne(`ÉCART (${libelleEcart(r.ecart).toLowerCase()})`, signe(r.ecart), 'recu-total') : ''}
    ${(r.corrections || []).length ? ligne('Écart corrigé', signe(r.ecart_corrige)) : ''}
    ${r.explication ? `<p class="recu-note">Explication : ${esc(r.explication)}</p>` : ''}
    ${(r.mouvements || []).length ? `<div class="recu-sep"></div>${r.mouvements.map((x) => ligne(`${heure(x.le)} ${x.motif}`, `${x.type === 'entree' ? '+' : '−'} ${formatGNF(x.montant)}`)).join('')}` : ''}
    <div class="recu-sep"></div>
    <p class="recu-titre">VENTES PAR MODE</p>
    ${lignesModes(r).map(([libelle, montant]) => ligne(libelle, formatGNF(montant))).join('')}
    ${ligne(`Total (${Number(m.nb) || 0})`, formatGNF(m.total), 'recu-total')}
    ${(r.corrections || []).length ? `<div class="recu-sep"></div><p class="recu-titre">CORRECTIONS</p>${r.corrections.map((k) => `<p class="recu-note">${esc(formatDate(k.le, 'complet'))} · ${esc(k.par)} : ${esc(signe(k.montant))} — ${esc(k.motif)}</p>`).join('')}` : ''}
    <div class="recu-signature">Signature du caissier</div>
    <div class="recu-signature">Signature du responsable</div>
    <p class="recu-pied">Édité le ${esc(formatDate(new Date(), 'complet'))} · YOUMMA Business</p>`;
  await imagesPretes(zone);
  window.print();
}
