#!/usr/bin/env node
'use strict';

// Generates the Flow cards of the Bridge device type.
//
// The cards, and their titles in all 13 languages, come from the Homey app that ships
// with the bridge firmware by barloew (https://github.com/barloew/geberit-aquaclean-bridge-for-esp,
// MIT): homey/lib/entities.json says which cards each firmware entity gets, and
// homey/drivers/aquaclean/driver.flow.compose.json holds the cards themselves. This tool
// keeps the cards whose entity is one of our aqc_* capabilities (lib/bridge-entities.js),
// and for this app:
//   - prefixes every card id with "bridge_" and adds the device argument
//     (filter driver_id=bridge), since our flow lives in app.json, not in a compose file;
//   - writes the condition inversion as Homey's !{{a|b}} (the source uses !{a|b});
//   - names every card after the capability it is about: the source's own name of the
//     entity is swapped for the title of our capability (app.json, all 13 languages), so
//     a card and the tile it belongs to never use two words for one thing, and "bridge"
//     stays "bridge". The source's sentence around the name is kept, except in German,
//     French, Italian and Spanish, where it would need the name inflected (SENTENCES).
//     Cards that read wrong that way are worded in tools/bridge-flow-texts.js: the two
//     switches of the active session (SESSION_SWITCH_TITLES), the cards that take a
//     profile, which the source writes with parentheses (PROFILE_CARD_TITLES), the
//     press card of a button whose tile is a bare noun (PRESS_TITLES; every other
//     button must be listed in PRESS_TILE_IS_ACTION), and the binary sensors, which
//     the source words like switches (SENSOR_TITLES, or the proxy's card through
//     FROM_PROXY with `inPlace`);
//   - names the keys of the remote control as this app does (REMOTE_KEYS in
//     tools/bridge-flow-texts.js): the two shower keys after their tiles, and the keys
//     the source does not list (dryer, odor extraction, fourth profile);
//   - gives a capability the source has no card item for "changed"/"equals" cards built
//     from a template card of the same kind, with the source's localized entity name
//     swapped for our capability title (taken from app.json, all 13 languages);
//   - adds this app's own threshold and visit-length cards, cloned from the ESPHome
//     proxy's cards in app.json (FROM_PROXY). Re-run after changing those proxy cards;
//   - adds this app's own cards for the connection between Homey and the bridge (lost,
//     restored, is reachable), cloned from the proxy's connection cards with the texts
//     in LINK_TEXT, since the proxy's speak of Bluetooth;
//   - adds deterministic start and stop actions, the fault cards with a code and a
//     description, and "descaling is active", cloned from the proxy's (FROM_PROXY);
//   - adds the proxy's three cards for "odor extraction running", the status the device
//     works out itself (a spec of kind 'appstate'), with hints that say so;
//   - adds the cards of tools/bridge-flow-texts.js OWN_CARDS for specs the source has
//     no card for at all (spec.ownCard: restarting the bridge);
//   - refuses to write two cards of one kind (triggers, conditions, actions) with the
//     same title in any language, and a title with parentheses (the App Store
//     guidelines do not allow them in Flow titles);
//   - leaves out the cards in SKIP_CARDS, adds the hints in HINTS (what a session setting
//     is, and that a maintenance function needs physical maintenance switched on), and
//     turns the free text argument of an "is ..." condition into an autocomplete for a
//     status sensor whose texts are known (lib/bridge-options.json);
//   - gives the stored settings (the base settings and the six user profiles, about a
//     hundred entities) four cards in all: "set [setting] to [value] in [profile]" and
//     "turn [setting] on or off in [profile]", cloned from the proxy's cards of that name
//     so they read the same, and a condition for each. The firmware's own app has three
//     to six cards per setting; those are left out (spec.stored);
//   - adds "link a phone or watch to a profile" and "a device is linked to a profile"
//     in place of the source's cards about the IRK, and leaves out every card of a spec
//     that is set up from the repair view only (spec.noCards). The texts of these cards
//     are in tools/bridge-flow-texts.js.
// It replaces only the bridge_* cards in app.json, leaving the proxy's aquaclean_* cards
// alone, and writes lib/bridge-flow.json, the card -> capability map lib/bridge-flows.js
// registers its listeners from.
//
// Usage: node tools/gen-bridge-flow.js <upstream-homey-dir>
// where the directory holds lib/entities.json and drivers/aquaclean/driver.flow.compose.json
// from the upstream repo. The current cards come from commit e7167b1:
//   B=https://raw.githubusercontent.com/barloew/geberit-aquaclean-bridge-for-esp/e7167b14597675377fabc90fc60bae1c4e6f0a66/homey
//   curl --create-dirs -o up/lib/entities.json "$B/lib/entities.json"
//   curl --create-dirs -o up/drivers/aquaclean/driver.flow.compose.json "$B/drivers/aquaclean/driver.flow.compose.json"
//   node tools/gen-bridge-flow.js up
// Run tools/gen-bridge-match.js and then tools/gen-app-json.js first if the specs changed:
// this tool reads the entity groups and option lists the first writes and the capability
// titles the second writes.

const fs = require('fs');
const path = require('path');
const {
  SPECS, DERIVED_KINDS, isCapability, STORED_SETTINGS, PROFILES, storedCap,
} = require('../lib/bridge-entities');
const {
  USER_HINTS, STORED_LABEL_FROM_PROXY, STORED_LABELS, STORED_TEXT, LINK_DEVICE,
  SESSION_SWITCH_TITLES, PROFILE_CARD_TITLES, PRESS_TITLES, PRESS_TILE_IS_ACTION, SENSOR_TITLES,
  SENTENCES, OWN_CARDS, QUOTES, ODOR_RUNNING_TEXT, REMOTE_KEYS,
} = require('./bridge-flow-texts');

// Titles worded in tools/bridge-flow-texts.js, by source item id and then card kind.
const ITEM_TITLES = { ...SESSION_SWITCH_TITLES, ...SENSOR_TITLES, ...PRESS_TITLES };
if (Object.keys(ITEM_TITLES).length !== Object.keys(SESSION_SWITCH_TITLES).length + Object.keys(SENSOR_TITLES).length + Object.keys(PRESS_TITLES).length) {
  throw new Error('an item is worded in two tables of tools/bridge-flow-texts.js');
}
const { commandGate } = require('../lib/bridge-gates');
const { groupOfSpec } = require('../lib/entity-map');
const optionTable = require('../lib/bridge-options');

const ROOT = path.join(__dirname, '..');
const APP_JSON = path.join(ROOT, 'app.json');
const MAP_JSON = path.join(ROOT, 'lib', 'bridge-flow.json');
const PREFIX = 'bridge_';
const LANGS = ['en', 'no', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'da', 'sv', 'ru', 'ko', 'ar'];

const TRIGGER_KINDS = new Set(['on', 'off', 'changed', 'below', 'visit', 'link_lost', 'link_restored', 'any', 'one', 'fault_on', 'fault_off']);

// Cards of the source that make no sense here. The firmware's maintenance switch can
// only switch maintenance off (switching on takes the remote control at the toilet).
// A trigger on the welcome light or on the recognition range says nothing worth a Flow.
// The source's cards about the IRK are replaced by this app's own (LINK_DEVICE): they
// compare and pass on the digits the firmware shows of the key.
const SKIP_CARDS = new Set([
  'maintenance_mode_turn_on', 'maintenance_mode_toggle',
  'profile_welcome_light_changed', 'recognition_threshold_changed', 'recognition_threshold_above',
  'profile_irk_capture_press', 'profile_user_irk_changed', 'profile_user_irk_equals',
]);

const T = (en, no, nl, de, fr, it, es, pl, da, sv, ru, ko, ar) => ({
  en, no, nl, de, fr, it, es, pl, da, sv, ru, ko, ar,
});

