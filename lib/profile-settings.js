'use strict';

// What a user profile of the toilet stores, in the order of the page "Users and profiles",
// with the label of each in Homey's languages.

const STORED_SETTINGS = Object.freeze([
  {
    id: 'spray_intensity', kind: 'number', min: 1, max: 5,
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_spray_intensity',
    labels: {
      en: 'Spray intensity',
      no: 'Strålestyrke analdusj',
      nl: 'Sprayintensiteit',
      de: 'Strahlintensität',
      fr: 'Intensité du jet',
      it: 'Intensità getto',
      es: 'Intensidad del chorro',
      pl: 'Intensywność natrysku',
      da: 'Sprayintensitet',
      sv: 'Sprayintensitet',
      ru: 'Интенсивность струи',
      ko: '분사 세기',
      ar: 'شدة الرش'
    }
  },
  {
    id: 'spray_arm_position', kind: 'number', min: 1, max: 5,
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_spray_arm_position',
    labels: {
      en: 'Spray arm position',
      no: 'Dusjarmposisjon analdusj',
      nl: 'Positie sprayarm',
      de: 'Position des Spülarms',
      fr: 'Position du bras de jet',
      it: 'Posizione braccio getto',
      es: 'Posición del brazo del chorro',
      pl: 'Pozycja ramienia natrysku',
      da: 'Sprayarmens position',
      sv: 'Sprayarmens position',
      ru: 'Положение штанги струи',
      ko: '분사 노즐 위치',
      ar: 'موضع ذراع الرش'
    }
  },
  {
    id: 'lady_spray_intensity', kind: 'number', min: 1, max: 5,
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_lady_spray_intensity',
    labels: {
      en: 'Lady spray intensity',
      no: 'Strålestyrke ladydusj',
      nl: 'Sprayintensiteit lady',
      de: 'Lady-Strahlintensität',
      fr: 'Intensité du jet féminin',
      it: 'Intensità getto lady',
      es: 'Intensidad del chorro femenino',
      pl: 'Intensywność natrysku damskiego',
      da: 'Lady-sprayintensitet',
      sv: 'Damsprayens intensitet',
      ru: 'Интенсивность струи для женщин',
      ko: '여성 분사 세기',
      ar: 'شدة رش السيدات'
    }
  },
  {
    id: 'lady_spray_arm_position', kind: 'number', min: 1, max: 5,
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_lady_spray_arm_position',
    labels: {
      en: 'Lady spray arm position',
      no: 'Dusjarmposisjon ladydusj',
      nl: 'Positie sprayarm lady',
      de: 'Position des Lady-Spülarms',
      fr: 'Position du bras de jet féminin',
      it: 'Posizione braccio getto lady',
      es: 'Posición del brazo del chorro femenino',
      pl: 'Pozycja ramienia natrysku damskiego',
      da: 'Lady-sprayarmens position',
      sv: 'Damsprayarmens position',
      ru: 'Положение штанги струи для женщин',
      ko: '여성 분사 노즐 위치',
      ar: 'موضع ذراع رش السيدات'
    }
  },
  {
    id: 'water_temperature', kind: 'number', min: 0, max: 5,
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_water_temperature',
    labels: {
      en: 'Water temperature',
      no: 'Vanntemperatur',
      nl: 'Watertemperatuur',
      de: 'Wassertemperatur',
      fr: 'Température de l\'eau',
      it: 'Temperatura dell\'acqua',
      es: 'Temperatura del agua',
      pl: 'Temperatura wody',
      da: 'Vandtemperatur',
      sv: 'Vattentemperatur',
      ru: 'Температура воды',
      ko: '물 온도',
      ar: 'درجة حرارة الماء'
    }
  },
  {
    id: 'seat_heating', kind: 'number', min: 0, max: 5,
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_seat_heating',
    labels: {
      en: 'Seat temperature',
      no: 'Setetemperatur',
      nl: 'Zittemperatuur',
      de: 'Sitztemperatur',
      fr: 'Température du siège',
      it: 'Temperatura sedile',
      es: 'Temperatura del asiento',
      pl: 'Temperatura deski',
      da: 'Sædetemperatur',
      sv: 'Sitstemperatur',
      ru: 'Температура сиденья',
      ko: '좌석 온도',
      ar: 'درجة حرارة المقعد'
    }
  },
  {
    id: 'dryer_temperature', kind: 'number', min: 0, max: 5,
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_dryer_temperature',
    labels: {
      en: 'Dryer temperature',
      no: 'Tørkertemperatur',
      nl: 'Drogertemperatuur',
      de: 'Trocknertemperatur',
      fr: 'Température du sèche-air',
      it: 'Temperatura asciugatore',
      es: 'Temperatura del secador',
      pl: 'Temperatura suszarki',
      da: 'Tørrertemperatur',
      sv: 'Torktemperatur',
      ru: 'Температура сушки',
      ko: '건조기 온도',
      ar: 'درجة حرارة المجفف'
    }
  },
  {
    id: 'dryer_intensity', kind: 'number', min: 1, max: 5,
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_dryer_intensity',
    labels: {
      en: 'Dryer intensity',
      no: 'Tørkerluftstyrke',
      nl: 'Drogerintensiteit',
      de: 'Trocknerintensität',
      fr: 'Intensité du sèche-air',
      it: 'Intensità asciugatore',
      es: 'Intensidad del secador',
      pl: 'Intensywność suszarki',
      da: 'Tørrerintensitet',
      sv: 'Torkintensitet',
      ru: 'Интенсивность сушки',
      ko: '건조기 세기',
      ar: 'شدة المجفف'
    }
  },
  {
    id: 'oscillating_spray', kind: 'switch',
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_oscillation',
    labels: {
      en: 'Oscillating anal shower',
      no: 'Oscillerende analdusj',
      nl: 'Oscillerende anale douche',
      de: 'Oszillierende Analdusche',
      fr: 'Douchette anale oscillante',
      it: 'Doccetta anale oscillante',
      es: 'Ducha anal oscilante',
      pl: 'Prysznic analny oscylacyjny',
      da: 'Oscillerende analdouche',
      sv: 'Oscillerande analdusch',
      ru: 'Колебание душа для анальной зоны',
      ko: '항문 세정 진동',
      ar: 'تذبذب الدش الشرجي'
    }
  },
  {
    // Kept by the app, not by the toilet (drivers/mera_comfort/device.js).
    id: 'lady_oscillating_spray', kind: 'switch',
    labels: {
      en: 'Oscillating Lady shower',
      no: 'Oscillerende ladydusj',
      nl: 'Oscillerende ladydouche',
      de: 'Oszillierende Ladydusche',
      fr: 'Douchette féminine oscillante',
      it: 'Doccetta lady oscillante',
      es: 'Ducha femenina oscilante',
      pl: 'Prysznic damski oscylacyjny',
      da: 'Oscillerende ladydouche',
      sv: 'Oscillerande damdusch',
      ru: 'Колебание душа для женщин',
      ko: '여성 세정 진동',
      ar: 'تذبذب دش السيدات'
    }
  },
  {
    id: 'dryer', kind: 'switch',
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_dryer',
    labels: {
      en: 'Dryer',
      no: 'Tørker',
      nl: 'Droger',
      de: 'Trockner',
      fr: 'Sèche-air',
      it: 'Asciugatore',
      es: 'Secador',
      pl: 'Suszarka',
      da: 'Tørrer',
      sv: 'Tork',
      ru: 'Сушка',
      ko: '건조기',
      ar: 'المجفف'
    }
  },
  {
    id: 'odor_extraction', kind: 'switch',
    profiles: [0, 1, 2, 3, 4, 5, 6], session: 'aqc_odor',
    labels: {
      en: 'Odor extraction',
      no: 'Luktavsug',
      nl: 'Geurafzuiging',
      de: 'Geruchsabsaugung',
      fr: 'Extraction des odeurs',
      it: 'Aspirazione odori',
      es: 'Extracción de olores',
      pl: 'Odciąg zapachów',
      da: 'Lugtudsugning',
      sv: 'Luktutsug',
      ru: 'Удаление запахов',
      ko: '탈취',
      ar: 'شفط الروائح'
    }
  },
  {
    id: 'preflush', kind: 'switch',
    profiles: [0, 1, 2, 3, 4], session: 'aqc_preflush',
    labels: {
      en: 'System flush',
      no: 'Systemskylling',
      nl: 'Systeemspoeling',
      de: 'Systemspülung',
      fr: 'Rinçage du système',
      it: 'Risciacquo sistema',
      es: 'Enjuague del sistema',
      pl: 'Płukanie systemu',
      da: 'Systemskylning',
      sv: 'Systemspolning',
      ru: 'Промывка системы',
      ko: '시스템 세척',
      ar: 'تنظيف النظام'
    }
  }
]);

/** The label of a stored setting in a Homey language. */
function settingLabel(id, language = 'en') {
  const setting = STORED_SETTINGS.find(item => item.id === id);
  return setting ? setting.labels[language] || setting.labels.en : String(id);
}

module.exports = { STORED_SETTINGS, settingLabel };
