// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The OCPP server's Local Controller CA signer refuses a controller name that
// is a host the CSMS serves. It reads those hosts from its own environment, so
// the ocpp task gets the same station TLS and OCPI addresses as api and ocpi.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { buildApp } from '../lib/build-app.js';
import { loadConfig } from '../lib/config/load.js';
import { configSchema } from '../lib/config/schema.js';

const CDK_CONTEXT = (
  JSON.parse(readFileSync('cdk.json', 'utf8')) as { context: Record<string, unknown> }
).context;

type Env = Record<string, unknown>;

function containerEnvs(ocpiEnabled: boolean): Env[] {
  const config = structuredClone(loadConfig('dev', 'config', { includeLocal: false }));
  config.services.ocpi.enabled = ocpiEnabled;
  const app = new App({ context: { ...CDK_CONTEXT, 'aws:cdk:bundling-stacks': [] } });
  const stacks = buildApp(app, configSchema.parse(config), '2026-01-01');
  const envs: Env[] = [];
  for (const task of Object.values(
    Template.fromStack(stacks.app).findResources('AWS::ECS::TaskDefinition'),
  )) {
    const props = task['Properties'] as {
      ContainerDefinitions: { Environment?: { Name: string; Value: unknown }[] }[];
    };
    for (const container of props.ContainerDefinitions) {
      envs.push(Object.fromEntries((container.Environment ?? []).map((e) => [e.Name, e.Value])));
    }
  }
  return envs;
}

function ocppEnv(envs: Env[]): Env {
  const ocpp = envs.find((e) => e['OCPP_HEALTH_PORT'] === '8081');
  assert.ok(ocpp, 'ocpp container not found');
  return ocpp;
}

void describe('ocpp served hosts', () => {
  void it('gives the ocpp task the station TLS and OCPI addresses of api and ocpi', () => {
    const envs = containerEnvs(true);
    const ocpp = ocppEnv(envs);
    const api = envs.find((e) => e['API_HOST'] === '0.0.0.0');
    const ocpi = envs.find((e) => e['OCPI_PORT'] === '3002');
    assert.ok(api && ocpi);
    assert.ok(typeof api['OCPP_STATION_TLS_URL'] === 'string');
    assert.equal(ocpp['OCPP_STATION_TLS_URL'], api['OCPP_STATION_TLS_URL']);
    assert.ok(typeof ocpi['OCPI_BASE_URL'] === 'string');
    assert.equal(ocpp['OCPI_BASE_URL'], ocpi['OCPI_BASE_URL']);
    // The same served hosts on both tasks (security review PL-I1).
    for (const name of [
      'CSMS_URL',
      'PORTAL_URL',
      'OCPP_SERVER_URL',
      'OCPP_TLS_SERVER_URL',
      'OCPP_STATION_TLS_URL',
    ]) {
      assert.ok(typeof api[name] !== 'undefined', `api ${name}`);
      assert.deepEqual(ocpp[name], api[name], name);
    }
  });

  void it('leaves OCPI_BASE_URL unset while the ocpi service is off', () => {
    const ocpp = ocppEnv(containerEnvs(false));
    assert.equal(ocpp['OCPI_BASE_URL'], undefined);
  });
});
