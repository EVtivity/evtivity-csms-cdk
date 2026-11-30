// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// AI assistant: settings validation (TC-AI-C-04), the upload quarantine
// lifecycle rule, and an ALB idle timeout that outlasts the SSE heartbeat.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { load } from 'js-yaml';
import { buildApp, type EvtivityStacks } from '../lib/build-app.js';
import { loadConfig } from '../lib/config/load.js';
import { configSchema, type Config, type EnvName } from '../lib/config/schema.js';
import { AI_UPLOAD_QUARANTINE_PREFIX } from '../lib/stacks/storage-stack.js';

const BASE = load(readFileSync('config/dev.yaml', 'utf-8')) as Record<string, unknown>;
const CDK_CONTEXT = (
  JSON.parse(readFileSync('cdk.json', 'utf8')) as { context: Record<string, unknown> }
).context;

/** Writes dev.yaml plus the given dev.local.yaml into a temp dir and loads it. */
function loadWith(local: string): () => unknown {
  const dir = mkdtempSync(join(tmpdir(), 'evt-ai-config-'));
  writeFileSync(join(dir, 'dev.yaml'), JSON.stringify(BASE));
  writeFileSync(join(dir, 'dev.local.yaml'), local);
  return () => loadConfig('dev', dir);
}

const setting = (key: string, value: string): (() => unknown) =>
  loadWith(`appSettings:\n  ${key}: ${value}\n`);

function build(env: EnvName, edit: (c: Config) => void = () => undefined): EvtivityStacks {
  const config = structuredClone(loadConfig(env, 'config', { includeLocal: false }));
  edit(config);
  const app = new App({ context: { ...CDK_CONTEXT, 'aws:cdk:bundling-stacks': [] } });
  return buildApp(app, configSchema.parse(config), '2026-01-01');
}

void describe('AI assistant settings', () => {
  void it('rejects the removed sampling keys and names effort', () => {
    for (const surface of ['chatbotAi', 'supportAi']) {
      for (const key of ['temperature', 'topP', 'topK']) {
        assert.throws(setting(`${surface}.${key}`, '0.5'), new RegExp(`set ${surface}\\.effort`));
      }
    }
  });

  void it('rejects the removed MCP proposal TTL and names ai.mcp.allowWrites', () => {
    assert.throws(setting('ai.mcp.proposalTtlMinutes', '30'), /set ai\.mcp\.allowWrites/);
  });

  void it('rejects the removed per-surface API keys and names the per-provider key', () => {
    assert.throws(setting('chatbotAi.apiKey', 'abc'), /ai\.<provider>\.apiKeyEnc/);
    assert.throws(setting('supportAi.apiKey', 'abc'), /ai\.<provider>\.apiKeyEnc/);
    assert.throws(setting('ai.deepseek.apiKeyEnc', 'abc'), /entered in the dashboard/);
    assert.throws(setting('chatbotAi.apiKeyEnc', 'abc'), /entered in the dashboard/);
  });

  void it('validates effort and provider', () => {
    for (const surface of ['chatbotAi', 'supportAi']) {
      for (const effort of ['low', 'medium', 'high']) {
        assert.doesNotThrow(setting(`${surface}.effort`, effort));
      }
      assert.throws(setting(`${surface}.effort`, 'max'), /use low, medium, high/);
      for (const provider of ['anthropic', 'openai', 'gemini', 'deepseek', '""']) {
        assert.doesNotThrow(setting(`${surface}.provider`, provider));
      }
      assert.throws(setting(`${surface}.provider`, 'mistral'), /unsupported AI provider mistral/);
    }
  });

  void it('accepts only an empty or https base URL without credentials', () => {
    for (const provider of ['anthropic', 'openai', 'gemini', 'deepseek']) {
      const key = `ai.${provider}.baseUrl`;
      assert.doesNotThrow(setting(key, '""'));
      assert.doesNotThrow(setting(key, 'https://api.example.com/v1'));
      assert.throws(setting(key, 'http://api.example.com'), /https URL without credentials/);
      assert.throws(setting(key, 'https://user:pw@api.example.com'), /without credentials/);
      assert.throws(setting(key, 'https://api.example.com/v1?key=x'), /query, or fragment/);
      assert.throws(setting(key, 'https://api.example.com/v1#x'), /query, or fragment/);
      assert.throws(setting(key, 'not a url'), /https URL/);
      assert.throws(setting(key, '42'), /https URL/);
    }
  });

  void it('validates the limits as whole numbers in the API ranges', () => {
    const ranges: [string, number, number][] = [
      ['ai.rateLimit.userPerMinute', 1, 1000],
      ['ai.rateLimit.sitePerMinute', 1, 100_000],
      ['ai.budget.userDailyTokens', 0, 10_000_000_000],
      ['ai.maxToolCallsPerTurn', 1, 100],
      ['ai.attachments.maxBytes', 1, 33_554_432],
      ['ai.attachments.maxPerMessage', 1, 20],
    ];
    for (const [key, min, max] of ranges) {
      assert.doesNotThrow(setting(key, String(min)));
      assert.doesNotThrow(setting(key, String(max)));
      assert.throws(setting(key, String(min - 1)), /whole number/);
      assert.throws(setting(key, String(max + 1)), /whole number/);
      assert.throws(setting(key, '2.5'), /whole number/);
      assert.throws(setting(key, '"10"'), /whole number/);
    }
  });

  void it('validates the support tone', () => {
    for (const tone of ['professional', 'friendly', 'formal']) {
      assert.doesNotThrow(setting('supportAi.tone', tone));
    }
    assert.throws(setting('supportAi.tone', 'casual'), /use professional, friendly, formal/);
  });
});

