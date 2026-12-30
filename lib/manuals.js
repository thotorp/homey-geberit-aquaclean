'use strict';

// Geberit's own manuals for the repair view "Guides" (drivers/*/repair/guides.html), as
// links to Geberit's pages: nothing of them is in this app. lib/manuals.json has the
// document numbers by model and language. Where Geberit has no edition in the language of
// the app, the English one is linked. The same list as in the iPhone app.

const MANUALS = require('./manuals.json');

// The first six characters of the article number.
const MODEL_OF = Object.freeze({
  '146.21': 'meraComfort',
  '146.20': 'meraClassic',
  '146.24': 'meraFloorStanding',
  '146.22': 'sela',
  '146.27': 'tumaComfort', '146.29': 'tumaComfort', '146.31': 'tumaComfort',
  '146.07': 'tumaClassic', '146.09': 'tumaClassic', '146.32': 'tumaClassic',
});

const address = (editions, language) => {
  const number = editions && (editions[language] || editions.en);
  return number ? `https://cdn.data.geberit.com/documents/${number}.pdf` : null;
};

/**
 * What the view lists, in its order: { id, url }, id being the last part of the locale key
 * repair.guides.<id>. A model that is not known has the spare parts only.
 */
function guidesFor(article, language) {
  const manuals = MANUALS[MODEL_OF[String(article || '').slice(0, 6)]] || {};
  return [
    { id: 'use', url: address(manuals.use, language) },
    { id: 'maintenance', url: address(manuals.maintenance, language) },
    // Outside Norway Geberit's own page for choosing a country.
    { id: 'parts', url: language === 'no' ? 'https://catalog.geberit.no/' : 'https://catalog.geberit.com/' },
  ].filter(({ url }) => url);
}

module.exports = { guidesFor, MANUALS, MODEL_OF };