// Hints added to cards of the source, which has none. `items`: source items by id;
// `maintenance`: every card of an entity that the firmware only lists while physical
// maintenance is switched on (lib/bridge-gates.js). `trigger`: the text for a trigger
// card when it differs (an action or a condition fails without maintenance; a trigger
// just never fires). All 13 languages.
const HINTS = [
  {
    items: ['dryer'],
    text: T(
      'A setting of the current session: whether the dryer is enabled for whoever is seated now. It does not start or stop the dryer itself.',
      'En innstilling for den aktive økten: om tørkeren er aktivert for den som sitter nå. Den starter eller stopper ikke selve tørkeren.',
      'Een instelling van de huidige sessie: of de droger is ingeschakeld voor wie er nu zit. De droger zelf wordt hiermee niet gestart of gestopt.',
      'Eine Einstellung der aktuellen Sitzung: ob der Trockner für die Person aktiviert ist, die gerade sitzt. Der Trockner selbst wird damit nicht gestartet oder gestoppt.',
      "Un réglage de la session en cours : si le sèche-air est activé pour la personne assise. Il ne démarre ni n'arrête le sèche-air lui-même.",
      "Un'impostazione della sessione in corso: se l'asciugatore è attivo per chi è seduto ora. Non avvia né ferma l'asciugatore.",
      'Un ajuste de la sesión actual: si el secador está activado para quien está sentado ahora. No inicia ni detiene el secador.',
      'Ustawienie bieżącej sesji: czy suszarka jest włączona dla osoby, która teraz siedzi. Nie uruchamia ani nie zatrzymuje samej suszarki.',
      'En indstilling for den aktuelle session: om tørreren er aktiveret for den, der sidder nu. Den starter eller stopper ikke selve tørreren.',
      'En inställning för den aktuella sessionen: om torken är aktiverad för den som sitter nu. Den startar eller stoppar inte själva torken.',
      'Настройка текущего сеанса: включена ли сушка для того, кто сейчас сидит. Саму сушку она не запускает и не останавливает.',
      '현재 세션의 설정입니다. 지금 앉아 있는 사용자에게 건조기가 사용 설정되어 있는지를 뜻하며, 건조기 자체를 시작하거나 정지하지는 않습니다.',
      'إعداد للجلسة الحالية: هل المجفف مفعّل لمن يجلس الآن. لا يشغّل المجفف نفسه ولا يوقفه.',
    ),
  },
  {
    items: ['odor_extraction'],
    text: T(
      'A setting of the current session: whether odor extraction is enabled for whoever is seated now. It does not start or stop the odor extraction itself.',
      'En innstilling for den aktive økten: om luktavsuget er aktivert for den som sitter nå. Den starter eller stopper ikke selve luktavsuget.',
      'Een instelling van de huidige sessie: of de geurafzuiging is ingeschakeld voor wie er nu zit. De geurafzuiging zelf wordt hiermee niet gestart of gestopt.',
      'Eine Einstellung der aktuellen Sitzung: ob die Geruchsabsaugung für die Person aktiviert ist, die gerade sitzt. Die Geruchsabsaugung selbst wird damit nicht gestartet oder gestoppt.',
      "Un réglage de la session en cours : si l'extraction des odeurs est activée pour la personne assise. Il ne démarre ni n'arrête l'extraction elle-même.",
      "Un'impostazione della sessione in corso: se l'aspirazione odori è attiva per chi è seduto ora. Non avvia né ferma l'aspirazione.",
      'Un ajuste de la sesión actual: si la extracción de olores está activada para quien está sentado ahora. No inicia ni detiene la extracción.',
      'Ustawienie bieżącej sesji: czy odciąg zapachów jest włączony dla osoby, która teraz siedzi. Nie uruchamia ani nie zatrzymuje samego odciągu.',
      'En indstilling for den aktuelle session: om lugtudsugningen er aktiveret for den, der sidder nu. Den starter eller stopper ikke selve lugtudsugningen.',
      'En inställning för den aktuella sessionen: om luktutsuget är aktiverat för den som sitter nu. Den startar eller stoppar inte själva luktutsuget.',
      'Настройка текущего сеанса: включено ли удаление запахов для того, кто сейчас сидит. Само удаление запахов она не запускает и не останавливает.',
      '현재 세션의 설정입니다. 지금 앉아 있는 사용자에게 탈취가 사용 설정되어 있는지를 뜻하며, 탈취 자체를 시작하거나 정지하지는 않습니다.',
      'إعداد للجلسة الحالية: هل شفط الروائح مفعّل لمن يجلس الآن. لا يشغّل شفط الروائح نفسه ولا يوقفه.',
    ),
  },
  {
    maintenance: true,
    text: T(
      'A maintenance function: the bridge only offers it while physical maintenance is switched on with a long press of the maintenance key on the remote control. Otherwise the card fails.',
      'En vedlikeholdsfunksjon: bridgen tilbyr den bare mens fysisk vedlikehold er slått på med et langt trykk på vedlikeholdstasten på fjernkontrollen. Ellers feiler kortet.',
      'Een onderhoudsfunctie: de bridge biedt deze alleen aan terwijl fysiek onderhoud is ingeschakeld met een lange druk op de onderhoudstoets van de afstandsbediening. Anders mislukt de kaart.',
      'Eine Wartungsfunktion: Die Bridge bietet sie nur an, solange die physische Wartung mit einem langen Druck auf die Wartungstaste der Fernbedienung eingeschaltet ist. Sonst schlägt die Karte fehl.',
      "Une fonction d'entretien : le bridge ne la propose que lorsque l'entretien physique est activé par un appui long sur la touche d'entretien de la télécommande. Sinon, la carte échoue.",
      'Una funzione di manutenzione: il bridge la offre solo mentre la manutenzione fisica è attivata con una pressione lunga del tasto di manutenzione sul telecomando. Altrimenti la scheda fallisce.',
      'Una función de mantenimiento: el bridge solo la ofrece mientras el mantenimiento físico está activado con una pulsación larga de la tecla de mantenimiento del mando a distancia. De lo contrario, la tarjeta falla.',
      'Funkcja konserwacyjna: mostek udostępnia ją tylko wtedy, gdy konserwacja fizyczna jest włączona długim naciśnięciem przycisku konserwacji na pilocie. W przeciwnym razie karta kończy się błędem.',
      'En vedligeholdelsesfunktion: bridgen tilbyder den kun, mens fysisk vedligeholdelse er slået til med et langt tryk på vedligeholdelsestasten på fjernbetjeningen. Ellers fejler kortet.',
      'En underhållsfunktion: bridgen erbjuder den bara medan fysiskt underhåll är påslaget med ett långt tryck på underhållsknappen på fjärrkontrollen. Annars misslyckas kortet.',
      'Функция обслуживания: мост предлагает её, только пока физическое обслуживание включено долгим нажатием кнопки обслуживания на пульте. Иначе карточка завершается ошибкой.',
      '유지관리 기능입니다. 리모컨의 유지관리 버튼을 길게 눌러 현장 유지관리를 켠 동안에만 브리지가 이 기능을 제공합니다. 그렇지 않으면 카드가 실패합니다.',
      'وظيفة صيانة: لا يوفّرها الجسر إلا أثناء تشغيل الصيانة الفعلية بضغطة طويلة على زر الصيانة في جهاز التحكم عن بُعد. وإلا تفشل البطاقة.',
    ),
    trigger: T(
      'The bridge only reports this while physical maintenance is switched on with a long press of the maintenance key on the remote control, so the card only fires then.',
      'Bridgen rapporterer dette bare mens fysisk vedlikehold er slått på med et langt trykk på vedlikeholdstasten på fjernkontrollen, så kortet utløses bare da.',
      'De bridge meldt dit alleen terwijl fysiek onderhoud is ingeschakeld met een lange druk op de onderhoudstoets van de afstandsbediening, dus de kaart wordt alleen dan geactiveerd.',
      'Die Bridge meldet dies nur, solange die physische Wartung mit einem langen Druck auf die Wartungstaste der Fernbedienung eingeschaltet ist. Die Karte wird also nur dann ausgelöst.',
      "Le bridge ne le signale que lorsque l'entretien physique est activé par un appui long sur la touche d'entretien de la télécommande. La carte ne se déclenche donc qu'à ce moment-là.",
      'Il bridge lo segnala solo mentre la manutenzione fisica è attivata con una pressione lunga del tasto di manutenzione sul telecomando, quindi la scheda si attiva solo in quel caso.',
      'El bridge solo lo comunica mientras el mantenimiento físico está activado con una pulsación larga de la tecla de mantenimiento del mando a distancia, así que la tarjeta solo se activa entonces.',
      'Mostek zgłasza to tylko wtedy, gdy konserwacja fizyczna jest włączona długim naciśnięciem przycisku konserwacji na pilocie, więc karta uruchamia się tylko wtedy.',
      'Bridgen rapporterer kun dette, mens fysisk vedligeholdelse er slået til med et langt tryk på vedligeholdelsestasten på fjernbetjeningen, så kortet udløses kun da.',
      'Bridgen rapporterar detta bara medan fysiskt underhåll är påslaget med ett långt tryck på underhållsknappen på fjärrkontrollen, så kortet utlöses bara då.',
      'Мост сообщает об этом, только пока физическое обслуживание включено долгим нажатием кнопки обслуживания на пульте, поэтому карточка срабатывает только тогда.',
      '리모컨의 유지관리 버튼을 길게 눌러 현장 유지관리를 켠 동안에만 브리지가 이 값을 알려 주므로, 카드는 그때만 실행됩니다.',
      'لا يبلّغ الجسر عن ذلك إلا أثناء تشغيل الصيانة الفعلية بضغطة طويلة على زر الصيانة في جهاز التحكم عن بُعد، لذلك لا تُطلَق البطاقة إلا حينها.',
    ),
  },
  // What clearing a profile takes with it, and what the recognition range means.
  ...USER_HINTS,
];

// The "days until the toilet stops the shower" threshold card: the proxy's "days until
// descaling drop below" card with these texts (the proxy has no such counter).
const RESTRICTED_TEXT = {
  title: T(
    'Days until the shower is locked drop below a limit',
    'Dager til dusjen sperres faller under en grense',
    'Dagen tot douchevergrendeling zakt onder een grens',
    'Tage bis zur Duschsperre fallen unter einen Grenzwert',
    'Les jours avant blocage de la douchette passent sous une limite',
    'I giorni al blocco della doccetta scendono sotto un limite',
    'Los días hasta el bloqueo de la ducha bajan de un límite',
    'Dni do zablokowania prysznica spadają poniżej limitu',
    'Dage til douchen spærres falder under en grænse',
    'Dagar till duschen spärras sjunker under en gräns',
    'Дней до блокировки душа становится меньше предела',
    '세정 잠금까지 남은 일수가 한도 아래로 떨어짐',
    'الأيام حتى قفل الدش تنخفض دون حد معين',
  ),
  titleFormatted: T(
    'Days until the shower is locked drop below [[days]]',
    'Dager til dusjen sperres faller under [[days]]',
    'Dagen tot douchevergrendeling zakt onder [[days]]',
    'Tage bis zur Duschsperre fallen unter [[days]]',
    'Les jours avant blocage de la douchette passent sous [[days]]',
    'I giorni al blocco della doccetta scendono sotto [[days]]',
    'Los días hasta el bloqueo de la ducha bajan de [[days]]',
    'Dni do zablokowania prysznica spadają poniżej [[days]]',
    'Dage til douchen spærres falder under [[days]]',
    'Dagar till duschen spärras sjunker under [[days]]',
    'Дней до блокировки душа становится меньше [[days]]',
    '세정 잠금까지 남은 일수가 [[days]] 아래로 떨어짐',
    'الأيام حتى قفل الدش تنخفض دون [[days]]',
  ),
  hint: T(
    'Days until the toilet stops the shower because it was not descaled. Fires once when the counter crosses below the limit.',
    'Dager til toalettet stopper dusjen fordi det ikke er avkalket. Utløses én gang når telleren krysser under grensen.',
    'Dagen tot het toilet de douche stopt omdat het niet is ontkalkt. Vuurt één keer wanneer de teller onder de grens zakt.',
    'Tage, bis das WC die Dusche sperrt, weil es nicht entkalkt wurde. Wird einmal ausgelöst, wenn der Zähler den Grenzwert unterschreitet.',
    'Jours avant que le WC bloque la douchette faute de détartrage. Se déclenche une fois lorsque le compteur passe sous la limite.',
    'Giorni prima che il WC blocchi la doccetta perché non è stato decalcificato. Si attiva una volta quando il contatore scende sotto il limite.',
    'Días hasta que el inodoro bloquea la ducha por no haberse descalcificado. Se activa una vez cuando el contador cruza por debajo del límite.',
    'Dni do chwili, gdy toaleta zablokuje prysznic z powodu braku odkamieniania. Uruchamia się raz, gdy licznik przekroczy limit w dół.',
    'Dage til toilettet stopper douchen, fordi det ikke er afkalket. Udløses én gang, når tælleren krydser under grænsen.',
    'Dagar tills toaletten stoppar duschen eftersom den inte har avkalkats. Utlöses en gång när räknaren passerar under gränsen.',
    'Дней до того, как унитаз заблокирует душ из-за невыполненного удаления накипи. Срабатывает один раз, когда счётчик опускается ниже предела.',
    '석회질 제거를 하지 않아 변기가 세정을 멈추기까지 남은 일수입니다. 카운터가 한도 아래로 내려갈 때 한 번만 실행됩니다.',
    'الأيام المتبقية حتى يوقف المرحاض الدش لعدم إزالة الترسبات. يُطلَق مرة واحدة عندما يعبر العدّاد تحت الحد.',
  ),
};

