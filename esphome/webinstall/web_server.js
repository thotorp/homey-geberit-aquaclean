// The board's own page is drawn by ESPHome's script from the entities alone. This one
// runs next to it, in the browser, and adds what that has no way to do:
//
//   - the page in the language of the browser, or the one picked under the title;
//   - the toilets the board hears, a line each;
//   - rows whose value is an address as a link on their name;
//   - a button that installs a newer firmware. ESPHome's page shows that there is one,
//     but has no button for it.
//
// Entity names are fixed in the firmware, and the Homey app reads some of them, so they
// stay English on the board and are translated here, by their English text.
//
// The value nodes belong to ESPHome's script, which goes on writing to them. So they are
// only read: what is drawn here goes into an element of its own next to them, and the
// original is hidden. Every step is on its own in a try: what fails stays as ESPHome
// drew it.
(() => {
  const LANGUAGES = {
    en: 'English', no: 'Norsk', da: 'Dansk', sv: 'Svenska', nl: 'Nederlands', de: 'Deutsch', fr: 'Français',
    it: 'Italiano', es: 'Español', pl: 'Polski', ru: 'Русский', ko: '한국어', ar: 'العربية',
  };
  // The order of the translations below.
  const ORDER = ['no', 'da', 'sv', 'nl', 'de', 'fr', 'it', 'es', 'pl', 'ru', 'ko', 'ar'];
  const HELP = 'If the saved WiFi network is gone, the board opens its own network, AquaClean Proxy Setup, after 3 minutes. '
    + 'Connect to it with a phone and choose a new network. If no page opens by itself, go to http://192.168.4.1/wifi';

  const TEXTS = {
    // Headings
    'Status': ['Status', 'Status', 'Status', 'Status', 'Status', 'État', 'Stato', 'Estado', 'Stan', 'Состояние', '상태', 'الحالة'],
    'Toilets': ['Toaletter', 'Toiletter', 'Toaletter', 'Toiletten', 'WCs', 'WC', 'WC', 'Inodoros', 'Toalety', 'Унитазы', '변기', 'المراحيض'],
    'Firmware': ['Firmware', 'Firmware', 'Firmware', 'Firmware', 'Firmware', 'Firmware', 'Firmware', 'Firmware', 'Firmware', 'Прошивка', '펌웨어', 'البرنامج الثابت'],
    'Controls': ['Styring', 'Styring', 'Styrning', 'Bediening', 'Steuerung', 'Commandes', 'Comandi', 'Controles', 'Sterowanie', 'Управление', '제어', 'التحكم'],
    'Memory': ['Minne', 'Hukommelse', 'Minne', 'Geheugen', 'Speicher', 'Mémoire', 'Memoria', 'Memoria', 'Pamięć', 'Память', '메모리', 'الذاكرة'],
    'Change WiFi network': ['Bytt Wi-Fi-nett', 'Skift Wi-Fi-netværk', 'Byt Wi-Fi-nätverk', 'Ander wifinetwerk kiezen', 'WLAN wechseln', 'Changer de réseau Wi-Fi', 'Cambiare rete Wi-Fi', 'Cambiar de red wifi', 'Zmiana sieci Wi-Fi', 'Смена сети Wi-Fi', 'Wi-Fi 네트워크 변경', 'تغيير شبكة Wi-Fi'],
    'Links': ['Lenker', 'Links', 'Länkar', 'Links', 'Links', 'Liens', 'Link', 'Enlaces', 'Linki', 'Ссылки', '링크', 'روابط'],
    'Factory reset: also erases the WiFi': ['Fabrikktilbakestilling: sletter også Wi-Fi', 'Fabriksnulstilling: sletter også Wi-Fi', 'Fabriksåterställning: raderar även Wi-Fi', 'Fabrieksreset: wist ook de wifi', 'Werksreset: löscht auch das WLAN', 'Réinitialisation d\'usine : efface aussi le Wi-Fi', 'Ripristino di fabbrica: cancella anche il Wi-Fi', 'Restablecimiento de fábrica: también borra el wifi', 'Reset fabryczny: usuwa też Wi-Fi', 'Сброс к заводским настройкам: стирает и Wi-Fi', '공장 초기화: Wi-Fi도 지워집니다', 'إعادة ضبط المصنع: تمحو Wi-Fi أيضًا'],
    // ESPHome's own words
    'OTA Update': ['Oppdater fra fil', 'Opdater fra fil', 'Uppdatera från fil', 'Bijwerken vanuit bestand', 'Aus Datei aktualisieren', 'Mise à jour par fichier', 'Aggiorna da file', 'Actualizar con un archivo', 'Aktualizacja z pliku', 'Обновление из файла', '파일로 업데이트', 'التحديث من ملف'],
    'Update': ['Oppdater', 'Opdater', 'Uppdatera', 'Bijwerken', 'Aktualisieren', 'Mettre à jour', 'Aggiorna', 'Actualizar', 'Aktualizuj', 'Обновить', '업데이트', 'تحديث'],
    'PRESS': ['TRYKK', 'TRYK', 'TRYCK', 'DRUK', 'DRÜCKEN', 'APPUYER', 'PREMI', 'PULSAR', 'NACIŚNIJ', 'НАЖАТЬ', '누르기', 'اضغط'],
    'Debug Log': ['Logg', 'Log', 'Logg', 'Logboek', 'Protokoll', 'Journal', 'Registro', 'Registro', 'Dziennik', 'Журнал', '로그', 'السجل'],
    'Time': ['Tid', 'Tid', 'Tid', 'Tijd', 'Zeit', 'Heure', 'Ora', 'Hora', 'Czas', 'Время', '시간', 'الوقت'],
    'Level': ['Nivå', 'Niveau', 'Nivå', 'Niveau', 'Stufe', 'Niveau', 'Livello', 'Nivel', 'Poziom', 'Уровень', '수준', 'المستوى'],
    'Tag': ['Kilde', 'Kilde', 'Källa', 'Bron', 'Quelle', 'Source', 'Origine', 'Origen', 'Źródło', 'Источник', '출처', 'المصدر'],
    'Message': ['Melding', 'Besked', 'Meddelande', 'Bericht', 'Meldung', 'Message', 'Messaggio', 'Mensaje', 'Komunikat', 'Сообщение', '메시지', 'الرسالة'],
    // Entities
    'Homey Connected': ['Homey er tilkoblet', 'Homey er forbundet', 'Homey är ansluten', 'Homey verbonden', 'Homey verbunden', 'Homey connecté', 'Homey connesso', 'Homey conectado', 'Homey połączony', 'Homey подключён', 'Homey 연결됨', 'Homey متصل'],
    'Proxy WiFi Signal': ['Wi-Fi-signal', 'Wi-Fi-signal', 'Wi-Fi-signal', 'Wifisignaal', 'WLAN-Signal', 'Signal Wi-Fi', 'Segnale Wi-Fi', 'Señal wifi', 'Sygnał Wi-Fi', 'Сигнал Wi-Fi', 'Wi-Fi 신호', 'إشارة Wi-Fi'],
    'Proxy WiFi Network': ['Wi-Fi-nett', 'Wi-Fi-netværk', 'Wi-Fi-nätverk', 'Wifinetwerk', 'WLAN-Netz', 'Réseau Wi-Fi', 'Rete Wi-Fi', 'Red wifi', 'Sieć Wi-Fi', 'Сеть Wi-Fi', 'Wi-Fi 네트워크', 'شبكة Wi-Fi'],
    'Proxy IP Address': ['IP-adresse', 'IP-adresse', 'IP-adress', 'IP-adres', 'IP-Adresse', 'Adresse IP', 'Indirizzo IP', 'Dirección IP', 'Adres IP', 'IP-адрес', 'IP 주소', 'عنوان IP'],
    'Proxy Chip Temperature': ['Chiptemperatur', 'Chiptemperatur', 'Chiptemperatur', 'Chiptemperatuur', 'Chiptemperatur', 'Température de la puce', 'Temperatura del chip', 'Temperatura del chip', 'Temperatura układu', 'Температура чипа', '칩 온도', 'حرارة الشريحة'],
    'Proxy Reset Reason': ['Årsak til siste omstart', 'Årsag til seneste genstart', 'Orsak till senaste omstart', 'Reden van laatste herstart', 'Grund des letzten Neustarts', 'Cause du dernier redémarrage', 'Motivo dell\'ultimo riavvio', 'Causa del último reinicio', 'Przyczyna ostatniego restartu', 'Причина последнего перезапуска', '마지막 재시작 원인', 'سبب آخر إعادة تشغيل'],
    'Proxy Running For': ['Har kjørt i', 'Har kørt i', 'Har varit igång i', 'Draait al', 'Läuft seit', 'En marche depuis', 'Acceso da', 'En marcha desde hace', 'Działa od', 'Работает', '작동 시간', 'يعمل منذ'],
    'Proxy Uptime': ['Oppetid i sekunder', 'Oppetid i sekunder', 'Drifttid i sekunder', 'Looptijd in seconden', 'Laufzeit in Sekunden', 'Durée de marche en secondes', 'Tempo di attività in secondi', 'Tiempo en marcha en segundos', 'Czas pracy w sekundach', 'Время работы в секундах', '작동 시간(초)', 'مدة التشغيل بالثواني'],
    'Proxy Toilets': ['Toaletter kortet hører', 'Toiletter, kortet hører', 'Toaletter som kortet hör', 'Toiletten die het bordje hoort', 'WCs, die das Board hört', 'WC captés par la carte', 'WC rilevati dalla scheda', 'Inodoros que detecta la placa', 'Toalety, które słyszy płytka', 'Унитазы, которые слышит плата', '보드가 감지한 변기', 'المراحيض التي تلتقطها اللوحة'],
    'Proxy Firmware Version': ['Firmwareversjon', 'Firmwareversion', 'Firmwareversion', 'Firmwareversie', 'Firmwareversion', 'Version du firmware', 'Versione del firmware', 'Versión del firmware', 'Wersja firmware\'u', 'Версия прошивки', '펌웨어 버전', 'إصدار البرنامج الثابت'],
    'Proxy Firmware': ['Oppdatering', 'Opdatering', 'Uppdatering', 'Update', 'Update', 'Mise à jour', 'Aggiornamento', 'Actualización', 'Aktualizacja', 'Обновление', '업데이트', 'التحديث'],
    'Check for Update': ['Se etter oppdatering', 'Søg efter opdatering', 'Sök efter uppdatering', 'Naar een update zoeken', 'Nach Update suchen', 'Chercher une mise à jour', 'Cerca aggiornamenti', 'Buscar actualización', 'Sprawdź aktualizacje', 'Проверить обновления', '업데이트 확인', 'البحث عن تحديث'],
    'Proxy ESPHome Version': ['ESPHome-versjon', 'ESPHome-version', 'ESPHome-version', 'ESPHome-versie', 'ESPHome-Version', 'Version d\'ESPHome', 'Versione di ESPHome', 'Versión de ESPHome', 'Wersja ESPHome', 'Версия ESPHome', 'ESPHome 버전', 'إصدار ESPHome'],
    'Restart AquaClean Proxy': ['Start proxyen på nytt', 'Genstart proxyen', 'Starta om proxyn', 'Proxy herstarten', 'Proxy neu starten', 'Redémarrer le proxy', 'Riavvia il proxy', 'Reiniciar el proxy', 'Uruchom proxy ponownie', 'Перезапустить прокси', '프록시 재시작', 'إعادة تشغيل الوكيل'],
    'Proxy Maintenance Mode': ['Vedlikeholdsmodus (Bluetooth av)', 'Vedligeholdelsestilstand (Bluetooth fra)', 'Underhållsläge (Bluetooth av)', 'Onderhoudsmodus (bluetooth uit)', 'Wartungsmodus (Bluetooth aus)', 'Mode entretien (Bluetooth coupé)', 'Modalità manutenzione (Bluetooth spento)', 'Modo mantenimiento (Bluetooth apagado)', 'Tryb konserwacji (Bluetooth wyłączony)', 'Режим обслуживания (Bluetooth выключен)', '유지관리 모드(Bluetooth 꺼짐)', 'وضع الصيانة (Bluetooth متوقف)'],
    'Proxy Free Heap': ['Ledig minne', 'Ledig hukommelse', 'Ledigt minne', 'Vrij geheugen', 'Freier Speicher', 'Mémoire libre', 'Memoria libera', 'Memoria libre', 'Wolna pamięć', 'Свободная память', '여유 메모리', 'الذاكرة المتاحة'],
    'Proxy Max Free Block': ['Største ledige blokk', 'Største ledige blok', 'Största lediga block', 'Grootste vrije blok', 'Größter freier Block', 'Plus grand bloc libre', 'Blocco libero più grande', 'Mayor bloque libre', 'Największy wolny blok', 'Наибольший свободный блок', '최대 여유 블록', 'أكبر كتلة متاحة'],
    'Proxy Lowest Free Heap': ['Laveste ledige minne', 'Laveste ledige hukommelse', 'Lägsta lediga minne', 'Laagste vrije geheugen', 'Niedrigster freier Speicher', 'Mémoire libre minimale', 'Memoria libera minima', 'Memoria libre mínima', 'Najmniej wolnej pamięci', 'Минимум свободной памяти', '최저 여유 메모리', 'أقل ذاكرة متاحة'],
    'Clear Bluetooth Cache': ['Tøm Bluetooth-bufferen', 'Ryd Bluetooth-cachen', 'Rensa Bluetooth-cachen', 'Bluetooth-cache wissen', 'Bluetooth-Cache leeren', 'Vider le cache Bluetooth', 'Svuota la cache Bluetooth', 'Vaciar la caché Bluetooth', 'Wyczyść pamięć podręczną Bluetooth', 'Очистить кэш Bluetooth', 'Bluetooth 캐시 지우기', 'مسح ذاكرة Bluetooth المؤقتة'],
    'Proxy WiFi Help': ['Slik gjør du det', 'Sådan gør du', 'Så gör du', 'Zo doe je dat', 'So geht es', 'Comment faire', 'Come fare', 'Cómo se hace', 'Jak to zrobić', 'Как это сделать', '방법', 'طريقة التغيير'],
    'Proxy Firmware Files': ['Firmwarefiler', 'Firmwarefiler', 'Firmwarefiler', 'Firmwarebestanden', 'Firmwaredateien', 'Fichiers du firmware', 'File del firmware', 'Archivos del firmware', 'Pliki firmware\'u', 'Файлы прошивки', '펌웨어 파일', 'ملفات البرنامج الثابت'],
    'Proxy Project Page': ['Prosjektsiden på GitHub', 'Projektsiden på GitHub', 'Projektsidan på GitHub', 'Projectpagina op GitHub', 'Projektseite auf GitHub', 'Page du projet sur GitHub', 'Pagina del progetto su GitHub', 'Página del proyecto en GitHub', 'Strona projektu na GitHubie', 'Страница проекта на GitHub', 'GitHub 프로젝트 페이지', 'صفحة المشروع على GitHub'],
    'Proxy Homey App': ['Homey-appen', 'Homey-appen', 'Homey-appen', 'Homey-app', 'Homey-App', 'Application Homey', 'App per Homey', 'App de Homey', 'Aplikacja Homey', 'Приложение для Homey', 'Homey 앱', 'تطبيق Homey'],
    'Proxy Homey App (test version)': ['Homey-appen (testversjon)', 'Homey-appen (testversion)', 'Homey-appen (testversion)', 'Homey-app (testversie)', 'Homey-App (Testversion)', 'Application Homey (version de test)', 'App per Homey (versione di prova)', 'App de Homey (versión de prueba)', 'Aplikacja Homey (wersja testowa)', 'Приложение для Homey (тестовая версия)', 'Homey 앱(테스트 버전)', 'تطبيق Homey (نسخة تجريبية)'],
    // Values
    'NO UPDATE': ['Ingen oppdatering', 'Ingen opdatering', 'Ingen uppdatering', 'Geen update', 'Kein Update', 'Aucune mise à jour', 'Nessun aggiornamento', 'Sin actualizaciones', 'Brak aktualizacji', 'Обновлений нет', '업데이트 없음', 'لا يوجد تحديث'],
    'UPDATE AVAILABLE': ['Ny versjon finnes', 'Ny version findes', 'Ny version finns', 'Nieuwe versie beschikbaar', 'Neue Version verfügbar', 'Nouvelle version disponible', 'Nuova versione disponibile', 'Nueva versión disponible', 'Dostępna nowa wersja', 'Есть новая версия', '새 버전 있음', 'يتوفر إصدار جديد'],
    'INSTALLING': ['Installerer', 'Installerer', 'Installerar', 'Bezig met installeren', 'Wird installiert', 'Installation en cours', 'Installazione in corso', 'Instalando', 'Trwa instalacja', 'Устанавливается', '설치 중', 'جارٍ التثبيت'],
    'UNKNOWN': ['Ikke sjekket', 'Ikke tjekket', 'Inte kontrollerat', 'Niet gecontroleerd', 'Nicht geprüft', 'Non vérifié', 'Non controllato', 'Sin comprobar', 'Nie sprawdzono', 'Не проверялось', '확인 안 함', 'لم يتم التحقق'],
    'No toilet heard yet': ['Hører ingen toaletter ennå', 'Hører ingen toiletter endnu', 'Hör inga toaletter än', 'Nog geen toilet gehoord', 'Noch kein WC gehört', 'Aucun WC capté pour l\'instant', 'Ancora nessun WC rilevato', 'Aún no se detecta ningún inodoro', 'Na razie nie słychać toalety', 'Унитазов пока не слышно', '아직 감지된 변기가 없습니다', 'لم يُلتقط أي مرحاض بعد'],
    [HELP]: [
      'Er det lagrede Wi-Fi-nettet borte, åpner kortet sitt eget nett, AquaClean Proxy Setup, etter 3 minutter. Koble til det med en telefon og velg et nytt nett. Åpnes ingen side av seg selv, gå til http://192.168.4.1/wifi',
      'Er det gemte Wi-Fi-netværk væk, åbner kortet sit eget netværk, AquaClean Proxy Setup, efter 3 minutter. Opret forbindelse til det med en telefon, og vælg et nyt netværk. Hvis der ikke åbner en side af sig selv, så gå til http://192.168.4.1/wifi',
      'Om det sparade Wi-Fi-nätverket är borta öppnar kortet ett eget nätverk, AquaClean Proxy Setup, efter 3 minuter. Anslut till det med en telefon och välj ett nytt nätverk. Om ingen sida öppnas av sig själv, gå till http://192.168.4.1/wifi',
      'Is het opgeslagen wifinetwerk weg, dan opent het bordje na 3 minuten een eigen netwerk: AquaClean Proxy Setup. Maak er met een telefoon verbinding mee en kies een nieuw netwerk. Opent er niet vanzelf een pagina, ga dan naar http://192.168.4.1/wifi',
      'Ist das gespeicherte WLAN weg, öffnet das Board nach 3 Minuten ein eigenes Netz: AquaClean Proxy Setup. Verbinde dich mit einem Handy damit und wähle ein neues Netz. Öffnet sich keine Seite von selbst, gehe zu http://192.168.4.1/wifi',
      'Si le réseau Wi-Fi enregistré n\'est plus là, la carte ouvre son propre réseau, AquaClean Proxy Setup, au bout de 3 minutes. Connectez-vous-y avec un téléphone et choisissez un nouveau réseau. Si aucune page ne s\'ouvre d\'elle-même, allez à http://192.168.4.1/wifi',
      'Se la rete Wi-Fi salvata non c\'è più, dopo 3 minuti la scheda apre una rete propria, AquaClean Proxy Setup. Collegati a questa rete con un telefono e scegli una nuova rete. Se non si apre da sola nessuna pagina, vai a http://192.168.4.1/wifi',
      'Si la red wifi guardada ya no está, la placa abre su propia red, AquaClean Proxy Setup, al cabo de 3 minutos. Conéctate a ella con un teléfono y elige una red nueva. Si no se abre ninguna página por sí sola, ve a http://192.168.4.1/wifi',
      'Jeśli zapisana sieć Wi-Fi zniknęła, płytka po 3 minutach otwiera własną sieć AquaClean Proxy Setup. Połącz się z nią telefonem i wybierz nową sieć. Jeśli żadna strona nie otworzy się sama, przejdź do http://192.168.4.1/wifi',
      'Если сохранённая сеть Wi-Fi пропала, через 3 минуты плата открывает собственную сеть AquaClean Proxy Setup. Подключитесь к ней с телефона и выберите новую сеть. Если страница не откроется сама, перейдите по адресу http://192.168.4.1/wifi',
      '저장된 Wi-Fi 네트워크가 없어지면 3분 뒤 보드가 자체 네트워크 AquaClean Proxy Setup을 엽니다. 휴대전화로 연결해 새 네트워크를 선택하세요. 페이지가 저절로 열리지 않으면 다음 주소를 여세요: http://192.168.4.1/wifi',
      'إذا اختفت شبكة Wi-Fi المحفوظة، تفتح اللوحة شبكتها الخاصة AquaClean Proxy Setup بعد 3 دقائق. اتصل بها من هاتف واختر شبكة جديدة. إذا لم تُفتح صفحة من تلقاء نفسها، فافتح http://192.168.4.1/wifi',
    ],
    // Why the board last restarted, see drawReason
    'power-on event': ['Strømmen ble slått på', 'Strømmen blev slået til', 'Strömmen slogs på', 'Stroom ingeschakeld', 'Strom eingeschaltet', 'Mise sous tension', 'Accensione dell\'alimentazione', 'Se conectó la corriente', 'Włączenie zasilania', 'Включение питания', '전원 켜짐', 'تشغيل الطاقة'],
    'external pin': ['Reset-knappen på kortet', 'Reset-knappen på kortet', 'Reset-knappen på kortet', 'Resetknop op het bordje', 'Reset-Taste am Board', 'Bouton de réinitialisation de la carte', 'Pulsante di reset sulla scheda', 'Botón de reinicio de la placa', 'Przycisk resetowania na płytce', 'Кнопка сброса на плате', '보드의 리셋 버튼', 'زر إعادة الضبط على اللوحة'],
    'brownout': ['For lav spenning, sjekk strømforsyningen', 'For lav spænding, tjek strømforsyningen', 'För låg spänning, kontrollera strömförsörjningen', 'Te lage spanning, controleer de voeding', 'Zu niedrige Spannung, Netzteil prüfen', 'Tension trop basse, vérifiez l\'alimentation', 'Tensione troppo bassa, controlla l\'alimentatore', 'Tensión demasiado baja, revisa la alimentación', 'Zbyt niskie napięcie, sprawdź zasilacz', 'Слишком низкое напряжение, проверьте блок питания', '전압이 너무 낮음, 전원 어댑터를 확인하세요', 'الجهد منخفض جدًا، تحقق من مصدر الطاقة'],
    'exception/panic': ['Programfeil', 'Programfejl', 'Programfel', 'Programmafout', 'Programmfehler', 'Erreur du programme', 'Errore del programma', 'Error del programa', 'Błąd programu', 'Ошибка программы', '프로그램 오류', 'خطأ في البرنامج'],
    'watchdog': ['Hang, og startet på nytt', 'Hang, og startede igen', 'Hängde sig och startade om', 'Liep vast en is opnieuw gestart', 'Hing und wurde neu gestartet', 'Blocage, puis redémarrage', 'Si è bloccata e si è riavviata', 'Se bloqueó y se reinició', 'Zawieszenie i ponowne uruchomienie', 'Зависание и перезапуск', '멈춰서 다시 시작됨', 'توقفت عن الاستجابة ثم أُعيد تشغيلها'],
    'software via esp_restart': ['Startet seg selv på nytt', 'Genstartede sig selv', 'Startade om sig själv', 'Heeft zichzelf opnieuw gestart', 'Hat sich selbst neu gestartet', 'A redémarré d\'elle-même', 'Si è riavviata da sola', 'Se reinició sola', 'Uruchomiła się ponownie sama', 'Перезапустилась сама', '스스로 다시 시작함', 'أعادت تشغيل نفسها'],
    'USB peripheral': ['Omstart over USB', 'Genstart over USB', 'Omstart via USB', 'Herstart via USB', 'Neustart über USB', 'Redémarrage par USB', 'Riavvio tramite USB', 'Reinicio por USB', 'Ponowne uruchomienie przez USB', 'Перезапуск по USB', 'USB로 다시 시작됨', 'إعادة تشغيل عبر USB'],
    'New firmware installed': ['Ny firmware ble installert', 'Ny firmware blev installeret', 'Ny firmware installerades', 'Nieuwe firmware geïnstalleerd', 'Neue Firmware installiert', 'Nouveau firmware installé', 'Nuovo firmware installato', 'Nuevo firmware instalado', 'Zainstalowano nowy firmware', 'Установлена новая прошивка', '새 펌웨어 설치됨', 'تم تثبيت برنامج ثابت جديد'],
    'Reboot request from {x}': ['Omstart fra {x}', 'Genstart fra {x}', 'Omstart från {x}', 'Herstart door {x}', 'Neustart durch {x}', 'Redémarrage demandé par {x}', 'Riavvio richiesto da {x}', 'Reinicio pedido por {x}', 'Ponowne uruchomienie przez {x}', 'Перезапуск по запросу {x}', '{x}에서 다시 시작 요청', 'إعادة تشغيل بطلب من {x}'],
    // Written here only
    'connected now': ['tilkoblet nå', 'forbundet nu', 'ansluten nu', 'nu verbonden', 'jetzt verbunden', 'connecté en ce moment', 'connesso ora', 'conectado ahora', 'teraz połączona', 'подключён сейчас', '지금 연결됨', 'متصل الآن'],
    '{t} ago': ['for {t} siden', 'for {t} siden', 'för {t} sedan', '{t} geleden', 'vor {t}', 'il y a {t}', '{t} fa', 'hace {t}', '{t} temu', '{t} назад', '{t} 전', 'قبل {t}'],
    'started {t}': ['startet {t}', 'startet {t}', 'startade {t}', '{t} gestart', 'gestartet {t}', 'démarré {t}', 'avviato {t}', 'iniciado {t}', 'uruchomiono {t}', 'запущено {t}', '{t}에 시작됨', 'بدأ التشغيل {t}'],
    'Install': ['Installer', 'Installer', 'Installera', 'Installeren', 'Installieren', 'Installer', 'Installa', 'Instalar', 'Zainstaluj', 'Установить', '설치', 'تثبيت'],
    'Install the new version now? It takes a few minutes. Keep the power on.': [
      'Installere den nye versjonen nå? Det tar noen minutter. La strømmen stå på.',
      'Installere den nye version nu? Det tager et par minutter. Lad strømmen være tilsluttet.',
      'Installera den nya versionen nu? Det tar några minuter. Låt strömmen vara på.',
      'De nieuwe versie nu installeren? Dit duurt een paar minuten. Laat de stroom aan.',
      'Die neue Version jetzt installieren? Das dauert einige Minuten. Lass das Board am Strom.',
      'Installer la nouvelle version maintenant ? Cela prend quelques minutes. Laissez la carte sous tension.',
      'Installare ora la nuova versione? Richiede alcuni minuti. Tieni la scheda alimentata.',
      '¿Instalar ahora la nueva versión? Tarda unos minutos. Mantén la placa con corriente.',
      'Zainstalować teraz nową wersję? To potrwa kilka minut. Nie odłączaj zasilania.',
      'Установить новую версию сейчас? Это займёт несколько минут. Не отключайте питание.',
      '지금 새 버전을 설치할까요? 몇 분 걸립니다. 전원을 계속 켜 두세요.',
      'هل تريد تثبيت الإصدار الجديد الآن؟ يستغرق ذلك بضع دقائق. أبقِ اللوحة موصولة بالكهرباء.',
    ],
  };

  const STORED = 'aquacleanProxyLanguage';
  const chosen = () => {
    try {
      const saved = localStorage.getItem(STORED);
      if (saved && LANGUAGES[saved]) return saved;
    } catch (error) { /* no storage: the language of the browser */ }
    const tag = String(navigator.language || 'en').toLowerCase().split('-')[0];
    const code = tag === 'nb' || tag === 'nn' ? 'no' : tag;
    return LANGUAGES[code] ? code : 'en';
  };

  let language = chosen();
  const say = (english) => {
    const found = Object.prototype.hasOwnProperty.call(TEXTS, english) && TEXTS[english][ORDER.indexOf(language)];
    return found || english;
  };

  // "3" and "hour" as "3 t". The browser knows the units in every language, and the short
  // ones need no grammatical case.
  const amount = (value, unit) => new Intl.NumberFormat(language === 'no' ? 'nb' : language,
    { style: 'unit', unit, unitDisplay: 'short' }).format(value);
  const ago = (text) => say('{t} ago').replace('{t}', text);

  const ENGLISH = 'data-english';
  const DRAWN = 'data-drawn';
  const PICKER = 'data-language-picker';

  // Arabic with "Wi-Fi" in it comes out in the wrong order on a page that runs from the left.
  const direct = (el) => {
    const dir = language === 'ar' ? 'rtl' : '';
    if (el.dir !== dir) {
      el.dir = dir;
      el.style.textAlign = dir && el.tagName === 'DIV' ? 'left' : '';
    }
  };

  // Translates a text that ESPHome writes once and leaves alone.
  const label = (el) => {
    if (!el.hasAttribute(ENGLISH)) el.setAttribute(ENGLISH, el.textContent.trim());
    const english = el.getAttribute(ENGLISH);
    const shown = say(english);
    if (el.textContent.trim() !== shown) el.textContent = shown;
    direct(el);
    return english;
  };

  const own = (parent) => Array.prototype.find.call(parent.children, (child) => child.hasAttribute(DRAWN));

  // Shows what draw() makes of the text of source, in an element next to it. Redrawn when
  // the text or the language changes. draw() returns false to leave the text as it is.
  const redraw = (source, draw, also = '') => {
    const text = source.textContent.trim();
    const key = `${language}\n${text}\n${also}`;
    let mirror = own(source.parentNode);
    if (mirror && mirror.getAttribute(DRAWN) === key) return;
    if (mirror) mirror.remove();
    mirror = document.createElement('div');
    mirror.setAttribute(DRAWN, key);
    const drawn = text !== '' && draw(mirror, text) !== false;
    source.style.display = drawn ? 'none' : '';
    if (drawn) source.after(mirror);
  };

  const part = (parent, text, style) => {
    const el = document.createElement('div');
    el.textContent = text;
    el.dir = language === 'ar' ? 'rtl' : '';
    if (style) el.style.cssText = style;
    parent.append(el);
  };
  // The cell is a row with room between its children, and the hidden one takes none.
  const RIGHT = 'margin-left:auto;text-align:right;';

  const UNITS = { s: 'second', m: 'minute', h: 'hour' };
  // "Geberit AC PRO -74 dBm, 18s ago (F9:A0:...)", see toilets.h.
  const HEARD = /^(.*?)(?: (-?\d+) dBm, (\d+)([smh]) ago|, connected now) \(([0-9A-F:]+)\)$/;
  const drawToilets = (mirror, text) => {
    mirror.style.cssText = RIGHT;
    for (const toilet of text.split(' | ')) {
      const found = HEARD.exec(toilet);
      if (!found) {
        part(mirror, say(toilet));
        continue;
      }
      const [, name, signal, count, unit, address] = found;
      part(mirror, signal ? `${name}\u2003${signal} dBm` : name, 'margin-top:6px');
      const when = signal ? ago(amount(Number(count), UNITS[unit])) : say('connected now');
      part(mirror, `${address} \u00b7 ${when}`, 'opacity:0.65;font-size:0.85em');
    }
    return true;
  };

  const drawValue = (mirror, text) => {
    if (say(text) === text) return false;
    mirror.style.cssText = RIGHT;
    part(mirror, say(text));
    return true;
  };

  // What ESPHome gives as the reason of the last restart. A rare one stays in English.
  const drawReason = (mirror, text) => {
    if (language === 'en') return false;
    const [, asked] = /^Reboot request from (.+)$/.exec(text) || [];
    let shown = say(/watchdog/.test(text) ? 'watchdog' : text);
    if (asked) shown = /\.ota$/.test(asked) ? say('New firmware installed') : say('Reboot request from {x}').replace('{x}', asked);
    if (shown === text) return false;
    mirror.style.cssText = RIGHT;
    part(mirror, shown);
    return true;
  };

  // What the project's page has now, read by the browser: that costs the board no memory.
  const VERSIONS = 'https://thotorp.github.io/homey-geberit-aquaclean/firmware/versions.json';
  let installed = '';
  let published = '';
  const look = () => fetch(VERSIONS, { cache: 'no-cache' })
    .then((answer) => (answer.ok ? answer.json() : null))
    .then((list) => {
      const newest = list && list.versions && list.versions[0];
      if (/^\d+(\.\d+)+$/.test(newest)) published = newest;
      run();
    })
    .catch(() => { /* no internet here: the row shows what the board says */ });
  const isNewer = (a, b) => {
    const [x, y] = [a, b].map((version) => version.split('.').map(Number));
    for (let i = 0; i < Math.max(x.length, y.length); i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  };
  // The board calls any other version than its own an update, an older one too.
  const updateState = (text) => {
    if (text === 'INSTALLING' || !installed || !published) return text;
    return isNewer(published, installed) ? 'UPDATE AVAILABLE' : 'NO UPDATE';
  };

  const press = (path) => fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
    .then((answer) => { if (!answer.ok) throw new Error(`HTTP ${answer.status}`); });
  const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
  let boardSays = '';
  // The board installs only what it has found itself, so it looks first.
  const install = async () => {
    if (boardSays !== 'UPDATE AVAILABLE') {
      await press('/button/Check%20for%20Update/press');
      for (let i = 0; i < 40 && boardSays !== 'UPDATE AVAILABLE'; i += 1) await pause(500);
    }
    await press('/update/Proxy%20Firmware/install');
  };

  // The state of the update, and the button when there is one to install.
  const drawUpdate = (mirror, text) => {
    const state = updateState(text);
    mirror.style.cssText = RIGHT;
    part(mirror, state === 'UPDATE AVAILABLE' && published ? `${say(state)}: ${published}` : say(state));
    if (state !== 'UPDATE AVAILABLE') return true;
    const button = document.createElement('button');
    button.textContent = say('Install');
    button.className = 'abutton';
    button.setAttribute(ENGLISH, 'Install');
    button.style.cssText = 'cursor:pointer;margin:4px 0;';
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!confirm(say('Install the new version now? It takes a few minutes. Keep the power on.'))) return;
      button.disabled = true;
      install().catch(() => { button.disabled = false; });
    });
    mirror.append(button);
    return true;
  };

  // The name as a link, and the address itself away: it is long, and says nothing more.
  const drawLink = (name, source, address) => {
    const key = `${language}\n${address}`;
    if (name.getAttribute(DRAWN) === key) return;
    const anchor = document.createElement('a');
    anchor.href = address;
    anchor.title = address;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.textContent = say(name.getAttribute(ENGLISH));
    name.replaceChildren(anchor);
    direct(name);
    name.setAttribute(DRAWN, key);
    source.style.display = 'none';
  };

  const drawRow = (row) => {
    const [, name, cell] = row.children;
    const source = cell && Array.prototype.find.call(cell.children, (child) => !child.hasAttribute(DRAWN));
    if (!source) return;
    const text = source.textContent.trim();
    if (/^https:\/\/\S+$/.test(text)) {
      if (!name.hasAttribute(ENGLISH)) name.setAttribute(ENGLISH, name.textContent.trim());
      drawLink(name, source, text);
      return;
    }
    const english = label(name);
    if (english === 'Proxy Toilets') redraw(source, drawToilets);
    else if (english === 'Proxy Firmware Version') installed = /^\d+(\.\d+)+$/.test(text) ? text : '';
    else if (english === 'Proxy Firmware') {
      boardSays = text;
      redraw(source, drawUpdate, `${installed} ${published}`);
    }
    else if (english === 'Proxy WiFi Help') redraw(source, drawValue);
    else if (english === 'Proxy Reset Reason') redraw(source, drawReason);
  };

  // "started 1 hour 51 minutes ago" under the title.
  const drawStarted = (mirror, text) => {
    const found = [...text.matchAll(/(\d+) (year|month|week|day|hour|minute|second)s?/g)];
    if (language === 'en' || !/^started .* ago$/.test(text) || !found.length) return false;
    part(mirror, say('started {t}').replace('{t}', ago(found.map(([, count, unit]) => amount(Number(count), unit)).join(' '))));
    return true;
  };

  const drawHeader = (header) => {
    const title = header.querySelector('h1');
    const started = title && title.nextElementSibling;
    if (started && !started.hasAttribute(PICKER) && !started.hasAttribute(DRAWN)) redraw(started, drawStarted);
    if (header.querySelector(`[${PICKER}]`)) return;
    const picker = document.createElement('select');
    picker.setAttribute(PICKER, '');
    picker.setAttribute('aria-label', 'Language');
    picker.style.cssText = 'display:block;margin:10px auto 2px;font-size:12px;padding:3px 8px;border-radius:6px;'
      + 'border:1px solid rgba(128,128,128,0.5);background:Canvas;color:CanvasText;';
    for (const [code, name] of Object.entries(LANGUAGES)) picker.add(new Option(name, code));
    picker.value = language;
    picker.addEventListener('change', () => {
      language = picker.value;
      try { localStorage.setItem(STORED, language); } catch (error) { /* for this visit only */ }
      run();
    });
    header.append(picker);
  };

  const each = (root, selector, action) => {
    for (const el of root.querySelectorAll(selector)) {
      try { action(el); } catch (error) { /* this one stays as ESPHome drew it */ }
    }
  };

  const tidy = (root) => {
    each(root, 'header', drawHeader);
    each(root, '.tab-header, .thead > div, button', label);
    each(root, 'input[type="submit"]', (field) => {
      if (!field.hasAttribute(ENGLISH)) field.setAttribute(ENGLISH, field.value);
      const shown = say(field.getAttribute(ENGLISH));
      if (field.value !== shown) field.value = shown;
    });
    each(root, '.entity-row', drawRow);
    each(root, '*', (el) => {
      if (!el.shadowRoot) return;
      watch(el.shadowRoot);
      tidy(el.shadowRoot);
    });
  };

  // An observer does not see into the shadow roots this page is made of, so each has its
  // own. Bundled: a busy log changes the page many times a second.
  const watched = new WeakSet();
  let waiting = false;
  const watch = (root) => {
    if (watched.has(root)) return;
    watched.add(root);
    new MutationObserver(() => {
      if (waiting) return;
      waiting = true;
      setTimeout(() => { waiting = false; run(); }, 100);
    }).observe(root, { childList: true, characterData: true, subtree: true });
  };

  const run = () => {
    try { tidy(document); } catch (error) { /* the page is as ESPHome drew it */ }
  };

  run();
  watch(document.documentElement);
  // ESPHome's script attaches its first shadow root without a change an observer sees.
  setInterval(run, 2000);
  look();
  setInterval(look, 3600000);
})();
