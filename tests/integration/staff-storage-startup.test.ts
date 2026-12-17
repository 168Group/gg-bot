import { copyFile, cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { storageStartup } from '../../apps/bot/src/storage-startup.js';
import { localPocketBase } from '../../scripts/local-pocketbase.js';

it('waits for authenticated readiness across a PocketBase hook load failure and restart', async () => {
  const directory = await mkdtemp(`${tmpdir()}/omo-hook-fixture-`);
  const hooksDirectory = `${directory}/pb_hooks`, guildId = '100000000000000001', key = 'a'.repeat(64);
  // Use public health to start a deliberately broken fixture. Only the authenticated route should fail.
  await cp('infra/pocketbase/pb_hooks', hooksDirectory, { recursive: true });
  await writeFile(`${hooksDirectory}/installation.js`, `module.exports.config = () => (${JSON.stringify({ guild: guildId, key })});`);
  await writeFile(`${hooksDirectory}/operations.js`, 'throw new Error("fixture module load failure");');
  const pb = await localPocketBase({ directory, hooksDirectory, guildId, key, envBinding: false });
  const store = pb.driver.scope(guildId);
  const warning = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await expect(store.ready()).rejects.toMatchObject({ statusCode: 400, code: 'STORAGE_ACCESS' });
    const wait = storageStartup(900000, true);
    let calls = 0;
    await wait('Fixture storage', async () => {
      calls++;
      try { await store.ready(); }
      catch (error) {
        if (calls !== 1) throw new Error('Fixture did not recover.', { cause: error });
        await copyFile('infra/pocketbase/pb_hooks/operations.js', `${hooksDirectory}/operations.js`);
        await pb.restart();
        throw error;
      }
    });
    expect(calls).toBe(2);
    expect(warning).toHaveBeenCalledOnce();
    const release = await pb.driver.singleton(guildId, vi.fn());
    await release();
  } finally {
    warning.mockRestore();
    await pb.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
