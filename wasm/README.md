# Planer w Rust → WebAssembly

Cały planer Kuźni. Opis etapów w głównym `README.md`, sekcja „Jak działa planer”.

| Moduł | Rola |
|---|---|
| `planner.rs` | kolejność etapów i podział czasu (`planner::search`) |
| `quick.rs` | szybki przebieg: drzewa do 5 sztuk i zakup jako ostatnie łączenie |
| `forward.rs` | dokładne szukanie od zbrojowni, także wąską wiązką |
| `long.rs` | długie plany: budowa od celu, dokładna naprawa poddrzew do 12 sztuk, przebudowy części najlepszego planu |
| `reverse.rs` | szukanie od celu, zakupy z ofert i z katalogu, `shortest` |
| `scarce.rs` | oszacowanie z limitem sztuk |
| `core.rs` | `closure` (relaksacja baza, prefiks, sufiks, poziom) i `away` (relaksowana odległość od celu) |
| `table.rs` | budowa i odczyt tabeli relaksacji |
| `ctx.rs` | stan jednego przebiegu: postęp, liczniki stanów, pamięć podręczna etapów |
| `host.rs` | importy strony (`kz_now`, `kz_shared`, `kz_progress`) i ich natywne odpowiedniki |
| `plan.rs` | plany, klucze receptur i koszyków, zapis JSON |
| `lib.rs` | eksporty C `kz_*` |

`src/lib.rs` udostępnia zwykłe eksporty C (`kz_*`), bez `wasm-bindgen` i bez zależności. Wejścia i wyjścia przechodzą przez pamięć liniową, a obsługuje to `dist/kernels.js`. Każdy worker ma własną instancję.

## Eksporty

### `kz_search`, `kz_quick`, `kz_scarce`

Cały planer, sam szybki przebieg i samo oszacowanie z limitem sztuk, na tabelach z ostatniego `kz_tables`. Wejście to tablica f64 w pamięci liniowej (układ opisany przy funkcjach w `lib.rs`); odpowiedź `kz_search`/`kz_quick` to JSON pod `kz_out_ptr`. Plan ma postać `{"o":[post-order],"b":[zakupy]}`: liść ≥ 0 to indeks sztuki, -1 łączy dwie poprzednie wartości, -2 - k to zakup k (`[oferta, baza, prefiks, sufiks, poziom, cena]`, oferta -1 = katalog).

### `kz_long`

Długie plany dla wątków pomocniczych. `kz_long(items, n, base, prefix, suffix, min_level, max_leaves, seed, step, deadline)`: `items` to `n` × 4 i32 (baza, prefiks, sufiks, poziom), oś celu `i32::MIN` oznacza dowolną wartość, a -1 brak afiksu. Zwraca liczbę wartości planu w zapisie post-order, odczytywanego przez `kz_long_ptr`, albo 0.

### `kz_closure`, `kz_away`

Same tabele relaksacji i odległości (używane przez testy zgodności ze wzorcem w JS). `kz_away` liczy na ostatniej tabeli `kz_closure` i zwraca kod 2 przy innym `top`; `kernels.js` odrzuca tabelę, która nie jest ostatnią zbudowaną.

### Importy z `env`

- `kz_now()`: `performance.now()`.
- `kz_shared(op, wartość)`: wspólna pamięć wątków — 0 odczyt najlepszego planu, 1 obniżenie go, 2 podniesienie udowodnionego minimum.
- `kz_progress(ptr, len)`: częściowe wyniki w JSON (etap, stany, plany, najbliższe wyniki, wykluczona liczba łączeń).
- `kz_bound()`, `kz_floor()`, `kz_plan(ptr, len)`: dla `kz_long` — górna granica (najlepszy plan wszystkich wątków, 0 = dowolny), udowodnione minimum i każdy lepszy plan od razu po znalezieniu.

`dist/kernels.js` dostarcza wszystkie te importy.

## Budowa

```
rustup target add wasm32-unknown-unknown   # jednorazowo
npm run build:wasm                         # → dist/kernels.wasm i dist/kernels-bin.js
npm test                                   # testy aplikacji przez WASM
npm run test:rust                          # testy natywne
```

`dist/kernels-bin.js` zawiera te same bajty w base64 dla strony otwartej z dysku. Do publikacji wgraj cały katalog `dist/`, łącznie z `kernels.wasm` i `kernels-bin.js`.

## Sprawdzenie

- `npm run test:rust` (`cargo test`): eksporty `kz_*` wywoływane tak jak z `kernels.js` (wyrównanie buforów, pola wyników, kod 2 dla innego `top`, przerwanie po czasie, `kz_long`), testy jednostkowe `long.rs` oraz `tests/planner.rs`, cały planer natywnie na tabelach w kształcie R21 (plan z dowodem, cel nieosiągalny, zakup z oferty, wspólna pamięć i postęp).
- `npm test`: `tests/engine.test.cjs` sprawdza cały planer przez `kernels.wasm`; `tests/kernels.test.cjs` porównuje tabele z WASM ze wzorcem w JS (`tests/reference/kernels.cjs`) dla 24 zbrojowni (różne sloty, w tym bez prefiksu lub sufiksu, różne poziomy i limity), sprawdza przerwanie po czasie i warstwę `kernels.js` na atrapie modułu (`tests/mock-kernels.cjs`).
- `node wasm/bench.cjs 15000 "[null,15,16]"`: pomiar planera na trudnym celu (105 klat z testów).
- `cargo run --release --manifest-path wasm/Cargo.toml --example long -- problem.txt [ms] [ziarno]`: natywny przebieg długiego szukania na problemie zapisanym w pliku (format w `examples/long.rs`); każdy lepszy plan jest wypisywany wraz z czasem.
- `npm run replay:wasm -- <katalog>`: natywne odtworzenie nagranych wywołań `closure`/`away` i porównanie bajt w bajt (format nagrań w `examples/replay.rs`; nagrania nie są w repozytorium).

## Gwarancje

- `closure` i `away` dają te same tablice co wzorzec w JS (`tests/reference/kernels.cjs`), łącznie z kolejnością wpisów, przerwami na limit czasu (`now() > deadline`, co 16 wpisów w `closure` i co 64 w `away`) i wartością 255 jako „nieosiągalne”.
- Jedyny blok `unsafe` w obliczeniach to odczyt bez sprawdzania granic w pętli `away`. Jego indeksy pochodzą z tabeli zbudowanej przez `closure`.
- Każdy plan z Rust jest w JS składany od nowa regułą łączenia z `engine.js` i odrzucany, jeśli nie trafia w cel.
