importScripts('data.js', 'engine.js', 'kernels.js', 'planner.js');
Forge.init(FORGE_DATA);
// The planner itself is Rust compiled to WebAssembly (kernels.wasm).
const kernels = ForgeKernels.load('kernels.wasm').then(K => {
  if (!K.ready) console.error(`Kuźnia: nie udało się wczytać planera Rust/WASM (${K.error?.message || 'brak pliku'})`);
});
onmessage = async event => {
  const { inventory, target, options, shared } = event.data;
  await kernels;
  // The best plan length shared with helper threads, when the page can share memory.
  if (shared) options.sharedBest = new Int32Array(shared);
  try {
    const result = ForgePlanner.searchPlans(inventory, target, options, progress => postMessage({ type: 'progress', ...progress }));
    result.kernels = 'wasm';
    postMessage({ type: 'done', result });
  } catch (error) { postMessage({ type: 'error', message: error.message }); }
};