// "Descaling is active": the proxy's card with a hint of its own, because the bridge
// only knows the descaling status while physical maintenance is switched on.
const DESCALING_TEXT = {
  hint: T(
    'True while the toilet is descaling. The bridge only reports the descaling status while physical maintenance is switched on; otherwise the card fails.',
    'Sann mens toalettet avkalkes. Bridgen rapporterer bare avkalkingsstatus mens fysisk vedlikehold er slått på; ellers feiler kortet.',
    'Waar terwijl het toilet wordt ontkalkt. De bridge meldt de ontkalkingsstatus alleen terwijl fysiek onderhoud is ingeschakeld; anders mislukt de kaart.',
    'Wahr, solange das WC entkalkt wird. Die Bridge meldet den Entkalkungsstatus nur, solange die physische Wartung eingeschaltet ist; sonst schlägt die Karte fehl.',
    "Vrai pendant le détartrage du WC. Le bridge ne signale l'état du détartrage que lorsque l'entretien physique est activé ; sinon, la carte échoue.",
    'Vero mentre il WC è in decalcificazione. Il bridge segnala lo stato della decalcificazione solo mentre la manutenzione fisica è attivata; altrimenti la scheda fallisce.',
    'Verdadero mientras el inodoro se está descalcificando. El bridge solo informa del estado de la descalcificación mientras el mantenimiento físico está activado; de lo contrario, la tarjeta falla.',
    'Prawda podczas odkamieniania toalety. Mostek zgłasza stan odkamieniania tylko wtedy, gdy konserwacja fizyczna jest włączona; w przeciwnym razie karta kończy się błędem.',
    'Sand, mens toilettet afkalkes. Bridgen rapporterer kun afkalkningsstatus, mens fysisk vedligeholdelse er slået til; ellers fejler kortet.',
    'Sant medan toaletten avkalkas. Bridgen rapporterar bara avkalkningsstatus medan fysiskt underhåll är påslaget; annars misslyckas kortet.',
    'Истинно, пока в унитазе идёт удаление накипи. Мост сообщает статус удаления накипи, только пока включено физическое обслуживание; иначе карточка завершается ошибкой.',
    '변기에서 석회질 제거가 진행 중일 때 참입니다. 브리지는 현장 유지관리가 켜져 있는 동안에만 석회질 제거 상태를 알려 주며, 그렇지 않으면 카드가 실패합니다.',
    'صحيح أثناء إزالة الترسبات في المرحاض. لا يبلّغ الجسر عن حالة إزالة الترسبات إلا أثناء تشغيل الصيانة الفعلية؛ وإلا تفشل البطاقة.',
  ),
};

// Texts of the cards about the connection between Homey and the bridge, in all 13
// languages. The proxy's cards they are cloned from say "Bluetooth connection" and "the
// toilet", which is the proxy's own link; for the bridge it is a network connection to
// the ESP, and the Bluetooth link to the toilet has cards of its own ("Toilet connected",
// from the firmware's Homey app). The quoted card names below are those cards' titles;
// {toilet} is replaced by the title of the tile "Toilet connected" (aqc_toilet_connected
// in app.json) in the language's quotation marks, so the hint cannot name the tile by
// a title it does not have.
const LINK_TEXT = {
  lost: {
    title: {
      en: 'The connection to the bridge is lost',
      no: 'Forbindelsen til bridgen går tapt',
      nl: 'De verbinding met de bridge gaat verloren',
      de: 'Die Verbindung zur Bridge geht verloren',
      fr: 'La connexion au bridge est perdue',
      it: 'La connessione al bridge viene persa',
      es: 'Se pierde la conexión con el bridge',
      pl: "Połączenie z mostkiem zostaje utracone",
      da: 'Forbindelsen til bridgen mistes',
      sv: 'Anslutningen till bridgen förloras',
      ru: 'Соединение с мостом потеряно',
      ko: '브리지와의 연결이 끊김',
      ar: 'يُفقَد الاتصال بالجسر',
    },
    hint: {
      en: 'Fires when Homey has not been able to reach the bridge for a minute, not on a short drop or a restart of the bridge.',
      no: 'Utløses når Homey ikke har fått kontakt med bridgen på ett minutt, ikke ved et kort brudd eller en omstart av bridgen.',
      nl: 'Wordt geactiveerd wanneer Homey de bridge een minuut lang niet heeft kunnen bereiken, niet bij een korte onderbreking of een herstart van de bridge.',
      de: 'Wird ausgelöst, wenn Homey die Bridge eine Minute lang nicht erreichen konnte, nicht bei einer kurzen Unterbrechung oder einem Neustart der Bridge.',
      fr: "Se déclenche lorsque Homey n'a pas pu joindre le bridge pendant une minute, pas lors d'une courte coupure ou d'un redémarrage du bridge.",
      it: 'Si attiva quando Homey non riesce a raggiungere il bridge per un minuto, non per una breve interruzione o un riavvio del bridge.',
      es: 'Se activa cuando Homey no ha podido contactar con el bridge durante un minuto, no ante un corte breve o un reinicio del bridge.',
      pl: "Uruchamia się, gdy Homey przez minutę nie może połączyć się z mostkiem, a nie przy krótkiej przerwie lub restarcie mostka.",
      da: 'Udløses, når Homey ikke har kunnet nå bridgen i et minut, ikke ved et kort udfald eller en genstart af bridgen.',
      sv: 'Utlöses när Homey inte har kunnat nå bridgen på en minut, inte vid ett kort avbrott eller en omstart av bridgen.',
      ru: 'Срабатывает, когда Homey не может связаться с мостом в течение минуты, а не при коротком обрыве или перезапуске моста.',
      ko: '잠깐의 끊김이나 브리지 재시작이 아니라, Homey가 1분 동안 브리지에 연결하지 못했을 때 실행됩니다.',
      ar: 'يُطلَق عندما يتعذّر على Homey الوصول إلى الجسر لمدة دقيقة، لا عند انقطاع قصير أو إعادة تشغيل الجسر.',
    },
  },
  restored: {
    title: {
      en: 'The connection to the bridge is restored',
      no: 'Forbindelsen til bridgen er tilbake',
      nl: 'De verbinding met de bridge is hersteld',
      de: 'Die Verbindung zur Bridge ist wiederhergestellt',
      fr: 'La connexion au bridge est rétablie',
      it: 'La connessione al bridge viene ripristinata',
      es: 'Se restablece la conexión con el bridge',
      pl: "Połączenie z mostkiem zostaje przywrócone",
      da: 'Forbindelsen til bridgen genoprettes',
      sv: 'Anslutningen till bridgen återställs',
      ru: 'Соединение с мостом восстановлено',
      ko: '브리지와의 연결이 복구됨',
      ar: 'تتم استعادة الاتصال بالجسر',
    },
    hint: {
      en: 'Fires only after "The connection to the bridge is lost" has fired.',
      no: 'Utløses bare etter at «Forbindelsen til bridgen går tapt» er utløst.',
      nl: 'Wordt alleen geactiveerd nadat "De verbinding met de bridge gaat verloren" is geactiveerd.',
      de: 'Wird nur ausgelöst, nachdem „Die Verbindung zur Bridge geht verloren“ ausgelöst wurde.',
      fr: 'Se déclenche uniquement après « La connexion au bridge est perdue ».',
      it: 'Si attiva solo dopo che è scattato "La connessione al bridge viene persa".',
      es: 'Solo se activa después de «Se pierde la conexión con el bridge».',
      pl: "Uruchamia się tylko po wyzwoleniu „Połączenie z mostkiem zostaje utracone”.",
      da: 'Udløses kun, efter at "Forbindelsen til bridgen mistes" er udløst.',
      sv: 'Utlöses bara efter att ”Anslutningen till bridgen förloras” har utlösts.',
      ru: 'Срабатывает только после карточки «Соединение с мостом потеряно».',
      ko: '"브리지와의 연결이 끊김"이 실행된 뒤에만 실행됩니다.',
      ar: 'يُطلَق فقط بعد إطلاق «يُفقَد الاتصال بالجسر».',
    },
  },
  reachable: {
    title: {
      en: 'The bridge !{{is|is not}} reachable',
      no: 'Bridgen !{{er|er ikke}} tilgjengelig',
      nl: 'De bridge is !{{wel|niet}} bereikbaar',
      de: 'Die Bridge !{{ist|ist nicht}} erreichbar',
      fr: "Le bridge !{{est|n'est pas}} joignable",
      it: 'Il bridge !{{è|non è}} raggiungibile',
      es: 'El bridge !{{está|no está}} accesible',
      pl: 'Mostek !{{jest|nie jest}} osiągalny',
      da: 'Bridgen !{{kan|kan ikke}} nås',
      sv: 'Bridgen !{{är|är inte}} nåbar',
      ru: 'Мост !{{доступен|недоступен}}',
      ko: '브리지에 연결 !{{가능|불가}}',
      ar: 'الجسر !{{قابل للوصول|غير قابل للوصول}}',
    },
    hint: {
      en: 'Whether Homey has a connection to the bridge. This is not the same as {toilet}, which is the Bluetooth connection between the bridge and the toilet.',
      no: 'Om Homey har forbindelse til bridgen. Det er ikke det samme som {toilet}, som er Bluetooth-forbindelsen mellom bridgen og toalettet.',
      nl: 'Of Homey verbinding heeft met de bridge. Dit is niet hetzelfde als {toilet}, de Bluetooth-verbinding tussen de bridge en het toilet.',
      de: 'Ob Homey eine Verbindung zur Bridge hat. Das ist nicht dasselbe wie {toilet}, die Bluetooth-Verbindung zwischen der Bridge und der Toilette.',
      fr: "Indique si Homey est connecté au bridge. Ce n'est pas la même chose que {toilet}, la connexion Bluetooth entre le bridge et les toilettes.",
      it: 'Se Homey è connesso al bridge. Non è la stessa cosa di {toilet}, la connessione Bluetooth tra il bridge e il WC.',
      es: 'Si Homey tiene conexión con el bridge. No es lo mismo que {toilet}, la conexión Bluetooth entre el bridge y el inodoro.',
      pl: 'Czy Homey ma połączenie z mostkiem. To nie to samo co {toilet}, czyli połączenie Bluetooth między mostkiem a toaletą.',
      da: 'Om Homey har forbindelse til bridgen. Det er ikke det samme som {toilet}, som er Bluetooth-forbindelsen mellem bridgen og toilettet.',
      sv: 'Om Homey har anslutning till bridgen. Det är inte samma sak som {toilet}, som är Bluetooth-anslutningen mellan bridgen och toaletten.',
      ru: 'Есть ли у Homey соединение с мостом. Это не то же самое, что {toilet}: то есть Bluetooth-соединение между мостом и унитазом.',
      ko: 'Homey가 브리지에 연결되어 있는지 여부입니다. 브리지와 변기 사이의 Bluetooth 연결을 뜻하는 {toilet}과는 다릅니다.',
      ar: 'ما إذا كان Homey متصلاً بالجسر. هذا ليس مثل {toilet}، وهو اتصال Bluetooth بين الجسر والمرحاض.',
    },
  },
};

