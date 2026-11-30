# Rejected Draft Simulator — lista poprawek i usprawnień

Przegląd wersji `ce5ef7a` z 30 listopada 2026 r. Pierwsze trzy zadania dotyczą wyników, na podstawie których gracz wybiera walkę albo ocenia zgodność symulatora z grą.

## Stan po wdrożeniu modelu 22

Wdrożono punkty 1–7 i 9. Poniższe mediany pochodzą z tej samej maszyny, z trzech powtórzeń po rozgrzewce, przy 100 próbach i stałym ziarnie. Czasy etapów dotyczą pracy serwera po pierwszej rekomendacji.

| Scenariusz | Pierwsza rekomendacja | Pełny wynik | Diagnostyka | Porównania | Strategia | Plan przelosowania |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Aktywna plansza Steam | 107 ms | 572 ms | 12 ms | 379 ms | 52 ms | <1 ms |
| Długa walka z efektami statusowymi | 77 ms | 384 ms | 102 ms | 204 ms | 2 ms | <1 ms |
| Szukanie farmy po przelosowaniu | 89 ms | 917 ms | 13 ms | 629 ms | 50 ms | 114 ms |

W punkcie 8 przeliczono dostępne dane historyczne. Do zamknięcia punktu brakuje powtórzonych walk z zapisem sprzed starcia na buildzie 26933131. [Porównanie obserwacji Hyena Hulka](combat-engine-accuracy-backlog.md#hyena-hulk-observations-checked-on-2026-11-30)

## Najpierw poprawność wyników

### 1. Uniezależnić ranking planszy od celu wybranego do prognozy

Na tej samej syntetycznej planszy, z tym samym ziarnem, limitem 60 s i celem „Farm the current board”, wybór szybkiego przeciwnika do prognozy dał trzeciemu przeciwnikowi 0% szans. Wybór wolnego przeciwnika wydłużył horyzont całej planszy do 600 s. Szansa trzeciego przeciwnika wzrosła do 100%, a rekomendacja zmieniła się z szybkiego na wolnego. W obu przypadkach statystyki gracza i nagrody były identyczne. [Obliczanie szans planszy](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/web-core.js#L205)

Ustalić jedną regułę horyzontu dla rankingu planszy. Rozszerzoną prognozę wybranego celu można zachować z widocznym limitem czasu. Test regresyjny powinien porównać te same wiersze i rekomendację po zmianie wyłącznie celu prognozy.

### 2. Pokazywać niepewność przy rzadkich zwycięstwach

„First win this session” losuje 512 sesji z puli 128 walk dla danego zestawu statystyk. Gdy pula zawiera zero wygranych, każda z 512 sesji również kończy się bez wygranej. W przykładzie z 1% szansy na trafienie krytyczne ta sama sesja dziesięciominutowa uzyskała zależnie od ziarna 0%, 71,3% albo 80,1%. Osobna symulacja 12 000 walk dała 1,08% zwycięstw na pojedynczą próbę. [Próbkowanie walk](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/first-win-plan.js#L11) · [Prezentacja wyniku](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/web/first-win.js#L44)

Zwiększać liczbę niezależnych walk, kiedy pojedyncze wygrane przesądzają o rekomendacji. Po wyczerpaniu budżetu pokazać liczbę wygranych w pierwotnej próbie i oznaczyć oszacowanie jako niepewne. Regresja powinna sprawdzać komunikat dla zera wygranych oraz zachowanie na kilku z góry ustalonych ziarnach.

### 3. Poprawić porównanie obserwowanej walki z symulacją

W deterministycznej walce gracz zaatakował w 1. i 2. sekundzie. Do porównania przekazałem tylko drugi atak, z czasem i HP dokładnie przepisanymi ze śladu. Porównywarka wybrała pierwszy atak i zgłosiła dwie rozbieżności. W przeciwną stronę test z samym `maxHp` po obu stronach i obserwacją `timeout` zwrócił `match`, mimo braku danych o ataku i szybkości. [Dopasowanie zdarzeń](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/fight-parity.js#L426) · [Sprawdzenie statystyk](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/fight-parity.js#L480)

Przy podanym indeksie zachować ścisłe dopasowanie. Przy częściowym logu bez indeksów używać kolejności, typu i tolerancji czasu, a niejednoznaczny przypadek oznaczać w raporcie. Wymagać pełnych statystyk potrzebnych do symulacji lub uzupełniać je ze zweryfikowanego zapisu. Oba powyższe przykłady nadają się na małe testy regresyjne.

## Następnie spójność i czas odpowiedzi

### 4. Uzgodnić znaczenie „Farm” w dwóch widokach

Dla dwóch pewnych zwycięstw o identycznym czasie i różnych nagrodach „Next move” wskazało bardziej dochodowego przeciwnika. Wiersz „Farm” w „Build comparison” wskazał drugiego. Tabela bierze pierwszy wiersz sortowany według szans, rzadkości i identyfikatora. W scenariuszu bez hipotetycznych zwycięstw oba widoki powinny wskazywać tę samą farmę. Jeżeli tabela ma opisywać inną strategię, jej etykieta powinna podawać kryterium wyboru. [Wiersz porównania](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/web-core.js#L544) · [Ranking farm](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/board-farm.js#L112)

### 5. Profilować czas od pierwszej decyzji do pełnego wyniku

Lokalny benchmark w Chrome dał poniższe mediany z trzech powtórzeń po rozgrzewce. Wszystkie scenariusze używały 100 prób. [Benchmark panelu](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/scripts/benchmark-dashboard.js#L31)

| Scenariusz | Pierwsza rekomendacja | Pełny wynik |
| --- | ---: | ---: |
| Aktywna plansza Steam | 126 ms | 702 ms |
| Długa walka z efektami statusowymi | 71 ms | 3403 ms |
| Szukanie farmy po przelosowaniu | 89 ms | 1163 ms |

Dodać pomiar osobno dla diagnostyki, porównań i planerów wykonywanych po pierwszej odpowiedzi. Najdroższy etap, którego użytkownik nie widzi przy zamkniętym panelu, jest kandydatem do obliczania przy otwarciu. Porównywać wyniki na tej samej maszynie i ziarnie, zachowując czas pierwszej decyzji oraz zgodność prognozy. [Etapy analizy](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/web-core.js#L234)

### 6. Walidować okno przelosowania przed uruchomieniem symulacji

W Chrome wartość 0 w polu „Redraw in (minutes)” przechodzi walidację formularza i uruchamia analizę. Dopiero wynik informuje, że czas musi być dodatni. Sprawdzać pole lokalnie, gdy aktywny jest cel „Most Q this run”, oraz wskazywać błąd obok pola. Test powinien potwierdzić brak żądania dla zera i obsługę dodatniego ułamka minuty. [Pole w formularzu](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/web/index.html#L76) · [Uruchamianie analizy](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/web/app.js#L512)

### 7. Ograniczyć koszt pojedynczego żądania i kolejki obliczeń

Serwer buforuje całą treść żądania przed parsowaniem JSON. Główna analiza przyjmuje od klienta liczbę prób, a worker przechowuje oczekujące zadania bez limitu kolejki. Ustalić limity na podstawie obsługiwanych rozmiarów zapisów i kosztu symulacji. Zapewnić czytelny błąd dla zbyt dużego pliku, nieobsługiwanej liczby prób i zajętej kolejki oraz sprawdzić, czy anulowanie nadal zwalnia miejsce. Ten punkt wynika z lektury kodu. [Odczyt JSON](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/web-server.js#L342) · [Liczba prób](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/web-server.js#L200) · [Kolejka](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/analysis-worker.js#L32)

## Weryfikacja z grą

### 8. Zmierzyć zgodność prognoz z rzeczywistymi walkami Steam

W istniejącym backlogu nadal otwarta jest seria walk z Hyena Hulkiem na buildzie 26933131. Zebrać obserwacje dla jednego zestawu statystyk, uniwersum i limitu czasu. W podsumowaniu pokazać liczebność próby, oczekiwane i rzeczywiste wyniki oraz odsetek porównywalnych czasów w przedziale p10–p90. Dziennik już wylicza te zestawienia. Seria da podstawę do decyzji, które mechaniki wymagają dalszej pracy. [Otwarte zadanie](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/IMPROVEMENTS.md#L22) · [Grupowanie obserwacji](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/steam-fight-log.js#L318)

## Utrzymanie kodu

### 9. Oprzeć testy interfejsu na zachowaniu i rozszerzyć kontrolę statyczną

Część testów panelu wyszukuje wyrażeniami regularnymi nazwy funkcji, a nawet treść obsługi zmiany celu. Poprawne wydzielenie tej obsługi do osobnej funkcji może zepsuć test. Istniejący zestaw przeglądarkowy pozwala sprawdzić efekt wyboru celu, wysłane żądanie i widoczną rekomendację. Przy kolejnych zmianach przenosić tam asercje zależne od zapisu kodu. Osobno rozszerzyć `npm run lint`, który obecnie uruchamia `node --check`, o wykrywanie niezdefiniowanych identyfikatorów dla kodu Node i przeglądarki. [Testy źródła UI](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/test/web-ui.test.js#L124) · [Kontrola składni](https://github.com/Alkwer/rejected-draft-simulator/blob/ce5ef7af70124c192947a5edd15b5ac9c3db103a/src/lint.js#L25)

## Zakres weryfikacji

Na Windows z Node.js 26.13.1 przeszły wszystkie **577 testów Node**, testy przeglądarkowe oraz kontrola składni 144 plików JavaScript. Obejrzałem panel w Chrome przy szerokościach 320 i 1440 px. Przy 320 px także długa nazwa importowanego pliku mieściła się bez poziomego przewijania. Testy przeglądarkowe projektu dodatkowo sprawdzają wybrane scenariusze przy 390, 768 i 1440 px. Przykłady obliczeniowe używały syntetycznych zapisów. Do oceny zgodności z działającą grą potrzebne są obserwacje opisane w punkcie 8.
