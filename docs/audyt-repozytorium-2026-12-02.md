# Audyt repozytorium Rejected Draft Simulator

2 grudnia 2026 r. · Windows · Node.js 26.14.0

Pierwszy krok to uzgodnienie lokalnego modelu 29 z katalogiem gry. Dalsze prace najlepiej oprzeć na modelu 30. Największy wpływ na decyzje gracza mają rozbieżność Ominous Sphere, utrata reguł Parry po przelosowaniu oraz niespójne prawdopodobieństwa w porównaniu tras.

## Co sprawdzono

| Sprawdzenie | Lokalne drzewo robocze, `161eed5` | Odizolowana kopia znanego `origin/main`, `828af79` |
| --- | --- | --- |
| Testy Node | 698/701. Nie przeszły test CLI patch sanity, weryfikacja dostarczonych rekordów Duct/Rose/Mobius i test zgodności logu Steam dla Companiona. | 725/725 |
| Lint | Przeszedł. Kontrola składni objęła 173 pliki JS. | Przeszedł. Kontrola składni objęła 179 plików JS. |
| Testy przeglądarkowe | Chrome zakończył się błędem w `checkOlderSteamServer`. | Pełny zestaw przeszedł w Chrome i Firefox. |
| Dodatkowa weryfikacja | Test istniejącego lokalnego ZIP-a modelu 29 z dołączonym Node 24.23.0 przeszedł, łącznie z awaryjnym portem, restartem i zatrzymaniem. | Cztery ekrany sprawdzone w Chrome przy 320, 768 i 1440 px, również wynik importu syntetycznego. Brak przewijania całej strony w poziomie w sprawdzonych widokach. |
| Dowody z gry | Przejrzano wcześniejsze audyty i mapę zakresu. | `node scripts/check-native-series.js --replay` odtworzył prawdopodobieństwa wszystkich 30 zapisanych prognoz po 1000 walk. Archiwum zawiera 30 rzeczywistych obserwacji z dwóch buildów. |

Audyt dotyczy lokalnej kopii repozytorium i dostępnej w Git referencji `origin/main`. W trakcie analizy nie zaktualizowano gałęzi ani katalogu użytkownika. Badania uszkodzonych danych przeprowadzono na syntetycznych plikach. Wnioski o grze opierają się na zapisanych obserwacjach. Nie uruchamiano nowej sesji gry, urządzenia fizycznego z czytnikiem ekranu ani pełnej macierzy CI. Informacja o ZIP-ie dotyczy istniejącego artefaktu modelu 29. Odnośniki do kodu wskazują konkretny commit modelu 30.

P1 obejmuje usterki wpływające na wiarygodność decyzji lub gotowość lokalnej wersji. P2 obejmuje błędne wyniki w określonym przebiegu, integralność danych i uciążliwe problemy użytkowe. P3 obejmuje ulepszenia utrzymaniowe i drobniejsze problemy. Cztery rozszerzenia na końcu to propozycje funkcji.

## P1 · Najpierw poprawność decyzji

### 1. Uzgodnić lokalny kod i katalog Steam

Lokalny `main` (`161eed5`, model 29) ma w katalogu roboczym dane v0.978, build `27080706`. W porównaniu z katalogiem z PR #51 brakuje w nim tylko pola `attackImplementation`. W tym stanie nie przechodzą trzy testy Node oraz scenariusz Chrome dla starszego serwera. **Gotowe, gdy** po zachowaniu lokalnych zmian i uzgodnieniu gałęzi kontrola patcha, testy obu edycji oraz przeglądarka przechodzą na tym samym katalogu. Zmiany kodu i izolacja danych testowych są już w PR #51. [scripts/run-tests.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/scripts/run-tests.js#L10) · [src/model-version.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/model-version.js#L2)

### 2. Wyjaśnić rozbieżność dla Ominous Sphere i oznaczyć ją w prognozie

