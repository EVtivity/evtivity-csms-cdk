// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { load } from 'js-yaml';
import { buildApp } from '../lib/build-app.js';
import { loadConfig } from '../lib/config/load.js';
import * as scripts from '../lib/db-job-scripts.js';

const CDK_CONTEXT = (
  JSON.parse(readFileSync('cdk.json', 'utf8')) as { context: Record<string, unknown> }
).context;

/** The environment of every job container that applies settings, from dev.yaml plus `local`. */
function jobEnvironments(local: string): Record<string, unknown>[] {
  const dir = mkdtempSync(join(tmpdir(), 'evt-dbjob-'));
  const base = load(readFileSync('config/dev.yaml', 'utf-8')) as Record<string, unknown>;
  writeFileSync(join(dir, 'dev.yaml'), JSON.stringify(base));
  writeFileSync(join(dir, 'dev.local.yaml'), local);
  const config = loadConfig('dev', dir);
  const app = new App({ context: { ...CDK_CONTEXT, 'aws:cdk:bundling-stacks': [] } });
  const stacks = buildApp(app, config, '2026-01-01');
  const tasks = Template.fromStack(stacks.app).findResources('AWS::ECS::TaskDefinition');
  const envs: Record<string, unknown>[] = [];
  for (const task of Object.values(tasks)) {
    const props = task['Properties'] as {
      ContainerDefinitions: { Environment?: { Name: string; Value: unknown }[] }[];
    };
    for (const container of props.ContainerDefinitions) {
      const env = Object.fromEntries((container.Environment ?? []).map((e) => [e.Name, e.Value]));
      if ('SETTINGS_JSON' in env) envs.push(env);
    }
  }
  if (envs.length === 0) throw new Error('no task definition carries SETTINGS_JSON');
  return envs;
}

/** The environment of the database job container, synthesized from dev.yaml plus `local`. */
function dbJobEnvironment(local: string): Record<string, unknown> {
  const [env] = jobEnvironments(local);
  if (env == null) throw new Error('no task definition carries SETTINGS_JSON');
  return env;
}

/**
 * Resolves the CloudFormation value of SETTINGS_JSON. Cross-stack references
 * (the bucket name) become a placeholder string.
 */
function resolveText(value: unknown): string {
  if (typeof value === 'string') return value;
  const join = (value as { 'Fn::Join'?: [string, unknown[]] })['Fn::Join'];
  if (join == null) return 'token';
  return join[1].map((part) => resolveText(part)).join(join[0]);
}

void describe('database job scripts', () => {
  // The settings job writes only deployment settings: SETTINGS_JSON carries the
  // mobile app lists as JSON arrays and leaves out every setting the CSMS owns.
  void it('passes only deployment settings to the apply script', () => {
    const env = dbJobEnvironment(
      'appSettings:\n  mobile.app.urlSchemes: [evtivity, acme]\n' +
        '  mobile.app.androidPackageNames: [com.evtivity.driver]\n' +
        '  guest.startsPerIpPerHour: 10\n' +
        '  company.currency: EUR\n  security.mfa.required: all\n  stationUnits.enabled: false\n',
    );
    assert.equal('SEED_SETTINGS_JS' in env, false);
    const stored = JSON.parse(resolveText(env['SETTINGS_JSON'])) as Record<string, unknown>;
    assert.deepEqual(stored['mobile.app.urlSchemes'], ['evtivity', 'acme']);
    assert.deepEqual(stored['mobile.app.androidPackageNames'], ['com.evtivity.driver']);
    assert.equal(stored['guest.startsPerIpPerHour'], 10);
    assert.ok('s3.bucket' in stored);
    for (const key of ['company.currency', 'security.mfa.required', 'stationUnits.enabled']) {
      assert.equal(key in stored, false, `${key} is passed`);
    }
  });

  // The settings the config sets that the CSMS owns never reach SETTINGS_JSON, so both jobs
  // pass their names (never values) for the apply script to log and record as ignored.
  void it('passes the ignored setting names, and no value, to the database and demo jobs', () => {
    const envs = jobEnvironments(
      'seedDemo:\n  enabled: true\npayments:\n  allowSimulatedProvider: true\n' +
        'appSettings:\n  company.name: Secret Name Co\n  security.mfa.required: all\n' +
        '  guest.startsPerIpPerHour: 10\n',
    );
    assert.equal(envs.length, 2, 'the database job and the demo job');
    for (const env of envs) {
      const text = resolveText(env['SETTINGS_IGNORED_JSON']);
      assert.deepEqual(JSON.parse(text), ['company.name', 'security.mfa.required']);
      for (const value of ['Secret Name Co', 'all', '10']) assert.ok(!text.includes(value));
    }
    const [none] = jobEnvironments('appSettings:\n  guest.startsPerIpPerHour: 10\n');
    assert.deepEqual(JSON.parse(resolveText(none?.['SETTINGS_IGNORED_JSON'])), []);
  });

  // postgres.js 4 leaves parameter types to the server without infer, and the payment
  // provider switch counts unnamed connections as processes of an old release.
  void it('names every database connection of the job scripts and infers parameter types', () => {
    for (const script of [
      scripts.BOOTSTRAP_JS,
      scripts.SIMULATOR_TARGETS_JS,
      scripts.SEED_DEMO_POST_JS,
    ]) {
      const calls = script.match(/postgres\([^)]*\{[^}]*\{[^}]*\}[^}]*\}\)/g) ?? [];
      assert.equal(
        calls.length,
        (script.match(/postgres\(/g) ?? []).length,
        'a postgres() call without options',
      );
      for (const call of calls) {
        assert.match(call, /infer: true/);
        assert.match(call, /application_name: 'evtivity-db-job'/);
      }
    }
  });

  // The database job and the demo job apply the settings with the CSMS script of the
  // migrate image, never an inline copy.
  void it('runs the shared apply script', () => {
    assert.equal(scripts.APPLY_SETTINGS_SH, 'node /app/scripts/apply-config-settings.mjs');
    assert.ok(scripts.DB_JOB_SH.split('\n').includes(scripts.APPLY_SETTINGS_SH));
    assert.equal('SEED_SETTINGS_JS' in scripts, false);
    assert.doesNotMatch(scripts.DB_JOB_SH + scripts.SEED_DEMO_SH, /SEED_SETTINGS_JS/);
  });

  // The CSMS seed only adds missing settings (it never overwrites), so the
  // demo job keeps no settings save/restore around it. The configured
  // settings are applied again after the seed.
  void it('runs the demo seed without a settings snapshot, then the configured settings', () => {
    const steps = scripts.SEED_DEMO_SH.split('\n');
    const seed = steps.indexOf('SEED_DEMO=true npm run seed');
    const settings = steps.indexOf(scripts.APPLY_SETTINGS_SH);
    assert.ok(seed >= 0, 'demo job runs the seed');
    assert.ok(settings > seed, 'configured settings are applied after the seed');
    assert.doesNotMatch(scripts.SEED_DEMO_SH, /SNAPSHOT/);
    assert.equal('SETTINGS_SNAPSHOT_JS' in scripts, false);
  });
});