// This app's own cards, which the source has no equivalent of: cloned from the ESPHome
// proxy's cards in app.json (all 13 languages, hints and tokens included) and pointed at
// the bridge's capability with the same meaning. lib/bridge-flows.js knows these kinds.
// An entry without a capability is about the device as a whole; `text` replaces the
// proxy card's title, titleFormatted or hint (it must carry all 13 languages); `en`
// replaces only the English of such a field, where the proxy spells a word the British
// way ("odour") and the bridge's tiles as the firmware does ("odor"). Other
// fields (`active`) go into the map entry as they are. `inPlace`: the
// card takes the place, and the id, of the source's card of that id (a binary sensor,
// which the source words like a switch), where the source has it in its list. The
// cards about the two showers are the proxy's word for word, so both device types say
// "the anal shower" and "the lady shower".
//   start / stop   press the toggle button `cap` only when the sensor `active` says the
//                  function is not running / is running: the firmware only has toggles
//   fault_on / fault_off / fault   the toilet's fault, read from the "Last error" text
//   busy           a status sensor that is not at the first (idle) text of its list
const FROM_PROXY = [
  { from: 'aquaclean_visit_longer_than', id: 'visit_longer_than', kind: 'visit', cap: 'aqc_user_present' },
  { from: 'aquaclean_days_until_descaling_below', id: 'days_until_descaling_below', kind: 'below', cap: 'aqc_descaling_days' },
  { from: 'aquaclean_days_until_filter_below', id: 'days_until_filter_below', kind: 'below', cap: 'aqc_filter_days' },
  { from: 'aquaclean_connection_lost', id: 'connection_lost', kind: 'link_lost', text: LINK_TEXT.lost },
  { from: 'aquaclean_connection_restored', id: 'connection_restored', kind: 'link_restored', text: LINK_TEXT.restored },
  { from: 'aquaclean_condition_connected', id: 'reachable', kind: 'reachable', text: LINK_TEXT.reachable },
  { from: 'aquaclean_days_until_descaling_below', id: 'shower_restricted_in_below', kind: 'below', cap: 'aqc_shower_restricted_in', text: RESTRICTED_TEXT },
  { from: 'aquaclean_action_anal_shower_start', id: 'shower_start', kind: 'start', cap: 'aqc_shower', active: 'aqc_shower_active' },
  { from: 'aquaclean_action_anal_shower_stop', id: 'shower_stop', kind: 'stop', cap: 'aqc_shower', active: 'aqc_shower_active' },
  { from: 'aquaclean_action_lady_shower_start', id: 'lady_shower_start', kind: 'start', cap: 'aqc_lady_shower', active: 'aqc_lady_shower_active' },
  { from: 'aquaclean_action_lady_shower_stop', id: 'lady_shower_stop', kind: 'stop', cap: 'aqc_lady_shower', active: 'aqc_lady_shower_active' },
  { from: 'aquaclean_action_dryer_start', id: 'dryer_start', kind: 'start', cap: 'aqc_dryer_toggle', active: 'aqc_dryer_active' },
  { from: 'aquaclean_action_dryer_stop', id: 'dryer_stop', kind: 'stop', cap: 'aqc_dryer_toggle', active: 'aqc_dryer_active' },
  { from: 'aquaclean_error_occurred', id: 'fault_occurred', kind: 'fault_on', cap: 'aqc_last_error' },
  { from: 'aquaclean_error_cleared', id: 'fault_cleared', kind: 'fault_off', cap: 'aqc_last_error' },
  { from: 'aquaclean_condition_error', id: 'has_fault', kind: 'fault', cap: 'aqc_last_error' },
  { from: 'aquaclean_condition_descaling', id: 'descaling_active', kind: 'busy', cap: 'aqc_descaling_status', text: DESCALING_TEXT },
  { from: 'aquaclean_user_sitting_true', id: 'seated_on', kind: 'on', cap: 'aqc_user_present', inPlace: true },
  { from: 'aquaclean_user_sitting_false', id: 'seated_off', kind: 'off', cap: 'aqc_user_present', inPlace: true },
  { from: 'aquaclean_condition_user_sitting', id: 'seated_is_on', kind: 'is_on', cap: 'aqc_user_present', inPlace: true },
  { from: 'aquaclean_anal_shower_running_true', id: 'shower_active_on', kind: 'on', cap: 'aqc_shower_active', inPlace: true },
  { from: 'aquaclean_anal_shower_running_false', id: 'shower_active_off', kind: 'off', cap: 'aqc_shower_active', inPlace: true },
  { from: 'aquaclean_condition_anal_shower', id: 'shower_active_is_on', kind: 'is_on', cap: 'aqc_shower_active', inPlace: true },
  { from: 'aquaclean_lady_shower_running_true', id: 'lady_shower_active_on', kind: 'on', cap: 'aqc_lady_shower_active', inPlace: true },
  { from: 'aquaclean_lady_shower_running_false', id: 'lady_shower_active_off', kind: 'off', cap: 'aqc_lady_shower_active', inPlace: true },
  { from: 'aquaclean_condition_lady_shower', id: 'lady_shower_active_is_on', kind: 'is_on', cap: 'aqc_lady_shower_active', inPlace: true },
  { from: 'aquaclean_dryer_running_true', id: 'dryer_active_on', kind: 'on', cap: 'aqc_dryer_active', inPlace: true },
  { from: 'aquaclean_dryer_running_false', id: 'dryer_active_off', kind: 'off', cap: 'aqc_dryer_active', inPlace: true },
  { from: 'aquaclean_condition_dryer', id: 'dryer_active_is_on', kind: 'is_on', cap: 'aqc_dryer_active', inPlace: true },
  // "Odor extraction running": not an entity of the firmware but worked out by the
  // device, as on the proxy, whose cards these are.
  { from: 'aquaclean_odour_extraction_running_true', id: 'odor_running_on', kind: 'on', cap: 'aqc_odor_running', text: { hint: ODOR_RUNNING_TEXT.started.hint }, en: ODOR_RUNNING_TEXT.started.en },
  { from: 'aquaclean_odour_extraction_running_false', id: 'odor_running_off', kind: 'off', cap: 'aqc_odor_running', text: { hint: ODOR_RUNNING_TEXT.stopped.hint }, en: ODOR_RUNNING_TEXT.stopped.en },
  { from: 'aquaclean_condition_odour', id: 'odor_running_is_on', kind: 'is_on', cap: 'aqc_odor_running', text: { hint: ODOR_RUNNING_TEXT.running.hint }, en: ODOR_RUNNING_TEXT.running.en },
];
const IN_PLACE = new Map(FROM_PROXY.filter((own) => own.inPlace).map((own) => [own.id, own]));
// Kinds of the cards built in step 2c of main():
//   stored_set / stored_switch / stored_above / stored_is_on   a stored setting, picked
//                  by the card's setting and profile arguments (`settings` in the map:
//                  setting id -> profile -> capability id; `labels`: its name)
//   enroll         start the two minutes in which a phone or watch hands over its key
const CONDITION_KINDS = new Set(['is_on', 'above', 'equals', 'reachable', 'fault', 'busy', 'stored_above', 'stored_is_on']);
const ACTION_KINDS = new Set(['press', 'turn_on', 'turn_off', 'toggle', 'set', 'start', 'stop', 'stored_set', 'stored_switch', 'enroll']);

