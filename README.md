# Kuźnia — planer łączeń BloodWars

Aplikacja przeglądarkowa po polsku, korzystająca z macierzy Morii R21 znajdujących się w tym projekcie. Bez zależności npm i bez połączenia z kontem w grze. Zbrojownia, ochrona i zapisane plany są przechowywane w localStorage; można eksportować i przywracać kopie JSON.

## Uruchomienie

W tym katalogu uruchom `npm start` i otwórz http://127.0.0.1:4173. Potrzebny jest Node.js. Można również otworzyć `dist/index.html` bez serwera; wówczas planer (moduł WebAssembly wbudowany w `dist/kernels-bin.js`) liczy w głównym wątku i może na kilka sekund zatrzymać interfejs. Serwer uruchamia planer w Web Workerze. Planer jest napisany w Rust i wymaga przeglądarki z WebAssembly (każda współczesna).

## Możliwości

- Import tekstu z gry, półek i zwykłej listy nazw; pliki TXT; podgląd nierozpoznanych wierszy. Duplikaty to odrębne egzemplarze.
- Odkrywanie łączeń: wszystkie bezpośrednie pary albo, po wybraniu głębokości do 2 lub 3 łączeń, każdy różny wynik z recepturą zużywającą najmniej przedmiotów. Karty lub lista, kategorie, szukanie nazw i afiksów, sortowanie.
- Ochrona cennych egzemplarzy przed automatycznym planowaniem.
- Planer prefiksu, sufiksu lub pełnego przedmiotu bez limitu łączeń (domyślnie cała zbrojownia, do 249 łączeń; limit można zawęzić). Sprawdza drogi wieloetapowe: kilka słabszych przedmiotów daje składnik pośredni, a ten łączy się z kolejnymi. Pokazuje potwierdzony najkrótszy plan, jego warianty, plany o jedno lub dwa łączenia dłuższe oraz „Inne kombinacje”, czyli najkrótszy plan bez wskazanego składnika. Gdy limit przerwie obliczenia, podaje liczbę łączeń, do której plan wykluczono. Na stronie uruchomionej z serwera możesz wybrać próbę do 2 s, 15 s, 1 min, 5 min, 30 min, 1 h, 2 h lub 4 h oraz liczbę wątków obliczeń, i przerwać ją w trakcie: przycisk „Zakończ i pokaż najlepszy” pokazuje najlepsze dotąd plany, a gdy żadnego nie ma, najbliższe znalezione przedmioty. W trakcie szukania pod paskiem postępu widać podgląd najbliższego dotąd wyniku (także z trafionym prefiksem lub sufiksem). Najbliższe wyniki pochodzą z całej tabeli osiągalnych przedmiotów, a nie tylko z sąsiednich pozycji celu; długie drogi do nich składa ta sama metoda co długie plany.
- Do trzech dokupionych sztuk na dowolnych etapach planu. Bez ofert wybierasz poziom sugerowanego zakupu. Oferty możesz wpisać po jednej w wierszu jako `nazwa | cena za sztukę | liczba sztuk`. Ilość domyślnie wynosi jeden. Planer porównuje liczbę zakupów z ceną koszyka i przestrzega ilości z ofert.
- Ręczne porównanie pary, również przedmiotów spoza zbrojowni; podgląd utraty afiksów i jakości.
- Drzewo i instrukcja krok po kroku, zapis planów, kopiowanie instrukcji i tabele wszystkich kategorii.

## Reguły i zakres