Na buildzie `27080706` w badanym ustawieniu model przewiduje 4,94% porażek i 45,51% walk nadal trwających w 70. sekundzie. Gra dała 7 porażek, 1 wygraną i 0 trwających walk na 8 prób. Żaden z ośmiu czasów nie mieści się w p10–p90. Na wcześniejszym buildzie 3 z 4 prób zakończyły się porażką. Zestawić 12 pełnych śladów, ujednolicić przypisanie obrażeń do ataku i Balloon, a następnie wykonać kontrolowaną próbę zmieniającą jeden czynnik. **Gotowe, gdy** źródło rozbieżności ma regresję, niezależna seria sprawdza poprawkę, a panel pokazuje zakres znanego ograniczenia. Dane dotyczą tych konfiguracji. [docs/steam-audit-2026-12-02.md](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/docs/steam-audit-2026-12-02.md#L9) · [src/combat/steam-statuses.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/combat/steam-statuses.js)

### 3. Zachować wersję gry podczas prognozy po przelosowaniu

`nextRedrawStart` buduje stan z listy pól bez `lastOpenedGameVersion`. Przy ponownym wyliczaniu zasad walka v0.978 traci regułę Parry. W próbie deterministycznej współczynnik Overkill spadł z 1,5 do 0, co zmieniło wypłatę z dwóch zaliczeń na jedno. **Gotowe, gdy** panel i CLI zachowują reguły v0.9773 oraz v0.978 po przelosowaniu, również gdy wersja pochodzi z metadanych eksportu. [src/redraw-farm-plan.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/redraw-farm-plan.js#L21) · [src/redraw-farm-routes.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/redraw-farm-routes.js#L27) · [src/cli.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/cli.js#L333)

### 4. Liczyć zwycięstwa, timeouty i czas dla tej samej populacji walk na trasie

`compareRoutes` waży szansę zwycięstwa po alternatywnych wypłatach, ale pobiera timeout i kwantyle z podstawowej gałęzi. Dla przypadku `route-payout` otrzymałem 64,95% zwycięstw i 46,88% timeoutów w tym samym wierszu. **Gotowe, gdy** rozłączne wyniki sumują się do 100% z tolerancją zaokrąglenia, a p90 pochodzi z rozkładu czasów tych samych gałęzi. Przy niepełnym przeszukaniu raport powinien podawać granice i udział niezbadanego przypadku. [src/route.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/route.js#L535) · [src/cli.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/cli.js#L1107) · [test/route.test.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/test/route.test.js)

### 5. Rozdzielić szansę pokonania celu od szansy jego obecności na planszy

Przy celu poza planszą pusta trasa raportowała 100% szans na wygranie hipotetycznej walki. Po dodaniu pomocnika z trzema możliwymi wypłatami ta sama walka dostała 0%, a opis sugerował usunięcie celu przez wypłatę. Cel był poza planszą od początku. **Gotowe, gdy** każda trasa zwraca prawdopodobieństwo dostępności, szansę warunkową pokonania celu i przyczynę jego nieobecności według jednej definicji. [src/route.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/route.js#L295) · [src/route.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/route.js#L537)

### 6. Wykluczać niekompletne obserwacje Steam z porównywalnych profili

Zaimportowałem rekord v0.978, build `27080706`, z pełnymi bazowymi statystykami i bez konfiguracji spotkania Steam. Biblioteka utworzyła profil. Ten sam obiekt odrzuciła walidacja kalibracji dla platformy Steam. Takie rekordy mogą tworzyć pozorną serię dla różnych uniwersów lub ustawień Erasera. **Gotowe, gdy** biblioteka i CLI identycznie kwalifikują historyczne obserwacje, a wykluczony rekord zachowuje przyczynę i pozostaje dostępny do inspekcji. [src/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/research-library.js#L219) · [src/calibration.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/calibration.js#L570)

## P2 · Wyniki, dane i odtwarzalność

### 7. Przenieść użyty Precise Eraser do stanu zwracanego po trasie

Pierwsza prognoza po zastosowaniu narzędzia dała celowi 9 HP i wynik 1/1. Ponowienie na zwróconym `projectedState` dało 19 HP i 0/1. Stan zawiera Boostery, ale pomija nowo zastosowane Erasery. **Gotowe, gdy** kontynuacja walki od tego samego kroku zachowuje HP przeciwnika, zestaw narzędzi i prognozę. Dodać analogiczną próbę dla zmian planszy przez Swapper. [src/route.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/route.js#L493) · [src/route.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/route.js#L849)

### 8. Honorować ręczne ustawienie czasu do softcapu

Dla obsługiwanego zapisu Steam, w którym model oblicza 1 s do progu, jawne `--softcap-seconds 0` i `60` dawały w planie 1 s. Wybór źródła powtarza się w strategii i ekonomii. **Gotowe, gdy** podana wartość ma opisane pierwszeństwo, oba widoki podają jej źródło, a brak wartości uruchamia szacowanie. [src/strategy-planner.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/strategy-planner.js#L255) · [src/economy.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/economy.js#L68)

### 9. Uwzględnić Quintessence w różnicach migawek

Zmiana wyłącznie `state.quintessence` z `1e300` na `2e300` i `pendingQuintessence` z `1e90` na `2e90` zwróciła pustą listę różnic. Panel wyświetla wówczas tekst o identycznych śledzonych polach. **Gotowe, gdy** porównanie odróżnia saldo od oczekującej Q i zachowuje duże wartości oraz różnicę między zerem a brakiem danych. [src/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/research-library.js#L103) · [web/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/research-library.js#L240)

### 10. Sprawdzać zawartość migawek i umożliwić ich odzyskanie

Po zmianie testowego `save.json` na poprawny składniowo JSON z pustym stanem `readSnapshot` zwrócił ten stan. Historia nie zgłosiła ostrzeżenia, a ponowne podanie oryginału zwróciło `created: false`. **Gotowe, gdy** odczyt sprawdza format i tożsamość treści, a ponowny import może odtworzyć uszkodzoną migawkę z zachowaniem jej poprzedniej kopii. [src/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/research-library.js#L26) · [src/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/research-library.js#L97)

### 11. Sprawdzać tożsamość archiwalnych katalogów przy przeglądaniu i porównywaniu

Zmieniłem metadane testowego archiwum, zachowując nazwę pliku z oryginalnym SHA-256. Lista rewizji pokazała nową wersję pod starym identyfikatorem, a wybór tej rewizji zwrócił zmieniony plik. Powtórzenie analizy ma dodatkową kontrolę odcisku. **Gotowe, gdy** encyklopedia, lista rewizji i diff również zgłaszają niespójny plik i nadal otwierają pozostałe rewizje. [src/catalog-history.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/catalog-history.js#L35) · [src/catalog-history.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/catalog-history.js#L62) · [src/web-server.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/web-server.js#L196)

### 12. Przekazywać katalog odtworzonej analizy do narzędzi otwieranych z jej wyniku

Worker potrafi odtworzyć historyczny panel z właściwego katalogu. Następne wywołania What-If, medytacji i Long Farm otrzymują z panelu źródło zapisu, cel i seed bez identyfikatora tej rewizji. Serwer wybiera wówczas katalog bieżący. **Gotowe, gdy** użytkownik widzi wersję podstawy obliczeń i albo zachowuje tę samą rewizję we wszystkich narzędziach, albo świadomie uruchamia nowe porównanie. Regresja powinna użyć celu ze zmienionym HP lub usuniętego w nowszym katalogu. [web/app.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/app.js#L193) · [src/analysis-worker.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/analysis-worker.js#L50) · [src/web-server.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/web-server.js#L262)

### 13. Domknąć walidację odporności i podatności w katalogu gry

Tryb ścisły zaakceptował syntetyczne `immunities:[a,"Burn"]` jako sam `Burn`. Osobno sprawdziłem, że tryb offline przyjmuje katalog z tekstem zamiast tablic w polach `immunities` i `vulnerability`. **Gotowe, gdy** nierozpoznana składnia źródła i źle uformowana pamięć podręczna wskazują szkic oraz pole, a poprzedni poprawny katalog daje się dalej wykorzystać. Przykłady dotyczą odporności importera na zmiany formatu. [src/sketch-data.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/sketch-data.js#L145) · [src/steam-catalog.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/steam-catalog.js#L121)

### 14. Walidować wszystkie cele strategii przed symulacją

Parser zmienił `Photon=oops,Gold=200` w poprawnie wyglądający plan tylko dla `Gold`. Nierozpoznane identyfikatory profilu i trybu również przechodzą na wartości domyślne. **Gotowe, gdy** UI i CLI wskazują błędny fragment, zachowują poprawnie wprowadzone dane i odróżniają cel pusty od jawnego zera lub błędnej liczby. [src/strategy-planner.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/strategy-planner.js#L454) · [src/strategy-planner.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/strategy-planner.js#L479) · [src/web-request-limits.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/web-request-limits.js#L102)

### 15. Zachować duże salda także w podsumowaniu trasy w panelu

W analizie syntetycznej zwrócone podsumowanie trasy zgubiło `Photon=1e400`, choć pokazało trzy mniejsze salda. `summarizeCurrencies` filtruje i sortuje po konwersji do `Number`. **Gotowe, gdy** największe waluty są porządkowane w tej samej reprezentacji dziesiętnej co portfel i widoczne na kolejnych krokach, w tym powyżej zakresu `Number`. [src/web-core.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/web-core.js#L897) · [src/web-core.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/web-core.js#L919)

### 16. Odzyskiwać poprawne wiersze z częściowo błędnego CSV

Jeden nadmiarowy separator w środkowym rekordzie spowodował import 0 z 2 poprawnych sąsiednich rekordów. UI pokazuje najwyżej dziesięć odrzuceń. **Gotowe, gdy** błąd liczby kolumn odrzuca ten rekord i zwraca jego pozycję, a pełną listę błędów można odczytać. Nieodwracalna niejednoznaczność, np. niedomknięte pole wielowierszowe, powinna mieć osobny komunikat. [src/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/research-library.js#L155) · [web/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/research-library.js#L194)

### 17. Pokazywać niepewność także w głównej rekomendacji

W przeglądarce przy tej samej analizie tabela podała „0 wins in 100 trials”, a rekomendacja „Best chance … (0.0%)”. Drugi komunikat pomija informację istotną dla decyzji o porzuceniu planszy. **Gotowe, gdy** przy zerze wygranych rekomendacja podaje liczebność próby lub górną granicę przedziału. Na telefonie krótka forma `0/100` z dostępnym objaśnieniem oszczędzi trzywierszowych komórek. [src/web-core.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/web-core.js#L1007) · [web/app.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/app.js#L2086)

### 18. Utrzymać obserwację poprawnych celów po zmianie katalogu

Jeden usunięty identyfikator na liście obserwowanych powoduje wyjście z `restart()` przed uruchomieniem odpytywania dla wszystkich pozostałych. **Gotowe, gdy** zachowane cele nadal wyświetlają trafienia, a niedostępny cel można osobno usunąć albo zastąpić. [web/redraw-watch.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/redraw-watch.js#L47)

### 19. Odciążyć serwer podczas importu obserwacji

W pojedynczym pomiarze import 300 poprawnych syntetycznych rekordów trwał około 1,20 s. Parser i publikacja plików działają synchronicznie w obsłudze żądania, na tym samym wątku co HTTP i monitoring Steam. **Gotowe, gdy** import wieloelementowy zwalnia pętlę zdarzeń między partiami lub pracuje w workerze, a równoległy odczyt stanu serwera odpowiada jeszcze w trakcie importu. [src/web-server.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/web-server.js#L82) · [src/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/research-library.js#L240)

### 20. Wyjaśnić, którym procesem zarządza okno statusu Windows

Poradnik ZIP kieruje do `Simulator Status.cmd`, żeby zatrzymać działający serwer. Okno przy otwarciu startuje własny proces. Po uprzednim użyciu `Start Simulator.cmd` powstaje druga instancja, zwykle na następnym porcie. **Gotowe, gdy** instrukcja przedstawia launchery jako dwa sposoby startu albo okno rozpoznaje istniejącą instancję i jednoznacznie pokazuje jej właściciela. Test dwóch launcherów powinien sprawdzić, który proces faktycznie zostaje zatrzymany. [docs/windows-portable.md](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/docs/windows-portable.md#L3) · [scripts/launcher-status.ps1](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/scripts/launcher-status.ps1#L74) · [src/dev-server.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/dev-server.js#L13)

## P3 · Usprawnienia użytkowe i utrzymaniowe

### 21. Zapewnić alternatywę dla twardych dowiązań przy archiwizacji

Przy odmowie `linkSync` archiwizacja przerywa odświeżenie. Zaobserwowałem `EPERM` w środowisku ograniczonym i sukces poza nim. Dodać sposób publikacji bez nadpisywania istniejącej rewizji dla lokalizacji bez twardych dowiązań. Sprawdzić również dwa równoczesne zapisy tej samej rewizji. [src/catalog-history.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/catalog-history.js#L20) · [src/steam-catalog.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/steam-catalog.js#L106)

### 22. Stronicować historię migawek i ograniczyć koszt odświeżenia

Biblioteka ma przyrostowy indeks odczytów, ale odpowiedź nadal zawiera komplet migawek z metrykami, a klient przy każdym odświeżeniu odbudowuje historię, selektory i trend. Dodać filtrowanie lub stronicowanie historii i osobne pobieranie trendu. Zmierzyć rozmiar odpowiedzi i czas pierwszej interakcji przy 100, 1000 i 10 000 migawkach. [src/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/research-library.js#L367) · [web/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/research-library.js#L83)

### 23. Uruchamiać diagnostykę układu na żądanie i doprecyzować jej wynik

Po renderze analizy kod mierzy prostokąty elementów całego `body`, choć panel diagnostyczny może być zamknięty. Heurystyka nazwy kontrolki akceptuje m.in. sam `data-tooltip`. Przenieść kosztowne pomiary do otwartego panelu, rozdzielić ich wynik od dostępnej nazwy kontrolki i sprawdzić klawiaturę oraz drzewo dostępności w testach. [web/app.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/app.js#L809) · [web/app.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/app.js#L1925)

### 24. Poprawić informację zwrotną w encyklopedii

Dla jednego wyniku widoczny jest tekst `1 sketches`. Przy przełączeniu katalogu aż do odpowiedzi pozostają stare szczegóły. Obsłużyć liczbę pojedynczą i stan ładowania szczegółów powiązany z nową rewizją. Sprawdzić przełączenie z wolną odpowiedzią i odczyt komunikatu przez technologię wspomagającą. [web/sketch-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/sketch-library.js#L26) · [web/sketch-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/sketch-library.js#L73)

### 25. Ujednolicić oznaczenie wersji oraz eksport CLI

Tekstowy raport wypisuje `combat model v3`, podczas gdy tożsamość analizy i raport Markdown podają model 30. Jeżeli to inna numeracja, trzeba ją nazwać i pokazać obie wartości. Dodatkowo `--compare … --export markdown` korzysta z drukarki tekstowej dla porównań. Albo obsłużyć wybrany format, albo jasno wskazać obsługiwane tryby. Sprawdzić eksporty tekst, JSON i Markdown dla tego samego polecenia. [src/cli.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/cli.js#L377) · [src/cli.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/cli.js#L737) · [src/report.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/report.js#L152)

### 26. Rozdzielić testy przeglądarkowe na niezależnie raportowane scenariusze

Jedna asercja w skrypcie `check-save-editions.js` kończy wykonanie wszystkich późniejszych scenariuszy, co było widoczne lokalnie. W `web-ui.test.js` pozostają asercje na treści kodu i wyrażeniach regularnych. Zachować wspólną organizację danych testowych, ale raportować oddzielnie import, trasę, obserwacje i odzyskiwanie. Przy błędzie zachowywać nazwę scenariusza i stan ekranu. [scripts/check-save-editions.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/scripts/check-save-editions.js#L1385) · [test/web-ui.test.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/test/web-ui.test.js#L17)

### 27. Rozszerzyć kontrolę regresji silnika o wynik liczbowy i czas walki

CI sprawdza spójność archiwum natywnego, a pełne przeliczenie prawdopodobieństw działa z `--replay`. Dziś ta opcja porównuje liczności wyników. Dodać mały deterministyczny zestaw z czasem i źródłami obrażeń oraz okresowe pełne przeliczenie przypisane do wersji modelu. Po celowej zmianie modelu przechowywać osobny wynik referencyjny. [.github/workflows/ci.yml](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/.github/workflows/ci.yml#L28) · [scripts/check-native-series.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/scripts/check-native-series.js#L41)

### 28. Wydzielać moduły wokół konkretnych napraw

W lokalnym drzewie `web/app.js` ma 2219 wierszy, `src/strategy-planner.js` 2024, a `src/cli.js` 1608. Najbardziej opłacalne granice to obsługa historii i źródła analizy, walidacja opcji CLI oraz porównanie wypłat. Wydzielać te fragmenty razem z testami odtwarzania lub walidacji podczas realizacji odpowiednich zadań. [web/app.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/app.js#L582) · [src/strategy-planner.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/strategy-planner.js#L132) · [src/cli.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/cli.js#L1574)

### 29. Oddzielić aktywne zadania od historii wdrożeń w dokumentacji

`IMPROVEMENTS.md` nadal wymienia jako „Add” m.in. istniejące presety, porównania, archiwizację i okno statusu. Umieścić na początku krótki rejestr otwartych pozycji z wersją, dowodem i kryterium zamknięcia. Dawne listy oraz audyty zachować jako opis decyzji historycznych. [IMPROVEMENTS.md](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/IMPROVEMENTS.md#L195) · [IMPROVEMENTS.md](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/IMPROVEMENTS.md#L262) · [docs/implementation-audit-2026-12-01.md](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/docs/implementation-audit-2026-12-01.md#L1)

## Rozszerzenia produktu wymagające decyzji o zakresie

### 30. Trasy po przelosowaniu finansowane z nagród walutowych

Przy braku innego efektu planner odrzuca pomocnika, którego zwycięstwo daje wyłącznie walutę. Rozszerzyć ograniczone przeszukiwanie o łańcuch wygrana → waluta → zakup → cel. Kryterium odbioru to znalezienie syntetycznej trasy możliwej dopiero po zakupie, z ujawnieniem kosztu i limitu przeszukiwania. [src/redraw-farm-routes.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/redraw-farm-routes.js#L156) · [src/target-farm-shop.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/target-farm-shop.js)

### 31. Rozszerzyć pomiary w grze na warunki słabiej reprezentowane w archiwum

Model 30 ma w sprawdzonej serii trzy typy przeciwników, pięć kombinacji przeciwnika i buildu. Po wyjaśnieniu Ominous Sphere zebrać powtórzenia dla innych zestawów statystyk, uniwersów, równoczesnych zdarzeń, Counter, Varnish i wysokich stosów statusów. Zapisywać ustawienia sprzed walki, limit czasu, rodzaj obrażeń i wskazanie, która hipoteza jest testowana. [docs/steam-audit-2026-12-02.md](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/docs/steam-audit-2026-12-02.md#L5) · [docs/combat-engine-accuracy-backlog.md](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/docs/combat-engine-accuracy-backlog.md#L188)

### 32. Powiązać prognozę, decyzję gracza i późniejszy wynik w bibliotece

Obecnie zapisuje się swobodny opis decyzji, a import tej samej migawki z inną notatką zostaje zakwalifikowany jako duplikat. Do rozważenia są edytowalne adnotacje oddzielone od niezmiennych danych zapisu, powiązanie kolejnej migawki i eksport takiego porównania do Markdown. Przyda się również grupowanie po slocie lub przebiegu gry. [src/research-library.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/research-library.js#L79) · [web/research-library.html](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/web/research-library.html#L8) · [IMPROVEMENTS.md](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/IMPROVEMENTS.md#L197)

### 33. Dodać poszerzone obliczenia wsadowe dla trudnych decyzji

Wersja interaktywna już porównuje zestawy narzędzi, zapisuje presety i respektuje budżety. Osobną funkcją mógłby być tryb dłuższych obliczeń z jawnie wybranym czasem i liczbą workerów, pokazujący zakres przeszukanych kombinacji i stabilność rankingu. Jego wartość można ocenić na zapisach, na których dziś wynik jest oznaczony jako częściowy. [src/what-if.js](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/src/what-if.js) · [IMPROVEMENTS.md](https://github.com/Alkwer/rejected-draft-simulator/blob/828af79056b6a8490095b5408a1eaaf3a264ff0f/IMPROVEMENTS.md#L262)

## Ocena interfejsu

Ocena warsztatowa według `impeccable` wynosi 14/20. Oceny odzwierciedlają sprawdzone widoki i ich implementację.

| Wymiar | Ocena | Podstawa |
| --- | --- | --- |
| Dostępność | 3/4 | Widoczny fokus, podpisane pola oraz testy klawiaturowe. Automatyczna diagnostyka dopuszcza heurystyki słabsze od rzeczywistej nazwy kontrolki. |
| Wydajność | 2/4 | Stopniowe wyświetlanie wyniku działa. Synchroniczny import, pełna historia i pomiary całego DOM zwiększają koszt wraz z ilością danych. |
| Motyw | 3/4 | Wspólne tokeny ciemnego panelu i czytelna hierarchia. Część kolorów ostrzeżeń pozostaje zapisana bezpośrednio w CSS. |
| Responsywność | 3/4 | Cztery ekrany mieściły się przy sprawdzonych szerokościach. Przy 320 px informacja o zerze zwycięstw zajmuje trzy wiersze w komórce tabeli. |
| Spójność implementacji | 3/4 | Panel, biblioteka i archiwum mają rozpoznawalny wspólny układ. Główna decyzja, wiersz tabeli i narzędzia po odtworzeniu historii potrzebują spójniejszej prezentacji źródła i próby. |

Detektor oznaczył wzór tła i odstępy przy panelach. Oględziny pokazały konsekwentny motyw oraz widoczne odstępy wewnątrz formularzy. Nie ma podstaw do przebudowy interfejsu na podstawie tych sygnałów. Większą wartość mają poprawki treści decyzji, stanu ładowania i dostępności.

## Kolejność prac

1. Uzgodnić lokalną wersję i zachować zielony zestaw testów modelu 30.
2. Poprawić prawdopodobieństwa tras, dziedziczenie wersji po przelosowaniu i kwalifikację obserwacji. Równolegle można badać Ominous Sphere na istniejących śladach.
3. Domknąć integralność migawek i katalogów, ustawienia planera oraz kontynuację historycznych analiz.
4. Wprowadzać usprawnienia UI, importu i testów przy dotykaniu odpowiednich modułów. Rozszerzenia produktowe oszacować osobno.

Steam pozostaje główną edycją. Archiwalna wersja web i Companion zachowują wartość dla importu i regresji. Dotychczasowy materiał nie uzasadnia przenoszenia całej historycznej listy badań web do aktywnego backlogu Steam.
