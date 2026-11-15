# Kuźnia — planer łączeń BloodWars

Aplikacja przeglądarkowa po polsku, korzystająca z macierzy Morii R21 znajdujących się w tym projekcie. Bez zależności npm i bez połączenia z kontem w grze. Zbrojownia, ochrona i zapisane plany są przechowywane w localStorage; można eksportować i przywracać kopie JSON. Planer jest napisany w Rust i działa w przeglądarce jako WebAssembly.

## Uruchomienie

W tym katalogu uruchom `npm start` i otwórz http://127.0.0.1:4173. Potrzebny jest tylko Node.js; skompilowany planer (`dist/kernels.wasm`) jest w repozytorium. Inny port: zmienna `PORT`.

Można również otworzyć `dist/index.html` bez serwera. Planer wczytuje się wtedy z `dist/kernels-bin.js` (te same bajty w base64, bo `fetch` nie czyta plików z dysku), liczy w głównym wątku i może na kilka sekund zatrzymać interfejs. Z serwera planer działa w Web Workerach, także równolegle.

Potrzebna jest przeglądarka z WebAssembly (każda współczesna); bez niego planer pokazuje komunikat o błędzie.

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

## Jak działa planer

Planer ma kilka etapów, które dzielą między siebie wybrany limit czasu. Każdy plan używa osobnych egzemplarzy (identyczne sztuki są grupowane) i jest sprawdzany na tabelach R21. Różne zapisane plany to alternatywy i mogą wykorzystywać te same sztuki.

1. **Szybki przebieg.** Wszystkie drzewa do 4–5 sztuk oraz zakup dodany jako ostatnie łączenie. Daje pierwszy podgląd i najbliższe wyniki.
2. **Dokładne szukanie od zbrojowni.** Buduje wyniki, które da się faktycznie wykonać z osobnych egzemplarzy, i zwiększa liczbę składników o jeden, aż trafi w cel. Zostawia tylko wyniki, z których cel jest jeszcze osiągalny w danym limicie; ocenia to tabelą osiągalności (relaksacją, w której każdą sztukę wolno użyć wielokrotnie) liczoną łącznie dla bazy, prefiksu, sufiksu i poziomu. Dlatego pierwszy znaleziony plan jest najkrótszy, a brak planu jest dowodem, o ile obliczenia nie trafiły na limit. Na starcie dostaje 25% czasu.
3. **Długi plan od celu.** Tabele R21 działają jak drabinka: dwa sąsiednie afiksy dają afiks o jeden wyższy, więc wysokie wartości ze słabych przedmiotów wymagają liczby składników rosnącej jak ciąg Fibonacciego (kilkadziesiąt i więcej). Dokładne szukanie przestaje się wtedy mieścić w pamięci, więc do 55% czasu planer składa plan od celu:
   - osie, o które cel nie pyta, są pomijane (przy celu „prefiks + sufiks” typ to tylko para prefiks, sufiks);
   - tabela relaksacji z wolnych sztuk wycenia każdy typ, cel dzielony jest na dwie części według niej, najpierw powstaje droższa część i jej sztuki są rezerwowane, a druga część może kosztować do czterech razy więcej niż jej oszacowanie; przebiegi są krótkie i jest ich dużo, każdy z innym ziarnem;
   - naprawa: każde poddrzewo do 12 sztuk jest rozwiązywane dokładnie z wolnych sztuk i własnych, dla dowolnego wyniku, przy którym cały plan nadal trafia w cel; gdy cały plan mieści się w tym limicie i krótszego nie ma, plan jest udowodnienie najkrótszy;
   - przebudowy: losowe poddrzewo najlepszego planu (do połowy planu) jest składane od nowa z celem wyliczonym z rodzica i rodzeństwa; przyjmowane są części krótsze albo równe.
4. **Wąska wiązka.** Dokładne szukanie, które dla każdego wyniku pośredniego zachowuje tylko kilka sposobów jego wykonania (do 80% czasu). Znajduje plany na 8+ łączeń w ułamku czasu, ale nie dowodzi, że krótszego nie ma.
5. **Dowody.** Szybkie oszacowanie z limitem sztuk: dwanaście przedmiotów z najmocniejszym prefiksem lub sufiksem wolno użyć tylko raz, pozostałe dowolnie, a bazę i poziom pomija. Jeśli nawet wtedy cel jest nieosiągalny, to dowód, że się nie da; gdy oszacowanie równa się długości znalezionego planu, plan jest najkrótszy. Resztę czasu (do 90%) dostaje dokładne szukanie planów krótszych od najlepszego znanego. Szukanie od celu wstecz jest rezerwą dla bardzo długich drabinek, gdy nic innego nie znalazło planu.
6. **Inne kombinacje, zakupy, podobne wyniki.** Najkrótszy plan bez każdego z najmocniejszych typów składników; plany z zakupami (szukanie od celu z ofertami albo katalogiem, najmniej zakupów i najtańszy koszyk); gdy celu nie ma, najbliższe osiągalne wyniki.

Przy limitach od 30 min główny wątek po etapach dokładnych przeznacza resztę czasu na kolejne przebiegi długiego planu. Aplikacja zawsze podaje, do ilu łączeń krótszy plan wykluczono.

W dużych kategoriach (ok. 100 przedmiotów) granicą dokładnego szukania jest pamięć, nie czas: liczba wyników pośrednich rośnie mniej więcej stukrotnie z każdym łączeniem (w klacie z listy R21: 13,5 tys. przy 7 łączeniach, 1,26 mln przy 8). Limit 1 i 5 minut pozwala dokładnie sprawdzić do 8 łączeń, 15 s do 7. Dłuższe plany planer znajduje, ale nie dowodzi, że są najkrótsze. Porównanie podobieństwa opiera się na pozycjach w tabelach i poziomie. Przy limicie czasu lub liczby stanów lista wyników może być częściowa.