// Operations AI, insights, workers, MCP and budgets (TC-AI-C-10).
const NEW_AI_SETTINGS: Record<string, string | number | boolean | string[]> = {
  'opsAi.enabled': true,
  'opsAi.provider': 'openai',
  'opsAi.model': 'gpt-test',
  'opsAi.effort': 'medium',
  'opsAi.systemPrompt': 'Be brief.',
  'aiInsights.station.enabled': false,
  'aiInsights.session.enabled': true,
  'aiInsights.authorization.enabled': false,
  'aiInsights.debounceSeconds': 0,
  'aiInsights.cooldownMinutes': 10_080,
  'aiInsights.siteIncidentThreshold': 2,
  'aiInsights.maxPerSitePerDay': 10_000,
  'aiInsights.primaryLanguage': 'zh-TW',
  'aiInsights.expireAfterDays': 365,
  'aiWorkers.networkSummary.enabled': true,
  'aiWorkers.stuckSessions.enabled': true,
  'aiWorkers.stuckSessions.idleMinutes': 15,
  'aiWorkers.stuckSessions.useModel': true,
  'aiWorkers.stuckSessions.offlineEndAfterHours': 720,
  'aiWorkers.tariffAnomalies.enabled': false,
  'aiWorkers.proposalTtlHours': 168,
  'ai.mcp.enabled': true,
  'ai.mcp.rateLimitPerMinute': 10_000,
  'ai.mcp.dailyCallsPerKey': 10_000_000,
  'ai.mcp.allowWrites': true,
  'ai.mcp.allowedOrigins': ['https://agent.example.com', 'http://localhost:3000'],
  'ai.budget.companyMonthlyTokens': 1_000_000_000_000,
  'ai.budget.siteMonthlyTokens': 0,
  'ai.budget.siteDailyTokens': 10_000_000_000,
  'ai.budget.warnPercent': 100,
  // v0.1.45 (TC-CFG-06).
  'driverAi.enabled': true,
  'driverAi.provider': 'deepseek',
  'driverAi.model': 'deepseek-test',
  'driverAi.effort': 'high',
  'driverAi.systemPrompt': 'Answer briefly.',
  'driverAi.maxCasesPerDriverPerDay': 100,
  'driverAi.feedbackTimeoutHours': 1,
  'ai.budget.driverDailyTokens': 0,
  'ai.rateLimit.driverPerMinute': 1000,
  'aiInsights.reservation.enabled': false,
};

