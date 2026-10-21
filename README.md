# Kuźnia — planer łączeń BloodWars

Aplikacja przeglądarkowa po polsku, korzystająca z macierzy Morii R21 znajdujących się w tym projekcie. Bez zależności npm i bez połączenia z kontem w grze. Zbrojownia, ochrona i zapisane plany są przechowywane w localStorage; można eksportować i przywracać kopie JSON.

## Uruchomienie

W tym katalogu uruchom `npm start` i otwórz http://127.0.0.1:4173. Potrzebny jest Node.js. Można również otworzyć `dist/index.html` bez serwera; wówczas planer liczy w głównym wątku i może na kilka sekund zatrzymać interfejs. Serwer uruchamia planer w Web Workerze.

## Możliwości

- Import tekstu z gry, półek i zwykłej listy nazw; pliki TXT; podgląd nierozpoznanych wierszy. Duplikaty to odrębne egzemplarze.
- Odkrywanie wszystkich bezpośrednich par: karty lub lista, kategorie, szukanie nazw i afiksów, sortowanie.
- Ochrona cennych egzemplarzy przed automatycznym planowaniem.
- Planer dowolnego celu lub samego afiksu: wszystkie układy drzew do 2–5 składników, bez ponownego użycia egzemplarza. Maks. 7 s i 75 000 stanów; komunikat informuje o niepełnym wyszukiwaniu. Do 120 wariantów na grupę.
- Jeden zakup dodawany w ostatnim kroku; jego poziom jest konfigurowalny. Wcześniejsze poddrzewa wykorzystują wyłącznie posiadane egzemplarze. Zakupy w innych miejscach drzewa i wiele zakupów nie są przeszukiwane.
- Ręczne porównanie pary, również przedmiotów spoza zbrojowni; podgląd utraty afiksów i jakości.
- Drzewo i instrukcja krok po kroku, zapis planów, kopiowanie instrukcji i tabele wszystkich kategorii.

## Reguły i zakres

Reguły poziomów i utraty afiksów: [BWpedia — Studnia Dusz](https://wiki.bloodwars.pl/index.php?title=Studnia_Dusz). Tabele R21: istniejący plik `../analiza-r21/dane/merge-tables-0.json` z publicznej [spawarki Sanguis](https://sanguis.app/spawarka-itemow), skopiowany do `dist/data.js`. Pochodzenie i korekty komórek są zachowane w metadanych. Tabele nie są automatycznie aktualizowane.

Obsługiwane są zwykłe, dobre i doskonałe przedmioty oraz ich legendarne odpowiedniki. Nie można łączyć dwóch Doskonałych +5. Epickie i starożytne można rozpoznać i zachować na liście, ale są wyłączone z łączeń Studni Dusz. Nie wyliczamy statystyk postaci, mana/nanita, cen ani ofert aukcyjnych. Liczba kamieni przemiany równa się liczbie łączeń.

Przechowywanie jednego reprezentanta stanu dotyczy tego samego zestawu fizycznych składników, wynikowych afiksów i poziomu. Zachowane są również niższe poziomy, ponieważ ograniczenie dwóch Doskonałych +5 może zmienić dostępność dalszego łączenia. Różne zapisane plany mogą zużywać te same egzemplarze — są alternatywami.

## Sprawdzenie

`npm test` uruchamia testy macierzy, parsera, odmiany nazw, znanych receptur, jakości, fizycznych duplikatów, ochrony, zakupów, zrównoważonych drzew i limitów. Jeśli obok aplikacji istnieje źródłowa lista 110 przedmiotów, sprawdzana jest również zgodność rozpoznania każdego jej wpisu.

Pliki aplikacji znajdują się w `dist/`; serwer podglądu to `serve.cjs`. Publikacja statyczna wymaga tylko plików `dist/`. Zmiany w zbrojowni nie są wysyłane do hostingu.