Reguły poziomów i utraty afiksów: [BWpedia — Studnia Dusz](https://wiki.bloodwars.pl/index.php?title=Studnia_Dusz). Tabele R21: istniejący plik `../analiza-r21/dane/merge-tables-0.json` z publicznej [spawarki Sanguis](https://sanguis.app/spawarka-itemow), skopiowany do `dist/data.js`. Pochodzenie i korekty komórek są zachowane w metadanych. Tabele nie są automatycznie aktualizowane.

Obsługiwane są zwykłe, dobre i doskonałe przedmioty oraz ich legendarne odpowiedniki. Planer pomija epickie, starożytne i pary dwóch przedmiotów Doskonałych +5. Liczba kamieni przemiany równa się liczbie łączeń. Ceny i ilości pochodzą z wklejonych ofert. Koszt many i nanitów podaje gra.

Plany z własnych przedmiotów planer składa od zbrojowni: buduje wyniki, które da się faktycznie wykonać z osobnych egzemplarzy, i zwiększa liczbę składników o jeden, aż trafi w cel. Zostawia tylko wyniki, z których cel jest jeszcze osiągalny w danym limicie; ocenia to tabelą osiągalności liczoną łącznie dla bazy, prefiksu, sufiksu i poziomu. Dlatego pierwszy znaleziony plan jest najkrótszy, a brak planu jest dowodem, o ile obliczenia nie trafiły na limit. Gdy dokładne szukanie nie zdąży (duże kategorie, plany na 8+ łączeń), drugi etap szuka węższą wiązką: dla każdego wyniku pośredniego zachowuje tylko kilka sposobów jego wykonania. Znajduje wtedy długie plany w ułamku czasu, ale nie dowodzi, że krótszego nie ma; aplikacja podaje, do ilu łączeń krótszy plan wykluczono. Jeśli po znalezieniu planu zostaje czas, dokładne szukanie sprawdza plany krótsze od niego. W dużych kategoriach (ok. 100 przedmiotów) granicą jest pamięć, nie czas: liczba wyników pośrednich rośnie mniej więcej stukrotnie z każdym łączeniem (w klacie z listy R21: 13,5 tys. przy 7 łączeniach, 1,26 mln przy 8). Limit 1 i 5 minut pozwala dokładnie sprawdzić do 8 łączeń, 15 s do 7. Dłuższe plany planer znajduje, ale nie dowodzi, że są najkrótsze. Osobno liczy szybkie oszacowanie z limitem sztuk: dwanaście przedmiotów z najmocniejszym prefiksem lub sufiksem wolno użyć tylko raz, pozostałe dowolnie, a bazę i poziom pomija. Jeśli nawet wtedy cel jest nieosiągalny w limicie łączeń, aplikacja podaje to jako dowód, że się nie da; gdy oszacowanie równa się długości znalezionego planu, plan jest najkrótszy. Szukanie od celu wstecz zostało jako rezerwa dla bardzo długich drabinek oraz dla planów z zakupami. Silnik grupuje identyczne sztuki, a każdy gotowy plan wskazuje osobne egzemplarze. Porównanie podobieństwa opiera się na pozycjach w tabelach i poziomie. Przy limicie czasu lub liczby stanów lista wyników może być częściowa. Różne zapisane plany to alternatywy i mogą wykorzystywać te same sztuki.

### Długie plany (od wersji 1.4)

Tabele R21 działają jak drabinka: dwa sąsiednie afiksy dają afiks o jeden wyższy, więc wysokie wartości ze słabych przedmiotów wymagają liczby składników rosnącej jak ciąg Fibonacciego (kilkadziesiąt i więcej). Dokładne szukanie od zbrojowni przestaje się wtedy mieścić w pamięci, dlatego planer ma dodatkowy etap „Składam długi plan od celu” (do wersji 1.7 `dist/builder.js`, od 1.8 tylko `wasm/src/long.rs`):

1. Osie, o które cel nie pyta, są pomijane: przy celu „prefiks + sufiks” bez poziomu typ to tylko para (prefiks, sufiks), czyli kilkaset wartości zamiast kilku tysięcy.
2. Tabela relaksacji (każdą wolną sztukę wolno użyć wielokrotnie) daje najmniejszą liczbę składników dla każdego typu z tego, co jeszcze leży w zbrojowni.
3. Cel dzielony jest na dwie części według tej tabeli. Najpierw powstaje droższa część, a jej sztuki są rezerwowane. Tabela jest liczona od nowa na pozostałych sztukach i druga część jest dobierana do tego, co faktycznie powstało.
4. Ślepa uliczka cofa ostatni wybór; kolejne próby z losowym zaburzeniem szukają innych gałęzi i krótszych planów.

Każdy plan jest sprawdzany na tabelach R21 i używa osobnych egzemplarzy. Ten etap nie dowodzi, że plan jest najkrótszy; resztę czasu dostaje dokładne szukanie krótszego planu, a aplikacja podaje, do ilu łączeń krótszy plan wykluczono. Na losowej zbrojowni 120 nakryć głowy z afiksami 0–6 plan „prefiks 13 + sufiks 13” (62 łączenia) powstaje w limicie 2 s.

### Równoległe szukanie (od wersji 1.5)

Główny wątek (`dist/worker.js`) wykonuje pełny planer. Pozostałe wątki (`dist/helper.js`) uruchamiają restarty budowy od celu, każdy z innymi ziarnami losowania, i od razu wysyłają każdy krótszy plan. Najlepsza długość planu jest wspólna dla wszystkich wątków (`SharedArrayBuffer`; `serve.cjs` wysyła w tym celu nagłówki COOP/COEP), więc każdy szuka tylko planów krótszych od najlepszego znanego. Postęp pokazuje najlepszy dotąd plan. Gdy główny wątek udowodni, że plan jest najkrótszy albo że celu nie da się osiągnąć, pozostałe wątki kończą pracę. Przy limitach od 30 min główny wątek po etapach dokładnych również przeznacza resztę czasu na restarty. Dokładne szukanie w głównym wątku również korzysta z tej długości: szuka tylko planów krótszych od najlepszego znanego (przy pierwszym przejściu także równie krótkich, żeby mieć własne warianty) i kończy, gdy wykluczy wszystkie krótsze. Dowód, że krótszego planu nie ma, obejmuje więc także plan znaleziony przez wątek pomocniczy. Druga komórka wspólnej pamięci przechowuje najmniejszą liczbę składników, jaką plan może jeszcze mieć; wątki pomocnicze kończą pracę, gdy zrówna się z najlepszym planem. Bez izolacji strony (np. inny hosting) wątki działają niezależnie, a wyniki są łączone na końcu. Otwarcie `index.html` bez serwera liczy w jednym wątku.

### Jądra w Rust/WebAssembly (od wersji 1.6)

Profil trudnych celów pokazał, że większość czasu dokładnego szukania zajmują dwie pętle liczbowe: tabela relaksacji (`closure`) i odległości do celu (`awayTable`). Obie mają limit czasu, więc to one wyznaczają, do ilu łączeń planer zdąży wykluczyć krótszy plan. Te dwie funkcje są przepisane w Rust (`wasm/src/core.rs`) i kompilowane do `dist/kernels.wasm`. Od wersji 1.8 w Rust jest cały planer (zob. niżej).

- `dist/worker.js` ładuje `kernels.wasm` przez `dist/kernels.js`.
- Wyniki są identyczne co do bajtu, łącznie z kolejnością wpisów tabeli. Sprawdzono to na 628 tabelach `closure` i 248 tabelach `awayTable` nagranych podczas pełnego `npm test` i trudnych celów. Natywnie Rust jest ok. 3,8× szybszy w `closure` i 4,5× w `awayTable`. W przeglądarce należy oczekiwać nieco mniej.
- Budowa: `rustup target add wasm32-unknown-unknown`, potem `npm run build:wasm`. Szczegóły w `wasm/README.md`.

### Długie plany w Rust (od wersji 1.7)

Gdy działa `dist/kernels.wasm` w wersji 1.7 lub nowszej, długie plany liczy Rust (`wasm/src/long.rs`, eksport `kz_long`). Zastępuje on etap „Składam długi plan od celu” w głównym wątku i w wątkach pomocniczych:

1. Budowa od celu jak w `builder.js`, ale druga połowa podziału może kosztować do czterech razy więcej niż jej oszacowanie. Wcześniej limit wynosił dwa razy i większość prób kończyła się ślepą uliczką, bo pierwsza połowa zabierała drugiej rzadkie sztuki. Przebiegi są krótkie i jest ich dużo, każdy z innym ziarnem.
2. Naprawa każdego planu: każde poddrzewo do 12 sztuk jest rozwiązywane dokładnie z wolnych sztuk i własnych, dla dowolnego wyniku, przy którym cały plan nadal trafia w cel. Krótsze poddrzewo zastępuje stare. Gdy cały plan mieści się w tym limicie i krótszego nie ma, plan jest udowodnienie najkrótszy.
3. Przebudowy części najlepszego planu: losowe poddrzewo (do połowy planu) jest składane od nowa przez builder z celem wyliczonym z rodzica i rodzeństwa. Przyjmowane są części krótsze albo równe, co pozwala przechodzić po planach tej samej długości.

Z Rust etap budowy dostaje 55% czasu, dokładne szukanie na starcie 25% zamiast 40%, a wąska wiązka (etap „deep”) kończy się na 80% czasu, żeby zostało miejsce na dowód. Od wersji 1.8 nie ma już wersji bez Rust (zob. niżej).

Pomiar (natywnie, ten sam kod co w WASM, jeden wątek):

| Cel | 1.6 | 1.7 |
|---|---|---|
| 105 klat z testów, prefiks 15 + sufiks 16, 2 s | 38 sztuk | 22 sztuki |
| to samo, 15 s | 38 sztuk | 18 sztuk |
| 120 losowych nakryć głowy (afiksy 0–6), 13 + 13, 15 s | 80 sztuk | 73 sztuki |
| 105 klat, baza 5 + 15 + 15, 15 s | 10 (najkrótszy) | 10 (najkrótszy) |

Dolne ograniczenie dla pierwszego celu wynosi 15 sztuk, więc plan na 18 może nie być najkrótszy. Ten etap nadal nie dowodzi optymalności poza przypadkiem z punktu 2.

### Cały planer w Rust (od wersji 1.8)

Cały planer działa w Rust skompilowanym do WebAssembly. W JavaScripcie zostały interfejs, parser zbrojowni i ofert, odmiana nazw, odkrywanie łączeń w zakładce „Odkrywaj łączenia” (`Forge.directPairs`, `Forge.explore`) oraz cienka warstwa przekazująca dane.

| Rust (`wasm/src/`) | Dawniej w JS | Rola |
|---|---|---|
| `planner.rs` | `searchPlans` w `planner.js` | cała kolejność etapów: szybki przebieg, dokładne szukanie, budowa od celu, wąska wiązka, dowody, inne kombinacje, zakupy, podobne wyniki |
| `quick.rs` | `searchPlans` w `engine.js` | szybki pierwszy przebieg: drzewa do 5 sztuk i zakup jako ostatnie łączenie |
| `forward.rs` | `forwardSearch` | dokładne szukanie od zbrojowni (z wąską wiązką) |
| `reverse.rs` | `reverseSearch`, `shortest` | szukanie od celu, zakupy z ofert i z katalogu |
| `scarce.rs` | `scarceBound` | oszacowanie z limitem sztuk |
| `long.rs` | `builder.js` | długie plany (główny wątek i wątki pomocnicze) |
| `core.rs`, `table.rs` | `closure`, `awayTable` | tabele relaksacji i odległości |
| `ctx.rs`, `host.rs`, `plan.rs` | – | postęp, wspólna pamięć wątków, plany i ich zapis JSON |

- `dist/planner.js` przygotowuje dane wejściowe, wywołuje `kz_search` i zamienia plany z Rust (kolejność post-order nad zbrojownią i lista zakupów) z powrotem w obiekty pokazywane na stronie. Każde łączenie jest przy tym jeszcze raz sprawdzane na tabelach R21 w `engine.js`.
- Częściowe wyniki (etap, liczba stanów, najlepsze plany, najbliższe wyniki, wykluczona liczba łączeń) Rust wysyła na bieżąco przez import `kz_progress`. Wspólną pamięć wątków (`sharedBest`) obsługuje przez `kz_shared`.
- `npm run build:wasm` tworzy `dist/kernels.wasm` oraz `dist/kernels-bin.js` z tymi samymi bajtami w base64. Dzięki temu planer działa także po otwarciu `index.html` z dysku, gdzie `fetch` nie może wczytać pliku `.wasm`.
- `dist/builder.js` został usunięty. Wersja JavaScript `closure`/`awayTable` oraz `builder.js` zostały tylko jako wzorce do testów (`tests/reference/`).
- Bez WebAssembly planer nie działa i pokazuje komunikat o błędzie. Wcześniej w takim przypadku liczyła wersja JavaScript.

## Sprawdzenie

`npm test` uruchamia testy macierzy, parsera, odmiany nazw, jakości, zakupów i limitów. Testy planera porównują jego wynik z pełnym przeglądem wszystkich podzbiorów dziewięciu nakryć głowy z listy R21, w tym celów wymagających 5–8 składników. Test Słonecznego Pierścienia odtwarza 20 łączeń na próbce 50 sztuk. Jeśli obok aplikacji znajduje się źródłowa lista 110 przedmiotów, testy sprawdzają także rozpoznanie każdego jej wpisu. Testy planera liczą przez `dist/kernels.wasm`, więc przed `npm test` trzeba go zbudować (`npm run build:wasm`). `tests/kernels.test.cjs` sprawdza przekazywanie tabel i długiego szukania (`kz_long`) przez pamięć WebAssembly (atrapą modułu) i porównuje `closure`/`awayTable` z Rust ze wzorcem w JavaScripcie (`tests/reference/`). `npm run test:rust` uruchamia testy natywne w Rust, w tym `wasm/tests/planner.rs` dla całego planera.

Pliki aplikacji znajdują się w `dist/`; serwer podglądu to `serve.cjs`. Publikacja statyczna wymaga tylko plików `dist/`. Zmiany w zbrojowni nie są wysyłane do hostingu.

## Do potwierdzenia w grze

BWpedia w opisie krainy Moria podaje, że łączone przedmioty muszą mieć poziom co najmniej +1. Kuźnia pozwala łączyć także przedmioty +0, tak jak wcześniejsze analizy w tym projekcie. Jeśli gra na R21 odrzuca łączenie przedmiotów +0, plany z takimi składnikami wymagają najpierw ich ulepszenia.