/** SETTINGS_JSON of the synthesized database job, parsed. Cross-stack values become "token". */
function synthesizedSettings(config: Config): Record<string, unknown> {
  const app = new App({ context: { ...CDK_CONTEXT, 'aws:cdk:bundling-stacks': [] } });
  const stacks = buildApp(app, configSchema.parse(config), '2026-01-01');
  const resolve = (value: unknown): string => {
    if (typeof value === 'string') return value;
    const join = (value as { 'Fn::Join'?: [string, unknown[]] })['Fn::Join'];
    return join == null ? '"token"' : join[1].map((part) => resolve(part)).join(join[0]);
  };
  for (const task of Object.values(
    Template.fromStack(stacks.app).findResources('AWS::ECS::TaskDefinition'),
  )) {
    const props = task['Properties'] as {
      ContainerDefinitions: { Environment?: { Name: string; Value: unknown }[] }[];
    };
    for (const container of props.ContainerDefinitions) {
      const entry = (container.Environment ?? []).find((e) => e.Name === 'SETTINGS_JSON');
      if (entry != null) return JSON.parse(resolve(entry.Value)) as Record<string, unknown>;
    }
  }
  throw new Error('no task definition carries SETTINGS_JSON');
}

void describe('AI operations, insight, worker, MCP and budget settings', () => {
  void it('synthesizes every new key into the database job settings', () => {
    const config = loadWith(`appSettings: ${JSON.stringify(NEW_AI_SETTINGS)}\n`)() as Config;
    const settings = synthesizedSettings(config);
    for (const [key, value] of Object.entries(NEW_AI_SETTINGS)) {
      assert.deepEqual(settings[key], value, key);
    }
  });

  void it('validates the new limits as whole numbers in the API ranges', () => {
    const ranges: [string, number, number][] = [
      ['ai.budget.companyMonthlyTokens', 0, 1_000_000_000_000],
      ['ai.budget.siteMonthlyTokens', 0, 1_000_000_000_000],
      ['ai.budget.siteDailyTokens', 0, 10_000_000_000],
      ['ai.budget.warnPercent', 1, 100],
      ['ai.mcp.rateLimitPerMinute', 1, 10_000],
      ['ai.mcp.dailyCallsPerKey', 1, 10_000_000],
      ['aiInsights.debounceSeconds', 0, 3600],
      ['aiInsights.cooldownMinutes', 1, 10_080],
      ['aiInsights.siteIncidentThreshold', 2, 1000],
      ['aiInsights.maxPerSitePerDay', 1, 10_000],
      ['aiInsights.expireAfterDays', 1, 365],
      ['aiWorkers.stuckSessions.idleMinutes', 15, 1440],
      ['aiWorkers.stuckSessions.offlineEndAfterHours', 1, 720],
      ['aiWorkers.proposalTtlHours', 1, 168],
      ['driverAi.maxCasesPerDriverPerDay', 1, 100],
      ['driverAi.feedbackTimeoutHours', 1, 168],
      ['ai.budget.driverDailyTokens', 0, 10_000_000_000],
      ['ai.rateLimit.driverPerMinute', 1, 1000],
    ];
    for (const [key, min, max] of ranges) {
      assert.doesNotThrow(setting(key, String(min)), key);
      assert.doesNotThrow(setting(key, String(max)), key);
      assert.throws(setting(key, String(min - 1)), /whole number/, key);
      assert.throws(setting(key, String(max + 1)), /whole number/, key);
      assert.throws(setting(key, '2.5'), /whole number/, key);
      assert.throws(setting(key, '"10"'), /whole number/, key);
    }
  });

  void it('accepts only booleans for the switches', () => {
    for (const key of [
      'opsAi.enabled',
      'aiInsights.station.enabled',
      'aiInsights.session.enabled',
      'aiInsights.authorization.enabled',
      'aiWorkers.networkSummary.enabled',
      'aiWorkers.stuckSessions.enabled',
      'aiWorkers.stuckSessions.useModel',
      'aiWorkers.tariffAnomalies.enabled',
      'ai.mcp.enabled',
      'ai.mcp.allowWrites',
      'driverAi.enabled',
      'aiInsights.reservation.enabled',
    ]) {
      assert.doesNotThrow(setting(key, 'true'), key);
      assert.doesNotThrow(setting(key, 'false'), key);
      assert.throws(setting(key, '"true"'), /use true or false/, key);
      assert.throws(setting(key, '1'), /use true or false/, key);
    }
  });

  void it('validates the operations AI provider, effort, model and prompt', () => {
    for (const provider of ['anthropic', 'openai', 'gemini', 'deepseek', '""']) {
      assert.doesNotThrow(setting('opsAi.provider', provider));
    }
    assert.throws(setting('opsAi.provider', 'mistral'), /unsupported AI provider mistral/);
    for (const effort of ['low', 'medium', 'high']) {
      assert.doesNotThrow(setting('opsAi.effort', effort));
    }
    assert.throws(setting('opsAi.effort', 'max'), /use low, medium, high/);
    assert.doesNotThrow(setting('opsAi.model', '""'));
    assert.throws(setting('opsAi.model', '42'), /use a string/);
    assert.throws(setting('opsAi.systemPrompt', 'true'), /use a string/);
  });

  void it('TC-CFG-06 validates the driver support AI provider, effort, model and prompt', () => {
    for (const provider of ['anthropic', 'openai', 'gemini', 'deepseek', '""']) {
      assert.doesNotThrow(setting('driverAi.provider', provider));
    }
    assert.throws(setting('driverAi.provider', 'mistral'), /unsupported AI provider mistral/);
    for (const effort of ['low', 'medium', 'high']) {
      assert.doesNotThrow(setting('driverAi.effort', effort));
    }
    assert.throws(setting('driverAi.effort', 'max'), /use low, medium, high/);
    assert.doesNotThrow(setting('driverAi.model', '""'));
    assert.throws(setting('driverAi.model', '42'), /use a string/);
    assert.throws(setting('driverAi.systemPrompt', 'true'), /use a string/);
  });

  void it('validates the insight language', () => {
    for (const language of ['en', 'de', 'es', 'zh', 'zh-TW']) {
      assert.doesNotThrow(setting('aiInsights.primaryLanguage', language));
    }
    assert.throws(setting('aiInsights.primaryLanguage', 'fr'), /use en, de, es, zh, zh-TW/);
    assert.throws(setting('aiInsights.primaryLanguage', 'ko'), /use en, de, es, zh, zh-TW/);
  });

  void it('accepts a list of at most 50 http or https origins without a path', () => {
    const key = 'ai.mcp.allowedOrigins';
    assert.doesNotThrow(setting(key, '[]'));
    assert.doesNotThrow(
      setting(key, '["https://agent.example.com", "http://localhost:3000", "https://[::1]:8443"]'),
    );
    for (const origin of [
      'https://agent.example.com/',
      'https://agent.example.com/mcp',
      'ftp://agent.example.com',
      'agent.example.com',
      'https://agent.example.com?x=1',
      'https://user@agent.example.com',
    ]) {
      assert.throws(setting(key, `["${origin}"]`), /is not an origin/, origin);
    }
    assert.throws(setting(key, 'https://agent.example.com'), /use a list of origins/);
    const many = Array.from({ length: 51 }, (_, i) => `https://a${String(i)}.example.com`);
    assert.throws(setting(key, JSON.stringify(many)), /at most 50 entries/);
  });
});

