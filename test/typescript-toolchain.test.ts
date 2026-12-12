// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The two compilers: `@typescript/native` (TypeScript 7) runs typecheck and build,
// `typescript` (the TypeScript 6.0 API package) serves typescript-eslint. npm can
// link node_modules/.bin/tsc to the TypeScript 6 compiler that package installs
// beside it, so the scripts start the TypeScript 7 binary by path.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const require = createRequire(join(process.cwd(), 'package.json'));
const NATIVE_TSC = 'node_modules/@typescript/native/bin/tsc';

void describe('TypeScript toolchain', () => {
  void it('runs typecheck and build with the TypeScript 7 binary by path', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf-8')) as {
      scripts: Record<string, string>;
    };
    assert.match(pkg.scripts['typecheck'] ?? '', new RegExp(`^node ${NATIVE_TSC} `));
    assert.match(pkg.scripts['build'] ?? '', new RegExp(`^node ${NATIVE_TSC} `));
    const out = spawnSync(process.execPath, [NATIVE_TSC, '-v'], { encoding: 'utf-8' });
    assert.equal(out.status, 0);
    assert.match(out.stdout, /Version 7\./);
  });

  void it(
    'links node_modules/.bin/tsc to TypeScript 7',
    { skip: process.platform === 'win32' },
    () => {
      assert.equal(realpathSync('node_modules/.bin/tsc'), realpathSync(NATIVE_TSC));
    },
  );

  void it('serves the TypeScript 6.0 API under the typescript name', () => {
    const ts = require('typescript') as { version: string };
    assert.match(ts.version, /^6\.0\./);
  });
});
