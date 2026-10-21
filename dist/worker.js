importScripts('data.js', 'engine.js');
Forge.init(FORGE_DATA);
onmessage = event => {
  const { inventory, target, options } = event.data;
  try {
    const result = Forge.searchPlans(inventory, target, options, progress => postMessage({ type: 'progress', ...progress }));
    postMessage({ type: 'done', result });
  } catch (error) { postMessage({ type: 'error', message: error.message }); }
};
