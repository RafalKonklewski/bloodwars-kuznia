# Jądra planera w Rust → WebAssembly

`src/core.rs` to wierne przeniesienie dwóch funkcji z `dist/planner.js`:

| Rust | JavaScript | Rola |
|---|---|---|
| `core::closure` | `closure()` | relaksacja (baza, prefiks, sufiks, poziom): najmniejsza liczba składników dla każdego wyniku |
| `core::away` | `awayTable()` | relaksowana odległość każdego wyniku od celu, używana do przycinania dokładnego szukania |

`src/long.rs` (od 1.7) to długie plany ze zbrojowni: budowa od celu (port dawnego `dist/builder.js` z luźniejszym limitem drugiej połowy), dokładna naprawa poddrzew do 12 sztuk i przebudowy części najlepszego planu. Opis w głównym `README.md`, sekcja „Długie plany w Rust”.

Od 1.8 w Rust jest cały planer: `planner.rs` (kolejność etapów), `quick.rs`, `forward.rs`, `reverse.rs`, `scarce.rs`, `table.rs`, a także `ctx.rs`, `host.rs` i `plan.rs` (postęp, wspólna pamięć, plany). Opis w głównym `README.md`, sekcja „Cały planer w Rust”.

### `kz_search`, `kz_quick`, `kz_scarce`

Wejście to tablica f64 w pamięci liniowej (układ opisany przy funkcjach w `lib.rs`), a odpowiedź `kz_search`/`kz_quick` to JSON pod `kz_out_ptr`. Plan ma postać `{"o":[post-order],"b":[zakupy]}`: liść ≥ 0 to indeks sztuki, -1 łączy dwie poprzednie wartości, -2 - k to zakup k (`[oferta, baza, prefiks, sufiks, poziom, cena]`, oferta -1 = katalog). Importy z `env`: `kz_shared(op, wartość)` (0 odczyt najlepszego planu, 1 obniżenie go, 2 podniesienie udowodnionego minimum) i `kz_progress(ptr, len)` (częściowe wyniki w JSON).

`src/lib.rs` udostępnia je jako zwykłe eksporty C (`kz_*`), bez `wasm-bindgen` i bez zależności. Wejścia i wyjścia przechodzą przez pamięć liniową, a obsługuje to `dist/kernels.js`. Każdy worker ma własną instancję.

### `kz_long`

`kz_long(items, n, base, prefix, suffix, min_level, max_leaves, seed, step, deadline)`: `items` to `n` × 4 i32 (baza, prefiks, sufiks, poziom), oś celu `i32::MIN` oznacza dowolną wartość, a -1 brak afiksu. Zwraca liczbę wartości planu w zapisie post-order (liść = indeks sztuki, -1 = połączenie dwóch poprzednich), odczytywanego przez `kz_long_ptr`, albo 0. Moduł importuje z `env`, oprócz `kz_now`:

- `kz_bound()`: szukane są tylko plany krótsze od tej liczby sztuk (0 = dowolne); to najlepszy plan wszystkich wątków.
- `kz_floor()`: najmniejsza liczba sztuk, jaką plan może jeszcze mieć (dowód z dokładnego szukania); gdy limit spadnie poniżej, szukanie kończy się.
- `kz_plan(ptr, len)`: każdy lepszy plan od razu po znalezieniu.

`dist/kernels.js` dostarcza wszystkie te importy.

## Budowa

```
rustup target add wasm32-unknown-unknown   # jednorazowo
npm run build:wasm                         # → dist/kernels.wasm i dist/kernels-bin.js
npm test                                   # testy planera przez WASM + porównanie z JS
```

Do publikacji wgraj cały katalog `dist/`, łącznie z `kernels.wasm` i `kernels-bin.js`. Bez nich planer nie działa.

## Sprawdzenie zgodności i szybkości

- `cargo test --manifest-path wasm/Cargo.toml`: test eksportów `kz_*` wywoływanych tak jak z `kernels.js`, czyli wyrównanie buforów, pola wyników, kod 2 dla innego `top` i przerwanie po czasie, oraz `kz_long` (poprawny plan, cel nieosiągalny bez straty czasu) i testy jednostkowe `long.rs`.
- `npm test`: `tests/engine.test.cjs` sprawdza cały planer przez `kernels.wasm`; `tests/kernels.test.cjs` porównuje tabele z WASM ze wzorcem w JS (`tests/reference/kernels.cjs`) dla 24 zbrojowni (różne sloty, w tym bez prefiksu lub sufiksu, różne poziomy i limity), sprawdza przerwanie po czasie i warstwę `kernels.js` na atrapie modułu (`tests/mock-kernels.cjs`).
- `npm run test:rust` (`cargo test`): także `tests/planner.rs`, cały planer natywnie na tabelach w kształcie R21 (plan z dowodem, cel nieosiągalny, zakup z oferty, wspólna pamięć i postęp).
- `node wasm/bench.cjs 15000 "[null,15,16]"`: ten sam trudny cel (105 klat z testów) z jądrami i bez nich.
- `cargo run --release --manifest-path wasm/Cargo.toml --example long -- problem.txt [ms] [ziarno]`: natywny przebieg długiego szukania na problemie zapisanym w pliku (format w `examples/long.rs`); każdy lepszy plan jest wypisywany wraz z czasem.
- `npm run replay:wasm -- <katalog>`: natywne odtworzenie nagranych wywołań i porównanie bajt w bajt. Nagrania (format w `examples/replay.rs`) tworzyła tymczasowa instrumentacja `planner.js` i nie są w repozytorium.

## Gwarancje

- Kolejność rozliczania wpisów, przerwy na limit czasu (`now() > deadline`, co 16 wpisów w `closure` i co 64 w `away`) oraz wartości 255 jako „nieosiągalne” są takie same jak w JS. Dlatego reszta planera nie widzi różnicy.
- Jedyny blok `unsafe` w obliczeniach to odczyt bez sprawdzania granic w pętli `away`. Jego indeksy pochodzą z tabeli zbudowanej przez `closure` w Rust. `kz_away` odrzuca (kod 2 → JS liczy sam) wywołanie z innym `top` niż ostatnia tabela, a `kernels.js` odrzuca tabelę, która nie jest ostatnią zbudowaną.
