import { readFileSync, writeFileSync } from 'node:fs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const moduleBody = source => source.replace(/^import .*;\r?\n/gm, '').replace(/^export /gm, '');
const core = moduleBody(read('../src/inventory-write.mjs'));
const routes = moduleBody(read('../src/inventory-write-routes.mjs'));
const names = 'callInventoryWriteTool, inventoryToolsFor, inventoryWriteRoute, inventoryWriteTarget';
const bundle = `const { ${names} } = (() => {
  const { confirmInventoryWrite, getInventoryDraft, InventoryWriteError, prepareInventoryWrite } = (() => {
${core}
    return { confirmInventoryWrite, getInventoryDraft, InventoryWriteError, prepareInventoryWrite };
  })();
${routes}
  return { ${names} };
})();
${read('../production/worker.mjs').replace(/^import .*;\r?\n/, '')}`;

writeFileSync(new URL('../backups/worker-write-candidate.mjs', import.meta.url), bundle);