Pomiar (Node, jeden wątek, 105 klat z testów):

| Cel | Limit | Wynik |
|---|---|---|
| prefiks 15 + sufiks 16 | 2 s | 22 sztuki, krótsze wykluczone do 13 łączeń |
| prefiks 15 + sufiks 16 | 15 s | 18 sztuk, krótsze wykluczone do 13 łączeń |
| baza 5 + prefiks 15 + sufiks 15 | 15 s | 10 sztuk, potwierdzony najkrótszy (11,6 s) |

Dolne ograniczenie dla pierwszego celu wynosi 15 sztuk, więc plan na 18 może nie być najkrótszy.

### Równoległe szukanie

Główny wątek (`dist/worker.js`) wykonuje pełny planer. Pozostałe wątki (`dist/helper.js`) uruchamiają długie plany od celu, każdy z innymi ziarnami losowania, i od razu wysyłają każdy krótszy plan. Najlepsza długość planu jest wspólna dla wszystkich wątków (`SharedArrayBuffer`; `serve.cjs` wysyła w tym celu nagłówki COOP/COEP), więc każdy szuka tylko planów krótszych od najlepszego znanego. Dokładne szukanie w głównym wątku też z niej korzysta: szuka tylko planów krótszych od najlepszego znanego (przy pierwszym przejściu także równie krótkich, żeby mieć własne warianty), więc dowód, że krótszego planu nie ma, obejmuje także plan wątku pomocniczego. Druga komórka wspólnej pamięci przechowuje najmniejszą liczbę składników, jaką plan może jeszcze mieć; wątki pomocnicze kończą pracę, gdy zrówna się z najlepszym planem, a wszystkie kończą, gdy główny wątek udowodni wynik. Bez izolacji strony (np. inny hosting) wątki działają niezależnie, a wyniki są łączone na końcu. Otwarcie `index.html` bez serwera liczy w jednym wątku.

## Budowa kodu

Planer (`wasm/src/`) jest kompilowany do `dist/kernels.wasm`:

| Moduł | Rola |
|---|---|
| `planner.rs` | kolejność etapów i podział czasu |
| `quick.rs` | szybki przebieg |
| `forward.rs` | dokładne szukanie od zbrojowni i wąska wiązka |
| `long.rs` | długie plany od celu (główny wątek i wątki pomocnicze) |
| `reverse.rs` | szukanie od celu, zakupy z ofert i z katalogu |
| `scarce.rs` | oszacowanie z limitem sztuk |
| `core.rs`, `table.rs` | tabele relaksacji i odległości do celu |
| `ctx.rs`, `host.rs`, `plan.rs` | postęp, wspólna pamięć wątków, plany i ich zapis JSON |
| `lib.rs` | eksporty `kz_*` dla JavaScriptu |

W JavaScripcie (`dist/`) są interfejs (`app.js`), parser zbrojowni, odmiana nazw, reguła łączenia i odkrywanie łączeń (`engine.js`), parser ofert i warstwa przekazująca dane (`planner.js`, `kernels.js`). `planner.js` zamienia plany z Rust (kolejność post-order nad zbrojownią i lista zakupów) w obiekty pokazywane na stronie i każde łączenie sprawdza jeszcze raz na tabelach R21. Częściowe wyniki Rust wysyła na bieżąco przez import `kz_progress`, wspólną pamięć wątków obsługuje przez `kz_shared`. Szczegóły interfejsu w `wasm/README.md`.

Po zmianie kodu Rust:

```
rustup target add wasm32-unknown-unknown   # jednorazowo
npm run build:wasm                         # → dist/kernels.wasm i dist/kernels-bin.js
```

## Sprawdzenie

`npm test` uruchamia testy macierzy, parsera, odmiany nazw, jakości, zakupów i limitów. Testy planera porównują jego wynik z pełnym przeglądem wszystkich podzbiorów dziewięciu nakryć głowy z listy R21, w tym celów wymagających 5–8 składników. Test Słonecznego Pierścienia odtwarza 20 łączeń na próbce 50 sztuk; długie drabinki (40+ łączeń) muszą powstać w limicie 4 s. Jeśli obok aplikacji znajduje się źródłowa lista 110 przedmiotów, testy sprawdzają także rozpoznanie każdego jej wpisu. Testy liczą przez `dist/kernels.wasm`. `tests/kernels.test.cjs` sprawdza przekazywanie danych przez pamięć WebAssembly (atrapą modułu) i porównuje tabele relaksacji z Rust ze wzorcem w JavaScripcie (`tests/reference/`). `npm run test:rust` uruchamia testy natywne w Rust, w tym `wasm/tests/planner.rs` dla całego planera. `node wasm/bench.cjs [ms] [cel]` mierzy planer na 105 klatach z testów.

Pliki aplikacji znajdują się w `dist/`; serwer podglądu to `serve.cjs`. Publikacja statyczna wymaga tylko plików `dist/` (łącznie z `kernels.wasm` i `kernels-bin.js`). Zmiany w zbrojowni nie są wysyłane do hostingu.

## Do potwierdzenia w grze

BWpedia w opisie krainy Moria podaje, że łączone przedmioty muszą mieć poziom co najmniej +1. Kuźnia pozwala łączyć także przedmioty +0, tak jak wcześniejsze analizy w tym projekcie. Jeśli gra na R21 odrzuca łączenie przedmiotów +0, plany z takimi składnikami wymagają najpierw ich ulepszenia.
