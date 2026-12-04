import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {after, before, test} from 'node:test';

const windows = process.platform === 'win32';
const root = fileURLToPath(new URL('../', import.meta.url));
let temporary, runner;

before(() => {
  if (!windows) return;
  temporary = mkdtempSync(join(tmpdir(), 'todayis-media-test-'));
  runner = join(temporary, 'MediaHostTests.exe');
  const frameworkRoot = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET');
  const framework = ['Framework64', 'Framework'].map(dir => join(frameworkRoot, dir, 'v4.0.30319'))
    .find(dir => existsSync(join(dir, 'csc.exe')));
  assert.ok(framework, '.NET Framework C# compiler is required');
  execFileSync(join(framework, 'csc.exe'), [
    '/nologo', '/target:exe', '/main:MediaHostTests', '/out:' + runner,
    '/r:System.Web.Extensions.dll', '/r:System.Drawing.dll',
    resolve(root, 'MediaHost.cs'), resolve(root, 'tests/MediaHostTests.cs'),
  ], {encoding: 'utf8'});
  // Also compile against the real Windows metadata to catch API/type mismatches.
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    resolve(root, 'install.ps1'), '-BuildOnly', join(temporary, 'MediaHost.exe')], {encoding: 'utf8'});
});

after(() => { if (temporary) rmSync(temporary, {recursive: true, force: true}); });

for (const scenario of ['resume', 'closed', 'empty', 'rejected', 'disabled', 'stale', 'explicit', 'same-app', 'external']) {
  test('native session selection: ' + scenario, {skip: !windows}, () => {
    const output = execFileSync(runner, [scenario], {encoding: 'utf8'});
    assert.match(output, new RegExp('PASS ' + scenario));
  });
}