// What stands between the entity's name and the inversion in the source's "is on"
// condition, per language ("Dryer is !{on|off}"; the source's homey/tools/templates.py).
const IS_ON_TAIL = {
  en: ' is', nl: ' is', de: ' ist', fr: ' est', it: ' è', sv: ' är', no: ' er', es: ' está', da: ' er', ru: ':', pl: ':', ko: ':', ar: '',
};

// What the source's "changed" trigger puts before and after the name, per language.
const CHANGED_AROUND = {
  en: ['', ' changed'], nl: ['', ' is gewijzigd'], de: ['', ' hat sich geändert'], fr: ['', ' a changé'],
  it: ['', ' è cambiato'], sv: ['', ' ändrades'], no: ['', ' endret seg'], es: ['', ' ha cambiado'],
  da: ['', ' blev ændret'], ru: ['', ': значение изменилось'], pl: ['', ': zmiana wartości'], ko: ['', ' 변경됨'],
  ar: ['تغيّر ', ''],
};

// Template card item per spec kind, for capabilities the source has no card item for.
// The source's name of the template entity is read from the card named in NAME_CARD.
const TEMPLATE_BY_KIND = { textsensor: 'descaling_state', numsensor: 'days_until_descaling' };
const NAME_CARD = { descaling_state: 'equals', days_until_descaling: 'above' };

// Event-like sensors: the firmware publishes them on every event, even with an unchanged
// value (remote_link.cpp publishes "<button> (<state>)" on each press), so their
// "changed" card fires on every update. See lib/bridge-flows.js onState.
const EVERY_UPDATE = new Set(['aqc_remote_last_button']);

function fail(msg) {
  console.error(`gen-bridge-flow: ${msg}`);
  process.exit(1);
}

const clone = (v) => JSON.parse(JSON.stringify(v));

// Apply fn to every string in a JSON value.
function mapStrings(v, fn) {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn));
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = mapStrings(x, fn);
    return out;
  }
  return v;
}