void describe('AI upload quarantine', () => {
  void it('expires quarantined uploads and aborts their multipart uploads after one day', () => {
    for (const env of ['dev', 'prod'] as const) {
      const storage = Template.fromStack(build(env).storage);
      storage.hasResourceProperties('AWS::S3::Bucket', {
        BucketName: Match.stringLikeRegexp('-app-'),
        LifecycleConfiguration: {
          Rules: Match.arrayWith([
            Match.objectLike({
              Id: 'expire-ai-upload-quarantine',
              Prefix: AI_UPLOAD_QUARANTINE_PREFIX,
              Status: 'Enabled',
              ExpirationInDays: 1,
              AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
              NoncurrentVersionExpiration: { NoncurrentDays: 1 },
            }),
          ]),
        },
      });
    }
  });

  void it('lets the worker delete app bucket objects (ai-retention-prune)', () => {
    const app = Template.fromStack(build('dev').app);
    const policies = Object.entries(app.findResources('AWS::IAM::Policy')).filter(([id]) =>
      /^Svcworker.*TaskRole/.test(id),
    );
    assert.ok(policies.length > 0, 'no worker task role policy');
    const statements = policies.flatMap(
      ([, r]) =>
        (r as { Properties: { PolicyDocument: { Statement: { Action: unknown }[] } } }).Properties
          .PolicyDocument.Statement,
    );
    const actions = statements.flatMap((s): unknown[] =>
      Array.isArray(s.Action) ? (s.Action as unknown[]) : [s.Action],
    );
    assert.ok(actions.includes('s3:DeleteObject'), JSON.stringify(actions));
    assert.ok(actions.includes('s3:ListBucket'), JSON.stringify(actions));
  });

  void it('allows presigned POST uploads from the browser', () => {
    const storage = Template.fromStack(build('dev').storage);
    storage.hasResourceProperties('AWS::S3::Bucket', {
      BucketName: Match.stringLikeRegexp('-app-'),
      CorsConfiguration: {
        CorsRules: [Match.objectLike({ AllowedMethods: Match.arrayWith(['POST']) })],
      },
    });
  });
});

