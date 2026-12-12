// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Validations, type App } from 'aws-cdk-lib';
import type { IConstruct } from 'constructs';
import type { Config } from './config/index.js';
import { appBucketName, grafanaBucketName, namePrefix } from './util.js';

interface Acknowledgement {
  /** Matched against the construct path, e.g. `Evtivity-Dev-App/Svc-api/Task/Resource`. */
  path: RegExp;
  ids: (config: Config) => string[];
  reason: string;
  /** Only applies when this returns true for the environment's config. */
  when?: (config: Config) => boolean;
}

const LAMBDA_BASIC =
  'arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole';
const LAMBDA_VPC =
  'arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole';
const RDS_MONITORING =
  'arn:<AWS::Partition>:iam::aws:policy/service-role/AmazonRDSEnhancedMonitoringRole';

// Every finding cdk-nag raises is either fixed in code or acknowledged here
// with its reason. Findings tied to a Security Hub control reference the
// exception register in docs/compliance-exceptions.md.
const ACKNOWLEDGEMENTS: Acknowledgement[] = [
  {
    path: /\/AlbSg\/Resource$/,
    ids: () => ['AwsSolutions-EC23'],
    reason:
      'Public ALB: ports 443 and 80 (redirect only) accept any IPv4 source. WAF filters requests when enabled.',
  },
  {
    path: /\/OcppTlsNlbSg\/Resource$/,
    ids: () => ['AwsSolutions-EC23'],
    reason:
      'Security profile 3 stations connect from any address to the OCPP TLS port (EXC-006). The OCPP server requires the client certificate and rate limits per IP.',
    when: (c) => c.ocppTls.enabled,
  },
  {
    path: /\/OcppTlsNlb\/Resource$/,
    ids: () => ['AwsSolutions-ELB2'],
    reason:
      'The OCPP TLS NLB has a TCP passthrough listener only. NLB access logs cover TLS listeners only, so they would stay empty. The OCPP server logs every accepted and refused connection.',
    when: (c) => c.ocppTls.enabled,
  },
  {
    path: /\/Vpc\/NatSecurityGroup\/Resource$/,
    ids: () => ['AwsSolutions-EC23'],
    reason:
      'The NAT instance accepts forwarded traffic from the VPC CIDR only, on all ports, which NAT requires.',
  },
  {
    path: /\/Vpc\/publicSubnet\d+\/NatInstance\/Resource$/,
    ids: () => ['AwsSolutions-EC26'],
    reason:
      'The root volume is encrypted through a BlockDeviceMappings property override, which cdk-nag cannot see.',
  },
  {
    path: /\/Vpc\/publicSubnet\d+\/NatInstance\/Resource$/,
    ids: () => ['AwsSolutions-EC28', 'AwsSolutions-EC29', 'CloudFormation-Validate::W9010'],
    reason:
      'fck-nat instance in lower environments (EXC-005). Basic 5-minute metrics are enough, CDK must be able to ' +
      'replace the instance, and the AMI id is pinned per region in config so synth is deterministic.',
  },
  {
    path: /\/(Svc-[A-Za-z]+|DbJob)\/(Task|DemoTask)\/Resource$/,
    ids: () => ['AwsSolutions-ECS2'],
    reason:
      'Environment variables hold only non-secret values (ports, hostnames, URLs, flags). Every credential ' +
      'comes from Secrets Manager through the secrets field (ECS.8).',
  },
  {
    path: /\/Svc-[A-Za-z]+\/Task\/TaskRole\/DefaultPolicy\/Resource$/,
    ids: (c) => [
      'AwsSolutions-IAM5[Resource::*]',
      `AwsSolutions-IAM5[Resource::arn:aws:logs:${c.region}:${c.account}:log-group:<ExecSessionLogs0C1778EC>:*]`,
    ],
    reason:
      'ECS Exec uses ssmmessages channel actions, which do not support resource-level permissions, and ' +
      'writes one log stream per session under the exec audit log group.',
    when: (c) => c.ecs.executeCommand,
  },
  {
    path: /\/Svc-(api|worker)\/Task\/TaskRole\/DefaultPolicy\/Resource$/,
    ids: (c) => [`AwsSolutions-IAM5[Resource::arn:<AWS::Partition>:s3:::${appBucketName(c)}/*]`],
    reason: 'Object actions on the app bucket only. Object keys are generated per upload.',
  },
  {
    path: /\/ServiceRole\/Resource$/,
    ids: () => [
      `AwsSolutions-IAM4[Policy::${LAMBDA_BASIC}]`,
      `AwsSolutions-IAM4[Policy::${LAMBDA_VPC}]`,
    ],
    reason:
      'AWS-published Lambda service role policies, limited to CloudWatch Logs and VPC network interfaces.',
  },
  {
    path: /\/Aurora\/MonitoringRole\/Resource$/,
    ids: () => [`AwsSolutions-IAM4[Policy::${RDS_MONITORING}]`],
    reason: 'AWS-published role policy that RDS Enhanced Monitoring requires (RDS.6).',
  },
  {
    path: /\/CacheRotationFn\/ServiceRole\/DefaultPolicy\/Resource$/,
    ids: () => ['AwsSolutions-IAM5[Resource::*]'],
    reason:
      'secretsmanager:GetRandomPassword and the VPC network interface actions do not support resource ARNs.',
  },
  {
    path: /\/DbJob\/IsComplete\/ServiceRole\/DefaultPolicy\/Resource$/,
    ids: (c) => [
      `AwsSolutions-IAM5[Resource::arn:aws:ecs:${c.region}:${c.account}:task/${namePrefix(c)}/*]`,
    ],
    reason:
      'DescribeTasks is limited to tasks in this cluster. Task ids are generated at run time.',
  },
  {
    path: /\/DbJob\/OnEvent\/ServiceRole\/DefaultPolicy\/Resource$/,
    ids: (c) => [
      `AwsSolutions-IAM5[Resource::arn:aws:ecs:${c.region}:${c.account}:task-definition/${namePrefix(c)}-seed-demo:*]`,
      `AwsSolutions-IAM5[Resource::arn:aws:ecs:${c.region}:${c.account}:task/${namePrefix(c)}/*]`,
      'AwsSolutions-IAM5[Resource::*]',
    ],
    reason:
      'The one-time demo seed runs its task family by name so image updates do not rerun it. RunTask is ' +
      'limited to that family in this cluster. ListTasks has no task resource and is limited to this ' +
      'cluster by condition. StopTask covers task ids generated at run time in this cluster, to stop a ' +
      'database job left over from a deployment that timed out.',
  },
  {
    path: /\/DbJob\/Provider\//,
    ids: () => [
      'AwsSolutions-IAM5[Resource::<DbJobIsComplete96F1B61D.Arn>:*]',
      'AwsSolutions-IAM5[Resource::<DbJobOnEventBAA78E0E.Arn>:*]',
      'AwsSolutions-IAM5[Resource::<DbJobProviderframeworkisComplete0F99488F.Arn>:*]',
      'AwsSolutions-IAM5[Resource::<DbJobProviderframeworkonTimeout71759A5B.Arn>:*]',
      'AwsSolutions-SF2',
      'AwsSolutions-IAM5[Resource::*]',
      'AwsSolutions-L1',
    ],
    reason:
      'CDK Provider framework internals: invoke permissions on function versions, CloudWatch Logs delivery ' +
      'actions (resource-level permissions unsupported) for the waiter state machine, which logs ALL events. ' +
      'X-Ray tracing adds nothing for a deploy-time poller. Its framework functions run the Node runtime ' +
      'CDK picks (determineLatestNodeRuntime, nodejs24.x in aws-cdk-lib 2.279.0).',
  },
  {
    path: /\/Custom::CDKBucketDeployment[0-9A-Za-z]+\//,
    ids: (c) => [
      'AwsSolutions-IAM5[Action::s3:Abort*]',
      'AwsSolutions-IAM5[Action::s3:DeleteObject*]',
      'AwsSolutions-IAM5[Action::s3:GetBucket*]',
      'AwsSolutions-IAM5[Action::s3:GetObject*]',
      'AwsSolutions-IAM5[Action::s3:List*]',
      `AwsSolutions-IAM5[Resource::arn:aws:s3:::cdk-hnb659fds-assets-${c.account}-${c.region}/*]`,
      `AwsSolutions-IAM5[Resource::arn:aws:s3:::${grafanaBucketName(c)}/*]`,
      'AwsSolutions-L1',
    ],
    reason:
      'CDK BucketDeployment internals: copies the Grafana provisioning assets from the CDK asset bucket into ' +
      'the Grafana bucket at deploy time, on a runtime CDK manages.',
    when: (c) => c.observability.enabled,
  },
  {
    path: /\/Observability\/Svc-grafana\/Task\/TaskRole\/DefaultPolicy\/Resource$/,
    ids: () => ['AwsSolutions-IAM5[Resource::*]'],
    reason:
      'Grafana lists log groups and reads or stops its own Logs Insights queries, which take no log ' +
      'group resource. Running queries is scoped to the environment log groups. Its CloudWatch data ' +
      'source lists and reads metrics, which take no resource either. The compliance tests allow only ' +
      'these five read actions on all resources.',
    when: (c) => c.observability.enabled,
  },
  {
    path: /\/Observability\/Svc-grafana\/Task\/TaskRole\/DefaultPolicy\/Resource$/,
    ids: (c) => [`AwsSolutions-IAM5[Resource::arn:aws:s3:::${grafanaBucketName(c)}/grafana/*]`],
    reason:
      'Read-only access to the Grafana provisioning prefix. File names come from the CSMS repo.',
    when: (c) => c.observability.enabled,
  },
  {
    path: /\/Observability\/Svc-grafana\/Task\/TaskRole\/DefaultPolicy\/Resource$/,
    ids: () => ['AwsSolutions-IAM5[Action::kms:GenerateDataKey*]'],
    reason:
      'Publishing to the KMS-encrypted alerts topic needs the GenerateDataKey action family, scoped to the ' +
      'alerts key only.',
    when: (c) => c.observability.enabled,
  },
  {
    path: /\/(JwtSecret|SettingsKeySecret|InitialAdminSecret|GrafanaAdmin|DemoPassword)\/Resource$/,
    ids: () => ['AwsSolutions-SMG4'],
    reason:
      'Static application keys (EXC-003). Rotating them signs every user out or makes encrypted settings ' +
      'unreadable. The initial admin password must be changed at first sign-in. The demo password exists ' +
      'only in dev and qa demo environments, and demo operators must change it at first sign-in.',
  },
  {
    path: /\/Aurora\/Resource$/,
    ids: () => ['AwsSolutions-RDS10'],
    reason: 'Deletion protection is off so the lower environment can be torn down (EXC-004).',
    when: (c) => !c.aurora.deletionProtection,
  },
  {
    path: /\/Valkey$/,
    ids: () => ['AwsSolutions-AEC6'],
    reason:
      'Valkey uses RBAC: a user group with a password user replaces the legacy AUTH token, and in-transit ' +
      'encryption is required. The rule only recognizes AUTH tokens.',
  },
  {
    path: /\/Valkey$/,
    ids: () => ['AwsSolutions-AEC4'],
    reason:
      'Single-node Valkey in a lower environment (EXC-004). Prod runs a replica with Multi-AZ failover.',
    when: (c) => c.valkey.replicas === 0,
  },
];

export function applyNagSuppressions(app: App, config: Config): void {
  const constructs: IConstruct[] = app.node.findAll();
  for (const ack of ACKNOWLEDGEMENTS) {
    if (ack.when != null && !ack.when(config)) continue;
    const ids = ack.ids(config);
    for (const c of constructs) {
      if (!ack.path.test(c.node.path)) continue;
      for (const id of ids) Validations.of(c).acknowledge({ id, reason: ack.reason });
    }
  }
}