// Homey's condition inversion is !{{a|b}}; the source writes !{a|b}.
const fixInversion = (s) => s.replace(/!\{(?!\{)([^{}]*)\}/g, '!{{$1}}');

const DEVICE_ARG = { name: 'device', type: 'device', filter: 'driver_id=bridge' };

function sectionOf(kind) {
  if (TRIGGER_KINDS.has(kind)) return 'triggers';
  if (CONDITION_KINDS.has(kind)) return 'conditions';
  if (ACTION_KINDS.has(kind)) return 'actions';
  return null;
}

function main() {
  const upDir = process.argv[2];
  if (!upDir) fail('usage: node tools/gen-bridge-flow.js <upstream-homey-dir>');
  const { items } = JSON.parse(fs.readFileSync(path.join(upDir, 'lib', 'entities.json'), 'utf8'));
  const upFlow = JSON.parse(fs.readFileSync(path.join(upDir, 'drivers', 'aquaclean', 'driver.flow.compose.json'), 'utf8'));
  const upCard = new Map();
  for (const section of ['triggers', 'conditions', 'actions']) {
    for (const c of upFlow[section] || []) upCard.set(c.id, c);
  }

  const app = JSON.parse(fs.readFileSync(APP_JSON, 'utf8'));
  const specByKey = new Map(SPECS.filter((s) => s.bridgeKey).map((s) => [s.bridgeKey, s]));

  const out = { triggers: [], conditions: [], actions: [] };
  const map = [];
  const covered = new Set();
  const skippedItems = [];

  // The options of an autocomplete when the device cannot say (it is away): for an
  // enum the ids with their names in all 13 languages (lib/bridge-flows.js picks
  // Homey's), which are the value titles of its capability, or for an enum that is
  // Flow-only the firmware's own list; for a status sensor its English texts (the id
  // is the text, in the firmware's language); else the option ids, which are English.
  function staticOptions(spec, id) {
    const named = (name, where) => {
      const missing = LANGS.filter((l) => typeof name[l] !== 'string' || !name[l]);
      if (missing.length) fail(`${id}: ${where} lacks ${missing.join(',')}`);
      return Object.fromEntries(LANGS.map((l) => [l, name[l]]));
    };
    if (spec.kind === 'enum' && app.capabilities[spec.cap]) {
      const values = app.capabilities[spec.cap].values || [];
      if (values.length !== spec.options.length) fail(`${id}: run tools/gen-app-json.js first (values of ${spec.cap})`);
      return values.map((v) => ({ id: v.id, name: named(v.title, `value ${v.id} of ${spec.cap}`) }));
    }
    if (spec.kind === 'enum' && spec.optionKeys) {
      const titles = optionTable.titlesFor(spec.optionKeys, spec.options);
      return spec.options.map((option, i) => ({ id: option, name: named(titles[i], `option ${option} of ${spec.cap}`) }));
    }
    if (spec.kind !== 'enum' && spec.optionKeys) return optionTable.candidates(spec.optionKeys, null, 'en');
    if (spec.faultText) return optionTable.candidates(['last_error_text'], null, 'en', { first: 1 });
    if (!spec.options || !spec.options.length) fail(`${id}: autocomplete card for ${spec.cap} without options`);
    return spec.options;
  }

  function addCard(source, id, kind, target, spec, extra = {}) {
    const section = sectionOf(kind);
    if (!section) fail(`unknown card kind "${kind}" (${id})`);
    const card = mapStrings(clone(source), fixInversion);
    card.id = PREFIX + id;
    const args = card.args || [];
    if (args.some((a) => a.type === 'device')) fail(`${id} already has a device argument`);
    // A status sensor whose texts are known: pick the text instead of typing it in the
    // firmware's language. What is typed stays allowed (`free` in the map).
    let free = false;
    if (kind === 'equals' && spec && spec.kind !== 'enum' && (spec.optionKeys || spec.faultText)) {
      for (const a of args) {
        if (a.name !== 'value' || a.type !== 'text') continue;
        a.type = 'autocomplete';
        free = true;
      }
    }
    card.args = [DEVICE_ARG, ...args];
    out[section].push(card);

    const entry = { id: card.id, kind, ...target, ...extra };
    const token = (card.tokens || [])[0];
    if (token) entry.token = token.type;
    if (kind === 'changed' && target.cap && EVERY_UPDATE.has(target.cap)) entry.everyUpdate = true;
    if ((card.args || []).some((a) => a.type === 'autocomplete')) entry.options = staticOptions(spec, id);
    if (free) entry.free = true;
    map.push(entry);
  }

  const groupKnown = (spec) => {
    const group = groupOfSpec(spec);
    if (group === null || group === undefined) fail(`${spec.cap}: ${spec.bridgeKey} is not in lib/bridge-match.json; run tools/gen-bridge-match.js first`);
  };
  // The hint a card of the source gets from HINTS, or null. kind: the kind of the card.
  function hintFor(item, spec, kind) {
    for (const hint of HINTS) {
      const applies = (hint.items && hint.items.includes(item.id))
        || (hint.maintenance && spec && commandGate(spec).maintenance);
      if (applies) return TRIGGER_KINDS.has(kind) && hint.trigger ? hint.trigger : hint.text;
    }
    return null;
  }
  for (const hint of HINTS) {
    for (const text of [hint.text, hint.trigger].filter(Boolean)) {
      const missing = LANGS.filter((l) => typeof text[l] !== 'string' || !text[l]);
      if (missing.length) fail(`a hint lacks ${missing.join(',')}`);
      for (const l of LANGS) if (/\u2014| \u2013 /.test(text[l])) fail(`a hint has a dash (${l})`);
    }
  }

  // ---- what a card is called ------------------------------------------------------
  //
  // The source builds every title from a sentence per kind and language ("{s} turned
  // on", "Turn on {s}", "{s}: !{켜짐|꺼짐}") and its own name of the entity. That name is
  // read back out of one of the item's cards where the sentence leaves it at a known
  // place: in front of the inversion of a condition (in front of the colon in Korean;
  // an "is on" condition has the words of IS_ON_TAIL in between), the whole title of a
  // button's card, or for an entity with neither (a time of day) what CHANGED_AROUND
  // leaves of its "changed" card. null: the cards do not name the entity (the remote control's
  // buttons). A source that changes its sentences makes this fail, not guess: the name
  // must then be found exactly once in every card of the item (renamed()).
  function sourceNames(item) {
    const condition = ['is_on', 'above', 'equals'].find((k) => item.cards.includes(k));
    const kind = condition || ['press', 'changed'].find((k) => item.cards.includes(k));
    if (!kind) {
      if (item.cards.every((k) => k === 'any' || k === 'one')) return null;
      fail(`${item.id}: none of its cards (${item.cards.join(', ')}) tells the source's name of the entity`);
    }
    const card = upCard.get(`${item.id}_${kind}`);
    if (!card) fail(`source card ${item.id}_${kind} is missing`);
    const names = {};
    for (const l of LANGS) {
      const t = card.title && card.title[l];
      if (typeof t !== 'string') fail(`${item.id}_${kind} lacks title.${l}`);
      let name = t;
      if (kind === 'is_on') {
        name = t.split(' !{')[0];
        if (name === t || !name.endsWith(IS_ON_TAIL[l])) fail(`${item.id}_is_on title.${l} "${t}" is not "<name>${IS_ON_TAIL[l]} !{...}"`);
        name = name.slice(0, name.length - IS_ON_TAIL[l].length);
      } else if (kind === 'changed') {
        const [before, after] = CHANGED_AROUND[l];
        if (!t.startsWith(before) || !t.endsWith(after) || t.length <= before.length + after.length) {
          fail(`${item.id}_changed title.${l} "${t}" is not "${before}<name>${after}"`);
        }
        name = t.slice(before.length, t.length - after.length);
      } else if (kind !== 'press') {
        name = l === 'ko' ? t.split(': ')[0] : t.split(' !{')[0];
        if (name === t) fail(`cannot find the entity name in ${item.id}_${kind} title.${l}: "${t}"`);
      }
      name = name.trim();
      if (!name) fail(`cannot find the entity name in ${item.id}_${kind} title.${l}: "${t}"`);
      names[l] = name;
    }
    return names;
  }
  const allLangs = (text, where) => {
    const missing = LANGS.filter((l) => typeof text[l] !== 'string' || !text[l]);
    if (missing.length) fail(`${where} lacks ${missing.join(',')}`);
    for (const l of LANGS) if (/\u2014| \u2013 /.test(text[l])) fail(`${where}.${l} has a dash`);
    return Object.fromEntries(LANGS.map((l) => [l, text[l]]));
  };
  // The title of a card in a language that has a sentence of its own for this kind
  // (SENTENCES), or null: the name alone before or after a colon. The source's card
  // must have the shape the sentence was written for: one argument named "value" where
  // the sentence has a value, none where it has not.
  function ownSentence(l, kind, field, subject, sourceText, cardId) {
    const sentence = SENTENCES[l] && SENTENCES[l][kind];
    if (!sentence) return null;
    const takesValue = sentence.includes('{v}');
    const slot = field === 'title' ? '…' : '[[value]]';
    if (field === 'titleFormatted' && !takesValue) fail(`${cardId}: the ${l} sentence for "${kind}" has no place for the arguments of its titleFormatted`);
    if (takesValue && !sourceText.includes(slot)) fail(`${cardId}: ${field}.${l} "${sourceText}" has no ${slot}, which the ${l} sentence for "${kind}" expects`);
    if (!takesValue && /\[\[|…/.test(sourceText)) fail(`${cardId}: ${field}.${l} "${sourceText}" takes a value the ${l} sentence for "${kind}" has no place for`);
    if ((/!\{/.test(sourceText)) !== sentence.includes('!{{')) fail(`${cardId}: the ${l} sentence for "${kind}" and the source disagree on the inversion`);
    return sentence.replace('{n}', () => subject).replace('{v}', () => slot);
  }
  // The source's card with the entity's name swapped for the title of our capability.
  function renamed(source, cardId, names, spec, kind) {
    const capTitle = (app.capabilities[spec.cap] || {}).title || {};
    const missing = LANGS.filter((l) => !capTitle[l]);
    if (missing.length) fail(`${spec.cap} title lacks ${missing.join(',')}; run tools/gen-app-json.js and tools/i18n.js first`);
    const card = clone(source);
    for (const field of ['title', 'titleFormatted']) {
      if (!card[field]) continue;
      for (const l of LANGS) {
        const s = card[field][l];
        if (typeof s !== 'string') fail(`${cardId}: ${field}.${l} is missing`);
        const count = s.split(names[l]).length - 1;
        if (count !== 1) fail(`${cardId}: ${field}.${l} "${s}" contains the source name "${names[l]}" ${count} times, expected once`);
        // A Flow title may not have parentheses: an aside in a tile's title
        // ("Apple Home (HomeKit)") is left out of the card's.
        const subject = capTitle[l].replace(/\s*[(\uff08][^()\uff08\uff09]*[)\uff09]\s*/g, ' ').trim();
        card[field][l] = ownSentence(l, kind, field, subject, s, cardId) || s.replace(names[l], () => subject);
      }
    }
    return card;
  }
  // The profiles as the source's cards list them; a title without its arguments names
  // the profile argument by that label without its number ("User profile …").
  const profileSource = upCard.get('profile_delete_press');
  if (!profileSource) fail('source card profile_delete_press is missing');
  const sourceProfileArg = (profileSource.args || []).find((a) => a.name === 'profile');
  if (!sourceProfileArg || !sourceProfileArg.values || !sourceProfileArg.values.length) fail('source card profile_delete_press has no profile argument');
  const profileWord = {};
  for (const l of LANGS) {
    const label = sourceProfileArg.values[0].label && sourceProfileArg.values[0].label[l];
    const word = typeof label === 'string' ? label.replace(/\s*1\s*$/, '').trim() : '';
    if (!word || word === label) fail(`cannot read the word for "profile" from the source's profile label (${l}): "${label}"`);
    profileWord[l] = word;
  }
  const plainTitle = (formatted) => Object.fromEntries(LANGS.map((l) => [
    l, formatted[l].replace('[[profile]]', `${profileWord[l]} …`).replace(/\[\[\w+\]\]/g, '…'),
  ]));
  // The title of a card that is worded in tools/bridge-flow-texts.js, or null.
  function ownTitle(item, kind) {
    const cardId = `${item.id}_${kind}`;
    const worded = ITEM_TITLES[item.id];
    if (worded) {
      if (!worded[kind]) fail(`${cardId}: tools/bridge-flow-texts.js words ${item.id} but has no "${kind}" title for it`);
      return { title: allLangs(worded[kind], `${cardId} title`) };
    }
    if (PROFILE_CARD_TITLES[cardId]) {
      const titleFormatted = allLangs(PROFILE_CARD_TITLES[cardId], `${cardId} titleFormatted`);
      return { title: plainTitle(titleFormatted), titleFormatted };
    }
    return null;
  }
  // The keys of the remote control as this app names them (REMOTE_KEYS): the labels of
  // every key in all 13 languages, and the keys the source does not list. item: the
  // source's item of the event entity, with its own labels.
  function remoteKeys(item) {
    const LONG = '_long';
    const labels = clone(item.labels);
    for (const [key, label] of Object.entries(labels)) allLangs(label, `source label of ${key}`);
    // What the source puts after a key's name for its long press, per language.
    const suffix = {};
    for (const l of LANGS) {
      const short = (labels.shower || {})[l];
      const long = (labels[`shower${LONG}`] || {})[l];
      if (typeof short !== 'string' || typeof long !== 'string' || !long.startsWith(short) || long.length === short.length) {
        fail(`cannot read the long press suffix from the source's labels of "shower" (${l})`);
      }
      suffix[l] = long.slice(short.length);
    }
    const put = (key, label, where) => {
      labels[key] = allLangs(label, where);
      labels[key + LONG] = Object.fromEntries(LANGS.map((l) => [l, labels[key][l] + suffix[l]]));
    };
    for (const [key, cap] of Object.entries(REMOTE_KEYS.tiles)) {
      if (!labels[key] || !labels[key + LONG]) fail(`REMOTE_KEYS.tiles names "${key}", which is no key of the source`);
      const title = (app.capabilities[cap] || {}).title;
      if (!title) fail(`REMOTE_KEYS.tiles: ${cap} has no title; run tools/gen-app-json.js first`);
      put(key, title, `title of ${cap}`);
    }
    const added = [];
    const add = (key, label, where) => {
      if (labels[key] || labels[key + LONG]) fail(`"${key}" is a key of the source now: take it out of REMOTE_KEYS`);
      put(key, label, where);
      added.push(key);
    };
    for (const [key, label] of Object.entries(REMOTE_KEYS.added)) add(key, label, `REMOTE_KEYS.added.${key}`);
    for (const [key, { like, from, to }] of Object.entries(REMOTE_KEYS.numbered)) {
      const base = labels[like];
      if (!base) fail(`REMOTE_KEYS.numbered.${key}: "${like}" is no key of the source`);
      const label = {};
      for (const l of LANGS) {
        if (base[l].split(from).length !== 2) fail(`REMOTE_KEYS.numbered.${key}: the ${l} label of "${like}" does not have "${from}" exactly once`);
        label[l] = base[l].replace(from, () => to);
      }
      add(key, label, `REMOTE_KEYS.numbered.${key}`);
    }
    return { labels, added, LONG };
  }

  const usedTitles = new Set();
  const placed = new Set(); // FROM_PROXY cards that took the place of a source card

  // Why the source's cards of a spec are left out, or null: a stored setting has this
  // app's own four cards (step 2c), and some things are set up from the repair view only.
  const ownCardsOnly = (spec) => {
    if (spec.stored) return 'has the stored-setting cards';
    return spec.noCards ? 'no cards' : null;
  };

  // 1. The source's cards for every entity we have a capability for.
  for (const item of items) {
    let target;
    let spec;
    if (item.profiles) {
      const profiles = {};
      for (const [p, key] of Object.entries(item.profiles)) {
        const s = specByKey.get(key);
        if (s) profiles[p] = s.cap;
      }
      const n = Object.keys(profiles).length;
      if (!n) { skippedItems.push(item.id); continue; }
      if (n !== Object.keys(item.profiles).length) fail(`${item.id}: only ${n} of its profile entities are capabilities`);
      target = { profiles };
      spec = specByKey.get(Object.values(item.profiles)[0]);
      if (ownCardsOnly(spec)) { skippedItems.push(`${item.id} (${ownCardsOnly(spec)})`); continue; }
      Object.values(profiles).forEach((c) => covered.add(c));
    } else {
      spec = specByKey.get(item.key);
      if (!spec) { skippedItems.push(item.id); continue; }
      // A Homey system capability (alarm_problem) already gets Homey's own Flow cards.
      if (spec.system) { skippedItems.push(`${item.id} (Homey's own ${spec.cap} cards)`); continue; }
      if (ownCardsOnly(spec)) { skippedItems.push(`${item.id} (${ownCardsOnly(spec)})`); continue; }
      target = { cap: spec.cap };
      covered.add(spec.cap);
    }
    // A moment in time: the device turns it into a local date (kind 'timestamp').
    if (item.timestamp && spec.kind !== 'timestamp') fail(`${item.id}: a timestamp item needs a spec of kind 'timestamp'`);
    for (const s of item.profiles ? Object.values(target.profiles).map((cap) => SPECS.find((x) => x.cap === cap)) : [spec]) groupKnown(s);
    // A card that takes a profile is about six capabilities, and a Flow-only entity has
    // no tile to be named after: those keep the source's wording, unless they are
    // worded here (PROFILE_CARD_TITLES).
    const names = item.profiles || !isCapability(spec) ? null : sourceNames(item);
    for (const kind of item.cards) {
      if (SKIP_CARDS.has(`${item.id}_${kind}`)) continue;
      const source = upCard.get(`${item.id}_${kind}`);
      if (!source) fail(`source card ${item.id}_${kind} is missing`);
      // A binary sensor that has a card of the same meaning on the proxy: that card,
      // here, under the source's id.
      const proxied = IN_PLACE.get(`${item.id}_${kind}`);
      if (proxied) {
        if (proxied.kind !== kind || proxied.cap !== spec.cap) fail(`${proxied.id}: FROM_PROXY says ${proxied.kind} of ${proxied.cap}, the source ${kind} of ${spec.cap}`);
        if ((source.args || []).length || (source.tokens || []).length) fail(`${proxied.id}: the source card has arguments or tokens, the proxy card that replaces it has none`);
        addProxyCard(proxied);
        continue;
      }
      // A button's card is its tile's title: fine where that says what pressing does.
      if (kind === 'press' && isCapability(spec) && !item.profiles && !PRESS_TITLES[item.id] && !PRESS_TILE_IS_ACTION.has(spec.cap)) {
        fail(`${item.id}_press: is the tile title of ${spec.cap} ("${spec.title.en}") an action? List it in PRESS_TILE_IS_ACTION, or word the card in PRESS_TITLES (tools/bridge-flow-texts.js)`);
      }
      const own = ownTitle(item, kind);
      if (own) usedTitles.add(`${item.id}_${kind}`);
      // eslint-disable-next-line no-nested-ternary
      const card = own ? { ...clone(source), ...own } : names ? renamed(source, `${item.id}_${kind}`, names, spec, kind) : clone(source);
      if (own && !own.titleFormatted && card.titleFormatted) fail(`${item.id}_${kind} has arguments: its own title needs a titleFormatted`);
      const hint = hintFor(item, spec, kind);
      if (hint && !card.hint) card.hint = clone(hint);
      // The remote control's buttons: the "any button" trigger names the button in its
      // token, in the user's language, and the "specific button" trigger lists them all
      // (the labels of the source with this app's own, all 13 languages: remoteKeys).
      const remote = item.labels ? remoteKeys(item) : null;
      if (remote && kind === 'one') {
        const arg = (card.args || []).find((x) => x.name === 'button');
        if (!arg || !Array.isArray(arg.values)) fail(`${item.id}_one has no button dropdown`);
        const ids = arg.values.map((v) => v.id);
        // The source lists the short presses first, then the long ones.
        const firstLong = ids.findIndex((id) => id.endsWith(remote.LONG));
        if (firstLong < 1 || ids.slice(firstLong).some((id) => !id.endsWith(remote.LONG))) fail(`${item.id}_one: the buttons are not listed short presses first`);
        const order = [...ids.slice(0, firstLong), ...remote.added, ...ids.slice(firstLong), ...remote.added.map((key) => key + remote.LONG)];
        if (order.length !== Object.keys(remote.labels).length) fail(`${item.id}_one: the dropdown and the labels do not list the same buttons`);
        arg.values = order.map((id) => {
          if (!remote.labels[id]) fail(`${item.id}_one: no label for "${id}"`);
          return { id, label: remote.labels[id] };
        });
      }
      if (remote && kind === 'any') {
        // The example of the token is a button's name, as the token gives it.
        for (const token of card.tokens || []) if (token.name === 'button') token.example = remote.labels.shower.en;
      }
      const extra = remote && kind === 'any' ? { labels: remote.labels } : {};
      addCard(card, `${item.id}_${kind}`, kind, target, spec, extra);
    }
  }

  // 2. Capabilities the source has no card item for: build from a template card.
  for (const spec of SPECS) {
    if (covered.has(spec.cap) || DERIVED_KINDS.has(spec.kind) || spec.system || ownCardsOnly(spec)) continue;
    if (!spec.bridgeKey) fail(`${spec.cap} has no bridgeKey`);
    if (spec.ownCard) {
      const own = OWN_CARDS[spec.cap];
      if (!own) fail(`${spec.cap} has ownCard but tools/bridge-flow-texts.js OWN_CARDS has no card for it`);
      groupKnown(spec);
      const card = { title: allLangs(own.title, `${own.id} title`) };
      if (own.hint) card.hint = allLangs(own.hint, `${own.id} hint`);
      addCard(card, own.id, own.kind, { cap: spec.cap }, spec);
      covered.add(spec.cap);
      continue;
    }
    if (!isCapability(spec)) fail(`${spec.cap} is Flow-only but the source has no cards for ${spec.bridgeKey}`);
    groupKnown(spec);
    const templateId = TEMPLATE_BY_KIND[spec.kind];
    if (!templateId) fail(`${spec.cap} (${spec.kind}) has no source card item and no template`);
    const template = items.find((i) => i.id === templateId);
    const nameCard = `${templateId}_${NAME_CARD[templateId]}`;
    const capTitle = (app.capabilities[spec.cap] || {}).title || {};
    const missing = LANGS.filter((l) => !capTitle[l]);
    if (missing.length) fail(`${spec.cap} title lacks ${missing.join(',')}; run tools/i18n.js first`);
    // The source's localized entity name is what precedes the inversion in the title of
    // the template's condition (ko puts the verb last and separates the name with a
    // colon instead).
    const eq = upCard.get(nameCard);
    if (!eq) fail(`template ${templateId} has no card ${nameCard} to read its name from`);
    const names = {};
    for (const l of LANGS) {
      const t = eq.title && eq.title[l];
      if (typeof t !== 'string') fail(`template ${nameCard} lacks title.${l}`);
      const name = (l === 'ko' ? t.split(': ')[0] : t.split(' !{')[0]).trim();
      if (!name || name === t) fail(`cannot find the entity name in ${nameCard} title.${l}: "${t}"`);
      names[l] = name;
    }
    for (const kind of template.cards) {
      const source = upCard.get(`${templateId}_${kind}`);
      if (!source) fail(`template card ${templateId}_${kind} is missing`);
      const card = clone(source);
      for (const field of ['title', 'titleFormatted']) {
        if (!card[field]) continue;
        for (const l of LANGS) {
          const s = card[field][l];
          if (typeof s !== 'string') fail(`${templateId}_${kind}: ${field}.${l} is missing`);
          const count = s.split(names[l]).length - 1;
          if (count !== 1) fail(`${templateId}_${kind}: ${field}.${l} contains "${names[l]}" ${count} times, expected once`);
          card[field][l] = ownSentence(l, kind, field, capTitle[l], s, `${spec.bridgeKey}_${kind}`) || s.replace(names[l], () => capTitle[l]);
        }
      }
      const hint = hintFor({ id: spec.bridgeKey }, spec, kind);
      if (hint && !card.hint) card.hint = clone(hint);
      addCard(card, `${spec.bridgeKey}_${kind}`, kind, { cap: spec.cap }, spec);
    }
    covered.add(spec.cap);
  }

  // 2b. This app's own cards, cloned from the proxy's (the ones that take the place of a
  // card of the source were added there, in step 1).
  for (const own of FROM_PROXY) {
    if (own.inPlace) {
      if (!placed.has(own.id)) fail(`${own.id}: FROM_PROXY replaces a card the source does not have`);
      continue;
    }
    addProxyCard(own);
  }
  for (const cap of Object.keys(OWN_CARDS)) {
    if (!SPECS.some((s) => s.cap === cap && s.ownCard)) fail(`OWN_CARDS has a card for ${cap}, which is not a spec with ownCard`);
  }

  // The tile "Toilet connected" as a text quotes it: its title, in the language's marks.
  function quotedToilet(l) {
    const title = ((app.capabilities.aqc_toilet_connected || {}).title || {})[l];
    if (typeof title !== 'string' || !title) fail(`aqc_toilet_connected has no title in ${l}; run tools/gen-app-json.js first`);
    if (!QUOTES[l]) fail(`QUOTES lacks ${l}`);
    return `${QUOTES[l][0]}${title}${QUOTES[l][1]}`;
  }

  function addProxyCard(own) {
    const section = sectionOf(own.kind);
    if (!section) fail(`${own.id}: unknown card kind "${own.kind}"`);
    const source = (app.flow[section] || []).find((c) => c.id === own.from && !c.id.startsWith(PREFIX));
    if (!source) fail(`proxy card ${own.from} not found among the ${section} in app.json`);
    const spec = own.cap ? SPECS.find((s) => s.cap === own.cap) : null;
    if (own.cap && !spec) fail(`${own.id}: capability ${own.cap} is not a bridge capability`);
    const card = clone(source);
    card.args = (card.args || []).filter((a) => a.type !== 'device');
    for (const [field, text] of Object.entries(own.text || {})) {
      const missing = LANGS.filter((l) => typeof text[l] !== 'string' || !text[l]);
      if (missing.length) fail(`${own.id}: its own ${field} lacks ${missing.join(',')}`);
      for (const l of LANGS) {
        if (/\u2014| \u2013 /.test(text[l])) fail(`${own.id}: its own ${field}.${l} has a dash`);
      }
      card[field] = Object.fromEntries(LANGS.map((l) => [l, text[l].replace('{toilet}', () => quotedToilet(l))]));
      for (const l of LANGS) if (/(^|[^{!])\{[a-z_]+\}/.test(card[field][l])) fail(`${own.id}: its own ${field}.${l} has a placeholder nothing fills`);
    }
    for (const [field, text] of Object.entries(own.en || {})) {
      if (!card[field] || typeof card[field].en !== 'string') fail(`${own.id}: the proxy card has no ${field} to give another English`);
      if (typeof text !== 'string' || !text || /\u2014| \u2013 /.test(text)) fail(`${own.id}: its English ${field} is empty or has a dash`);
      card[field].en = text;
    }
    if (own.inPlace) placed.add(own.id);
    const extra = {};
    if (own.active) {
      if (!SPECS.some((x) => x.cap === own.active && isCapability(x))) fail(`${own.id}: ${own.active} is not a bridge capability`);
      extra.active = own.active;
    }
    addCard(card, own.id, own.kind, own.cap ? { cap: own.cap } : {}, spec, extra);
    if (own.cap) covered.add(own.cap);
  }

  // 2c. The stored settings, and linking a device to a profile.
  const ownText = (text, where) => {
    const missing = LANGS.filter((l) => typeof text[l] !== 'string' || !text[l]);
    if (missing.length) fail(`${where} lacks ${missing.join(',')}`);
    for (const l of LANGS) if (/\u2014| \u2013 /.test(text[l])) fail(`${where}.${l} has a dash`);
    return Object.fromEntries(LANGS.map((l) => [l, text[l]]));
  };
  const proxyAction = (id) => {
    const card = (app.flow.actions || []).find((c) => c.id === id);
    if (!card) fail(`proxy card ${id} not found among the actions in app.json`);
    return card;
  };
  const argOf = (card, name) => {
    const arg = (card.args || []).find((a) => a.name === name);
    if (!arg) fail(`${card.id} has no argument "${name}"`);
    return clone(arg);
  };
  const proxyLevel = proxyAction('aquaclean_action_set_profile_level');
  const proxySwitch = proxyAction('aquaclean_action_set_profile_switch');
  // The six profiles as the source names them, and the base settings as the proxy does.
  const profileArg = argOf(profileSource, 'profile');
  if (profileArg.values.map((v) => v.id).join() !== PROFILES.join()) fail('the source profile argument does not list profiles 1 to 6');
  const baseProfile = argOf(proxyLevel, 'profile').values.find((v) => v.id === '0');
  if (!baseProfile) fail('the proxy card has no "base settings" profile');
  for (const value of [baseProfile, ...profileArg.values]) ownText(value.label, `profile label ${value.id}`);
  const storedProfileArg = { name: 'profile', type: 'dropdown', values: [clone(baseProfile), ...clone(profileArg.values)] };

  const storedLabel = (setting) => {
    if (STORED_LABELS[setting.id]) return ownText(STORED_LABELS[setting.id], `label of ${setting.id}`);
    const borrowed = STORED_LABEL_FROM_PROXY[setting.id];
    if (borrowed) {
      const value = argOf(proxySwitch, 'setting').values.find((v) => v.id === borrowed[0]);
      if (!value) fail(`the proxy card has no setting ${borrowed[0]}`);
      return ownText({ ...value.label, ...(borrowed[1] ? { en: borrowed[1] } : {}) }, `label of ${setting.id}`);
    }
    const title = (app.capabilities[setting.session] || {}).title;
    if (!title) fail(`${setting.id}: capability ${setting.session} has no title; run tools/gen-app-json.js first`);
    return ownText(title, `label of ${setting.id} (title of ${setting.session})`);
  };
  // The setting argument of a kind, and for the map { settings: { id: { profile: cap } },
  // labels: { id: label } }.
  const storedOf = (kind) => {
    const list = STORED_SETTINGS.filter((setting) => setting.kind === kind);
    const settings = {};
    const labels = {};
    for (const setting of list) {
      labels[setting.id] = storedLabel(setting);
      settings[setting.id] = {};
      for (const p of setting.profiles) {
        const cap = storedCap(setting.id, p);
        const spec = SPECS.find((x) => x.cap === cap);
        if (!spec || !spec.stored) fail(`${cap} is not a stored-setting spec`);
        groupKnown(spec);
        settings[setting.id][String(p)] = cap;
        covered.add(cap);
      }
    }
    const arg = { name: 'setting', type: 'dropdown', values: list.map((setting) => ({ id: setting.id, label: labels[setting.id] })) };
    return { arg, extra: { settings, labels } };
  };
  const levels = storedOf('number');
  const switches = storedOf('switch');
  const valueArg = argOf(proxyLevel, 'value');

  addCard({
    ...clone(proxyLevel), args: [levels.arg, valueArg, storedProfileArg], hint: ownText(STORED_TEXT.levelHint, 'set_profile_level hint'),
  }, 'set_profile_level', 'stored_set', {}, null, levels.extra);
  addCard({
    ...clone(proxySwitch), args: [switches.arg, argOf(proxySwitch, 'state'), storedProfileArg],
  }, 'set_profile_switch', 'stored_switch', {}, null, switches.extra);
  addCard({
    title: ownText(STORED_TEXT.aboveTitle, 'profile_level_above title'),
    titleFormatted: ownText(STORED_TEXT.aboveFormatted, 'profile_level_above titleFormatted'),
    hint: ownText(STORED_TEXT.readHint, 'profile_level_above hint'),
    args: [levels.arg, storedProfileArg, valueArg],
  }, 'profile_level_above', 'stored_above', {}, null, levels.extra);
  addCard({
    title: ownText(STORED_TEXT.isOnTitle, 'profile_switch_is_on title'),
    titleFormatted: ownText(STORED_TEXT.isOnFormatted, 'profile_switch_is_on titleFormatted'),
    hint: ownText(STORED_TEXT.readHint, 'profile_switch_is_on hint'),
    args: [switches.arg, storedProfileArg],
  }, 'profile_switch_is_on', 'stored_is_on', {}, null, switches.extra);

  const profilesOf = (suffix) => {
    const profiles = {};
    for (const p of PROFILES) {
      const spec = SPECS.find((x) => x.cap === `aqc_profile_${p}_${suffix}`);
      if (!spec) fail(`no spec aqc_profile_${p}_${suffix}`);
      groupKnown(spec);
      profiles[String(p)] = spec.cap;
      covered.add(spec.cap);
    }
    return profiles;
  };
  addCard({
    title: ownText(LINK_DEVICE.title, 'link_device title'),
    titleFormatted: ownText(LINK_DEVICE.titleFormatted, 'link_device titleFormatted'),
    hint: ownText(LINK_DEVICE.hint, 'link_device hint'),
    args: [
      profileArg,
      { name: 'kind', type: 'dropdown', values: LINK_DEVICE.kinds.map((k) => ({ id: k.id, label: ownText(k.label, `link_device kind ${k.id}`) })) },
    ],
  }, 'link_device', 'enroll', { profiles: profilesOf('capture') }, null);
  addCard({
    title: ownText(LINK_DEVICE.linkedTitle, 'profile_linked title'),
    titleFormatted: ownText(LINK_DEVICE.linkedFormatted, 'profile_linked titleFormatted'),
    hint: ownText(LINK_DEVICE.linkedHint, 'profile_linked hint'),
    args: [profileArg],
  }, 'profile_linked', 'is_on', { profiles: profilesOf('linked') }, null);

  // 3. Checks before writing.
  for (const cardId of [...Object.keys(PROFILE_CARD_TITLES), ...Object.entries(ITEM_TITLES)
    .flatMap(([item, kinds]) => Object.keys(kinds).map((kind) => `${item}_${kind}`))]) {
    if (!usedTitles.has(cardId) && !SKIP_CARDS.has(cardId)) fail(`tools/bridge-flow-texts.js words a card the source does not have: ${cardId}`);
  }
  // Two cards of one kind must not look the same in the card picker, in any language:
  // "Toggle Dryer" beside "Toggle dryer" were two different actions.
  for (const section of Object.keys(out)) {
    for (const l of LANGS) {
      const seen = new Map();
      for (const c of out[section]) {
        const key = String((c.title || {})[l] || '').trim().toLowerCase().replace(/\s+/g, ' ');
        if (seen.has(key)) fail(`two ${section} have the same title in ${l}: ${seen.get(key)} and ${c.id} ("${c.title[l]}")`);
        seen.set(key, c.id);
      }
    }
  }
  const ids = new Set();
  for (const section of Object.keys(out)) {
    for (const c of out[section]) {
      if (ids.has(c.id)) fail(`duplicate card id ${c.id}`);
      ids.add(c.id);
      for (const field of ['title', 'titleFormatted']) {
        if (!c[field]) continue;
        const missing = LANGS.filter((l) => typeof c[field][l] !== 'string' || !c[field][l]);
        if (missing.length) fail(`${c.id}.${field} lacks ${missing.join(',')}`);
        for (const l of LANGS) {
          if (/!\{(?!\{)/.test(c[field][l])) fail(`${c.id}.${field}.${l} has a single-brace inversion`);
          if (c[field][l].includes('\u2014')) fail(`${c.id}.${field}.${l} has an em-dash`);
          if (/[()\uff08\uff09]/.test(c[field][l])) fail(`${c.id}.${field}.${l} has parentheses, which Flow titles may not: "${c[field][l]}"`);
        }
      }
      const named = (c.args || []).filter((a) => a.type !== 'device').map((a) => a.name);
      if (named.length && !c.titleFormatted) fail(`${c.id} has arguments but no titleFormatted`);
      for (const name of named) {
        for (const l of LANGS) {
          if (!c.titleFormatted[l].includes(`[[${name}]]`)) fail(`${c.id}.titleFormatted.${l} lacks [[${name}]]`);
        }
      }
    }
  }
  for (const section of Object.keys(out)) {
    for (const c of app.flow[section] || []) {
      if (!c.id.startsWith(PREFIX) && ids.has(c.id)) fail(`id clash with existing card ${c.id}`);
    }
  }
  const uncovered = SPECS.filter((s) => !DERIVED_KINDS.has(s.kind) && !s.system && !s.noCards && !covered.has(s.cap)).map((s) => s.cap);
  if (uncovered.length) fail(`capabilities without cards: ${uncovered.join(', ')}`);

  // 4. Write: replace only our own cards.
  for (const section of Object.keys(out)) {
    app.flow[section] = [...(app.flow[section] || []).filter((c) => !c.id.startsWith(PREFIX)), ...out[section]];
  }
  fs.writeFileSync(APP_JSON, `${JSON.stringify(app, null, 2)}\n`);
  fs.writeFileSync(MAP_JSON, `${JSON.stringify(map, null, 2)}\n`);

  console.log(`Wrote ${out.triggers.length} triggers, ${out.conditions.length} conditions, ${out.actions.length} actions`
    + ` for ${covered.size} capabilities`);
  console.log(`Skipped ${skippedItems.length} source entities that are not capabilities of this app:`);
  console.log(`  ${skippedItems.join(', ')}`);
}

main();