void describe('ALB idle timeout', () => {
  void it('keeps the idle timeout at 60 seconds or more for SSE streams', () => {
    for (const env of ['dev', 'qa', 'prod'] as const) {
      const alb = Template.fromStack(build(env).alb).findResources(
        'AWS::ElasticLoadBalancingV2::LoadBalancer',
      );
      const values = Object.values(alb).map((r) => {
        const attrs = (
          r as { Properties: { LoadBalancerAttributes: { Key: string; Value: string }[] } }
        ).Properties.LoadBalancerAttributes;
        return Number(attrs.find((a) => a.Key === 'idle_timeout.timeout_seconds')?.Value ?? 60);
      });
      assert.ok(values.length > 0, `${env}: no ALB`);
      for (const v of values) assert.ok(v >= 60, `${env}: idle timeout ${String(v)}`);
    }
  });

  void it('defaults to 600 seconds, above the largest ping interval plus 30 seconds', () => {
    for (const env of ['dev', 'qa', 'prod'] as const) {
      const alb = Template.fromStack(build(env).alb).findResources(
        'AWS::ElasticLoadBalancingV2::LoadBalancer',
      );
      for (const r of Object.values(alb)) {
        const attrs = (
          r as { Properties: { LoadBalancerAttributes: { Key: string; Value: string }[] } }
        ).Properties.LoadBalancerAttributes;
        const v = attrs.find((a) => a.Key === 'idle_timeout.timeout_seconds')?.Value;
        assert.equal(v, '600', `${env}: idle timeout ${String(v)}`);
      }
    }
  });

  void it('defaults the schema to 600 seconds when the config sets none', () => {
    const alb = { ...(BASE['alb'] as Record<string, unknown>) };
    delete alb['idleTimeoutSeconds'];
    const parsed = configSchema.parse({ ...BASE, alb });
    assert.equal(parsed.alb.idleTimeoutSeconds, 600);
  });

  void it('rejects a configured idle timeout under 60 seconds', () => {
    assert.throws(loadWith('alb:\n  idleTimeoutSeconds: 59\n'), /at least 60/);
    assert.doesNotThrow(loadWith('alb:\n  idleTimeoutSeconds: 60\n'));
  });
});
