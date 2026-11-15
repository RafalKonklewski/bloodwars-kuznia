//! The page's side of the planner: clock, memory shared with other threads and news of
//! partial results. In WebAssembly these are imports from `env` (`dist/kernels.js`);
//! natively (tests, examples) they are local stand-ins.

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    /// `performance.now()` supplied by the page, in milliseconds.
    fn kz_now() -> f64;
    /// Memory shared with other threads (`sharedBest`): op 0 reads the best plan size
    /// (0 = none), 1 lowers it to `value`, 2 raises the proven floor to `value`.
    fn kz_shared(op: i32, value: i32) -> i32;
    /// A partial result of the running search, as JSON (`len` bytes at `ptr`).
    fn kz_progress(ptr: *const u8, len: usize);
}

#[cfg(target_arch = "wasm32")]
pub fn now() -> f64 { unsafe { kz_now() } }
#[cfg(target_arch = "wasm32")]
pub fn shared(op: i32, value: i32) -> i32 { unsafe { kz_shared(op, value) } }
#[cfg(target_arch = "wasm32")]
pub fn progress(json: &str) { unsafe { kz_progress(json.as_ptr(), json.len()) } }

#[cfg(not(target_arch = "wasm32"))]
pub fn now() -> f64 {
    use std::sync::OnceLock;
    use std::time::Instant;
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}

#[cfg(not(target_arch = "wasm32"))]
thread_local! {
    /// Natively: the shared pair of a test (None = no other threads), and the progress log.
    pub static SHARED: std::cell::RefCell<Option<[i32; 2]>> = const { std::cell::RefCell::new(None) };
    pub static PROGRESS: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(not(target_arch = "wasm32"))]
pub fn shared(op: i32, value: i32) -> i32 {
    SHARED.with(|s| {
        let mut s = s.borrow_mut();
        let Some(pair) = s.as_mut() else { return 0 };
        match op {
            0 => pair[0],
            1 => { if pair[0] == 0 || value < pair[0] { pair[0] = value; } 0 }
            _ => { if value > pair[1] { pair[1] = value; } 0 }
        }
    })
}

#[cfg(not(target_arch = "wasm32"))]
pub fn progress(json: &str) { PROGRESS.with(|p| p.borrow_mut().push(json.to_string())); }
