ACS R0.23.2 — ARDUINO (Windows)

Uruchom START_WINDOWS.bat.

Narzędzia ACS > Arduino: wklej pełną ścieżkę folderu szkicu (folder musi zawierać plik .ino o tej samej nazwie),
wybierz płytkę (FQBN), porównaj propozycję AI z plikiem na dysku, zastosuj zmiany i skompiluj.
Wynik kompilacji (błędy, log, zużycie Flash/RAM i kod pliku) można jednym kliknięciem wstawić do czatu.
Pod blokami kodu w odpowiedziach czatu jest przycisk „→ Arduino”.

Wymagane: arduino-cli. ACS szuka go w PATH oraz w kopii dołączonej do Arduino IDE 2
(%LOCALAPPDATA%\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe).
Inna lokalizacja: ustaw zmienną środowiskową ACS_ARDUINO_CLI na pełną ścieżkę do arduino-cli.exe.
Rdzenie (ESP32, RP2040 itd.) instaluj w Arduino IDE 2 — arduino-cli używa tych samych katalogów danych (Arduino15).

Bezpieczeństwo: zapis tylko po porównaniu i potwierdzeniu; kopia przed nadpisaniem w .acs-backup;
odrzucenie zapisu, gdy plik zmieniono poza ACS; dozwolone pliki .ino .h .hpp .c .cc .cpp w folderze szkicu.
Pętla AI (sekcja w panelu Arduino): opisujesz zadanie, AI pisze kod, ACS zapisuje, kompiluje i odsyła błędy do poprawy.
Tryby: zatwierdzanie każdej zmiany (domyślnie), automatyczny (kopie + przycisk Cofnij) oraz bez kompilacji (jeden przebieg).
Limity: maks. 10 iteracji, 250 000 tokenów, stop przy powtarzających się błędach. Używa klucza i modelu z ustawień ACS.
Bez Arduino IDE: pobierz samodzielny arduino-cli.exe i wrzuć do folderu tools\ obok index.html (albo dodaj do PATH),
potem zainstaluj rdzeń, np.: arduino-cli core install esp32:esp32
Wgrywanie i monitor szeregowy (sekcja „Wgrywanie i monitor szeregowy”):
- „Wgraj na płytkę” = arduino-cli compile --upload; zawsze pyta o potwierdzenie (szkic, płytka, port).
- Port musi być aktualnie widoczny jako szeregowy (COM..) — inaczej backend odmawia. Lista: „Wykryj podłączone (USB)”.
- „Odczytaj Serial” czyta port przez wybrany czas (1-120 s), potem kończy sam; „Wgraj i obserwuj Serial” robi oba kroki.
- W pętli AI zaznacz „Wgrywaj na płytkę i testuj na urządzeniu”: po każdej udanej kompilacji ACS wgrywa program,
  czyta Serial i prosi AI o ocenę (### GOTOWE albo poprawione pliki). Start pętli prosi o potwierdzenie.
- Niektóre ESP32 wymagają przytrzymania BOOT podczas wgrywania; w razie niepowodzenia pętla zatrzymuje się bez zużywania tokenów.
Wyjście Serial i log wgrywania można wstawić do czatu przyciskiem „Wyślij wynik do czatu”.

Testy kontrolera: node --test backend\test-arduino-controller.js
R0.15.0 jest wersją zapasową.

R0.18.0 — wyszukiwarka techniczna: nowe tryby w liście „Źródła”:
- Fora / błędy: forum.arduino.cc, esp32.com, StackExchange, Reddit, GitHub Issues, elektroda.pl — wynik z oceną, czy rozwiązanie potwierdzono.
- GitHub / biblioteki: repozytoria, licencje, data ostatniego wydania, obsługiwane platformy.
- Części: dystrybutorzy elektroniki; ceny i dostępność tylko gdy źródło je jawnie podaje.
Tryb Auto rozpoznaje komunikaty błędów, biblioteki i zamienniki. W panelu Arduino przycisk „Szukaj błędu w sieci”
wstawia zapytanie o pierwszy błąd kompilacji do czatu w trybie Fora / błędy (wysyłasz sam; wyszukiwanie OpenAI jest płatne).
Testy: node --test backend\test-source-profiles.js

R0.19.0 — interfejs: rozwijane menu „Narzędzia” w nagłówku (Czytaj PDF, PDF z dysku, Biblioteka PDF, Źródła),
spójne ikony SVG w panelu bocznym, kolory znaczeniowe (np. „Brak klucza” jest bursztynowy, nie zielony),
paski zużycia Flash/RAM po kompilacji (bursztynowy od 90%, czerwony od 100%), poprawki układu panelu Arduino.

R0.20.0 — wygląd i wygoda
- Panel Arduino ma trzy zakładki: Szkic | Pętla AI | Kompilacja i urządzenie oraz pasek stanu (szkic, płytka, port, stan zadania) widoczny podczas przewijania. Kliknięcie stanu otwiera zakładkę kompilacji; uruchomienie kompilacji/wgrywania/monitora przełącza ją automatycznie.
- Porównanie zmian: widok obok siebie z numerami linii (przycisk „Różnice” przełącza na jedną kolumnę; wybór jest zapamiętywany). Dotyczy też zatwierdzania w pętli AI.
- Czat: stan internetu i czytnika WWW/PDF jako dwie pastylki ze znacznikiem koloru; w pustym czacie cztery karty startowe (podpowiadają treść pola, niczego nie wysyłają).

R0.21.0 — spójne przyciski, czcionki i ruch
- Jeden system przycisków na wszystkich zakładkach: główny (niebieski, biały tekst), zwykły (ciemny), czerwony (usuwanie/stop), mały. Naprawiono jasne przyciski z jasnym tekstem (przyczyna: zmienna --accent-blue była nadpisana jasnoszarym kolorem). Kontrast tekstu we wszystkich przyciskach ≥ 4,5:1.
- Jedna skala czcionek (11,5 / 12,5 / 13,5 / 15 px) i jedna czcionka kodu; style wpisane na sztywno w index.html zastąpione klasami (btn-primary, btn-secondary, btn-danger).
- Ożywienie: płynne wejście widoków i zakładek, uniesienie i poświata przycisków przy najechaniu, efekt wciśnięcia, animowane karty startowe, pulsujące kropki stanu, animowane paski Flash/RAM, podświetlenie pól. Przy ustawieniu systemowym „ogranicz ruch” animacje są wyłączone.

R0.22.0 — dostępność i wąskie ekrany
- Zakładki panelu Arduino obsługują klawiaturę: strzałki lewo/prawo (z zawijaniem), Home, End; aktywna zakładka ma tabindex 0, pozostałe -1.
- Konfiguracja (folder szkicu, płytka, port) jest w zwijanym bloku; po wczytaniu szkicu z ustawioną płytką zwija się sama, pasek stanu zostaje widoczny.
- Wąskie ekrany (do 760 px): pasek boczny jest szufladą nad treścią (przycisk menu, tło zamyka, Esc zamyka, wybór pozycji zamyka); prawy panel informacji ukryty; przyciski i pola zawijają się; diff ma węższe kolumny.

R0.22.1 — nagłówek na telefonie zajmuje mniej miejsca; każdy panel zakładki ma własne id/rola, a zakładki wskazują je przez aria-controls.

R0.22.2 — wykrywanie arduino-cli także w starszych układach Arduino IDE 2.0–2.1 (node_modules\arduino-ide-extension\build) oraz w C:\Program Files\arduino-ide.

R0.22.3 — przycisk „Raport środowiska” w panelu Arduino: sprawdza backend, arduino-cli (wersja, ścieżka), zainstalowane rdzenie (ESP32, RP2040, AVR) i porty USB, maskuje nazwę użytkownika w ścieżkach i daje raport do skopiowania.

R0.22.4 — pole „Folder szkicu” przyjmuje też ścieżkę pliku .ino, ścieżkę w cudzysłowie (Kopiuj jako ścieżkę) i końcowy ukośnik; pole samo się poprawia.

R0.22.5 — podpowiedzi pod listą błędów kompilacji/wgrywania (brak LED_BUILTIN w ESP32 2.x, brakująca biblioteka lub rdzeń, za duży szkic, zajęty port, tryb BOOT, brak urządzenia).

R0.22.6 — zapis pliku odporny na blokadę w Windows: kilka prób rename (EPERM/EBUSY/EACCES), potem zapis bezpośredni po wykonaniu kopii zapasowej; gdy plik trzyma inny program, czytelny komunikat zamiast surowego błędu systemu.

R0.22.7 — zapis: wprost rozpoznany atrybut „Tylko do odczytu” (z instrukcją attrib -R); pętla AI robi kompilację wstępną (bez tokenów), więc od pierwszej iteracji widzi prawdziwe błędy szkicu.

R0.23.0 — mniej tokenów w pętli AI
- Poprawki bez AI (0 tokenów) dla znanych błędów: brak LED_BUILTIN w ESP32 (rdzeń 2.x) i brak #include <Arduino.h> w plikach .cpp/.h. Pod błędem kompilacji pojawia się przycisk „Zastosuj poprawkę bez AI” (podgląd różnic i Twoje potwierdzenie przed zapisem). Pętla AI stosuje te poprawki sama przed wysłaniem czegokolwiek do modelu; w trybie „zatwierdzam” pokazuje je do zatwierdzenia.
- Nowe ustawienie „Po błędzie kompilacji”: „Pytaj, zanim wyślesz błąd do AI” (domyślnie; pokazuje szacunek tokenów) albo „Wysyłaj do AI automatycznie”. Pierwsze wywołanie AI po starcie pętli nie pyta — o nie prosiłeś klikając „Uruchom pętlę”.
- Jeśli poprawka bez AI naprawi kompilację, w trybie „zatwierdzam” ACS pyta, czy zadanie jest wykonane; w trybie automatycznym kończy pętlę, gdy zadanie wygląda na naprawcze (napraw/popraw/błąd/skompil), w przeciwnym razie przekazuje je do AI.

R0.23.2 — wczytywanie całego szkicu: lista plików posortowana (główny .ino, pozostałe .ino, nagłówki, źródła, podfoldery),
         rozmiary i podsumowanie (liczba .ino/.h/.cpp, KB), więcej rozszerzeń (.hh .hxx .inc .tpp .ipp .cxx),
         kontekst AI: pliki z błędami kompilacji idą pierwsze, limit 20 plików, informacja o pominiętych plikach

R0.23.1 — plik „Tylko do odczytu”: wyjaśnienie i zdjęcie atrybutu jednym przyciskiem
- Gdy zapis się nie uda, bo plik ma atrybut „Tylko do odczytu” (częste przy przykładach skopiowanych z Arduino IDE), ACS pokazuje komunikat z wyjaśnieniem przyczyny i przycisk „Zdejmij atrybut i spróbuj ponownie”. Atrybut jest zdejmowany tylko z tego jednego pliku (jak attrib -R), tylko po kliknięciu; treść pliku się nie zmienia, a kopia zapasowa powstaje jak zawsze.
- Pętla AI robi to samo przez pytanie tak/nie (także w trybie automatycznym — to zmiana uprawnień pliku, więc wymaga zgody).
