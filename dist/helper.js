// A helper thread: long-plan searches with its own seeds, in Rust (wasm/src/long.rs:
// builder, exact repair of subtrees, rebuilds of parts). It shares the best plan length
// with the other threads (SharedArrayBuffer when the page is isolated) and sends every
// shorter plan to the page as soon as it finds one.
importScripts('data.js', 'engine.js', 'kernels.js', 'planner.js');
Forge.init(FORGE_DATA);
const kernels = ForgeKernels.load('kernels.wasm');
onmessage = async ({ data }) => {
  const started = performance.now();
  await kernels;
  const { inventory, target, maxLeaves, budget, seed, step, shared } = data;
  const best = shared ? new Int32Array(shared) : null;
  const read = () => { const value = best ? Atomics.load(best, 0) : 0; return value > 0 ? value : Infinity; };
  // The fewest ingredients a plan can still have, proven by the main thread's exact search.
  const floor = () => best && best.length > 1 ? Atomics.load(best, 1) : 0;
  const publish = count => {
    if (!best) return;
    for (let value = Atomics.load(best, 0); value === 0 || count < value; value = Atomics.load(best, 0)) {
      if (Atomics.compareExchange(best, 0, value, count) === value) break;
    }
  };
  const compatible = x => !x.protected && x.slot === target.slot && x.legendary === target.legendary && x.level <= 17;
  const stock = [...new Map(inventory.filter(compatible).map(x => [x.id, x])).values()];
  let own = Infinity;
  const options = {
    // The time spent loading the kernels counts against the limit.
    deadline: started + budget, seed, step, maxLeaves,
    bound: () => Math.min(own, read()), floor,
    onPlan: plan => { own = plan.count; publish(plan.count); postMessage({ type: 'plan', plan, seed }); }
  };
  try {
    if (!ForgePlanner.longSearch(stock, target, options)) throw new Error('Planer Rust/WASM niedostępny.');
    postMessage({ type: 'done', runs: 1, settled: performance.now() < options.deadline });
  } catch (error) { postMessage({ type: 'error', message: error.message }); }
};
