// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Client certificates of chargers: signed by the CSMS, by an authority of your own in the secret,
// or both. ECS starts no task while a secret key it names is missing.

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

interface Container {
  Environment?: { Name: string; Value: unknown }[];
  Secrets?: { Name: string }[];
}

function containers(ocppTls: Record<string, unknown>): Container[] {
  const config = structuredClone(loadConfig('dev', 'config', { includeLocal: false }));
  Object.assign(config.ocppTls, ocppTls);
  const app = new App({ context: { ...CDK_CONTEXT, 'aws:cdk:bundling-stacks': [] } });
  const stacks = buildApp(app, configSchema.parse(config), '2026-01-01');
  return Object.values(
    Template.fromStack(stacks.app).findResources('AWS::ECS::TaskDefinition'),
  ).flatMap(
    (task) => (task['Properties'] as { ContainerDefinitions: Container[] }).ContainerDefinitions,
  );
}
const tlsSecrets = (all: Container[]): string[] =>
  all
    .flatMap((c) => c.Secrets ?? [])
    .map((s) => s.Name)
    .filter((name) => name.startsWith('OCPP_TLS_'))
    .sort();
const valuesOf = (all: Container[], name: string): unknown[] =>
  all.flatMap((c) => (c.Environment ?? []).filter((e) => e.Name === name).map((e) => e.Value));
const stationUrls = (all: Container[]): unknown[] => valuesOf(all, 'OCPP_STATION_TLS_URL');

void describe('ocppTls', () => {
  void it('names the ca of the secret by default, and stations go to the ALB', () => {
    const all = containers({});
    assert.deepEqual(tlsSecrets(all), ['OCPP_TLS_CA_PEM', 'OCPP_TLS_CERT_PEM', 'OCPP_TLS_KEY_PEM']);
    for (const url of stationUrls(all)) assert.match(String(url), /^wss:\/\/ocpp\.[^:]+$/);
    assert.deepEqual(valuesOf(all, 'OCPP_PUBLIC_URL'), []);
  });

  void it('starts without a ca, and sends stations where client certificates arrive', () => {
    const all = containers({ clientCa: false, forStations: true });
    assert.deepEqual(tlsSecrets(all), ['OCPP_TLS_CERT_PEM', 'OCPP_TLS_KEY_PEM']);
    const urls = stationUrls(all);
    // api, ocpp and the simulator agree.
    assert.equal(urls.length, 3);
    for (const url of urls) assert.match(String(url), /^wss:\/\/ocpp-tls\.[^:]+:8443$/);
    // api and ocpp know the ALB host as well, so the authority still excludes it.
    const others = valuesOf(all, 'OCPP_PUBLIC_URL');
    assert.equal(others.length, 2);
    for (const url of others) assert.match(String(url), /^wss:\/\/ocpp\.[^:]+$/);
  });

  void it('refuses to send stations to a load balancer that is off', () => {
    assert.throws(() => containers({ enabled: false, forStations: true }), /ocppTls\.enabled/);
  });
});
