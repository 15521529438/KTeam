import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

test('侧栏原生模块仅导出 Node-API 初始化函数，普通 Node 不能重复加载或调用',
  {skip: process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 120_000}, async () => {
    const {buildVoiceDisclosure} = await import(new URL('../../scripts/pack-mac-personal.mjs', import.meta.url).href);
    const point = fileURLToPath(new URL('../../desktop/point-ask', import.meta.url));
    const folder = mkdtempSync(join(tmpdir(), 'kteam-host-disclosure-'));
    try {
      const addon = join(folder, 'voice-disclosure.node');
      buildVoiceDisclosure(point, addon);
      const symbols = execFileSync('xcrun', ['nm', '-gUj', addon], {encoding:'utf8'});
      assert.deepEqual(symbols.trim().split('\n').sort(),
        ['_napi_register_module_v1', '_node_api_module_get_api_version_v1']);
      const require = createRequire(import.meta.url);
      for (let attempt = 0; attempt < 2; attempt++) {
        assert.throws(() => require(addon), {code:'ERR_KTEAM_HOST'});
        assert.equal(require.cache[addon], undefined);
      }
    } finally {
      rmSync(folder, {recursive:true, force:true});
    }
  });
