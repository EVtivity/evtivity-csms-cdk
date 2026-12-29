<p align="center">
  <img src="assets/evtivity-logo.svg" alt="EVtivity" width="80" height="80" />
</p>

<h1 align="center">EVtivity CSMS AWS CDK</h1>

<p align="center">
  <a href="https://github.com/EVtivity/evtivity-csms-cdk/actions/workflows/ci.yml"><img src="https://github.com/EVtivity/evtivity-csms-cdk/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/EVtivity/evtivity-csms-cdk/releases/latest"><img src="https://img.shields.io/github/v/release/EVtivity/evtivity-csms-cdk?label=Release&color=4ade80" alt="Release" /></a>
  <a href="LICENSE.md"><img src="https://img.shields.io/badge/License-BUSL--1.1-blue.svg" alt="License: BUSL-1.1" /></a>
  <img src="https://img.shields.io/badge/AWS%20CDK-v2-FF9900.svg?logo=amazonwebservices&logoColor=white" alt="AWS CDK v2" />
  <img src="https://img.shields.io/badge/Node.js-26%2B-339933.svg?logo=nodedotjs&logoColor=white" alt="Node.js 26+" />
  <img src="https://img.shields.io/badge/cdk--nag-AwsSolutions-2E7D32.svg" alt="cdk-nag AwsSolutions" />
  <img src="https://img.shields.io/badge/AWS-Security%20Best%20Practices-DD344C.svg" alt="AWS Security Best Practices" />
</p>

Deploy [EVtivity CSMS](https://github.com/EVtivity/evtivity-csms), the open charging station management system, to your own AWS account. One YAML file per environment describes everything: sizing, which services run, domain names, security options, and monitoring. The same platform is also available for Kubernetes as a [Helm chart](https://github.com/EVtivity/evtivity-csms-helm).

## What you get

- **All CSMS services on ECS Fargate (ARM64):** the operator dashboard, driver portal, REST API, OCPP server, OCPI server, background worker, and an optional charging station simulator.
- **Managed data stores:** Aurora PostgreSQL Serverless v2 and ElastiCache Valkey, in isolated subnets, encrypted, with TLS required.
- **One load balancer for every service**, routed by hostname, with TLS certificates issued and renewed for you. An optional network load balancer passes OCPP security profile 3 (mutual TLS) straight to the OCPP server.
- **Automatic credential rotation** for the database and cache users, with no downtime.
- **Observability:** Prometheus and Grafana with the Helm chart's dashboards and alert rules, reading logs straight from CloudWatch. Alerts go to an SNS topic you can subscribe to.
- **Security by default:** every container runs as a non-root user with a read-only filesystem, a web application firewall in qa and prod with AWS managed rules (SQL injection, common exploits, IP reputation), a country allowlist (US by default), and per-IP rate limits on sign-in and guest charging, and automated checks against the AWS Foundational Security Best Practices on every build.
- **Cost-aware sizing:** small lower environments (a NAT instance instead of NAT gateways, a database that pauses when idle) and a highly available production layout.

## Environments

Three environments come ready to use. Each is one file in `config/`, and every value can be changed.

| Env    | Compute                                  | Database                                      | Cache                         | NAT             | WAF |
| ------ | ---------------------------------------- | --------------------------------------------- | ----------------------------- | --------------- | --- |
| `dev`  | 1 task per service, Fargate on-demand    | Serverless v2, 0 to 2 ACU, pauses when idle   | t4g.micro, single node        | fck-nat         | off |
| `qa`   | 1 task per service, on-demand            | Serverless v2, 0.5 to 4 ACU                   | t4g.micro, single node        | fck-nat         | on  |
| `prod` | 2+ tasks per public service, autoscaling | Serverless v2, 1 to 16 ACU, writer and reader | t4g.medium, replica, failover | NAT gateway x 2 | on  |

Estimated monthly costs for each environment are in [`docs/cost-report.md`](docs/cost-report.md).

For a load test or benchmark, `sizing: prod` in `config/dev.local.yaml` (or `--context sizing=prod`) gives dev the sizing and topology of `config/prod.yaml` and keeps dev's account, names, domain, and removal policies. See [Sizing preset](docs/deployment.md#sizing-preset-sizing-prod).

## Prerequisites

- An AWS account and credentials for it (`aws sso login --profile <name>` or an access key profile)
- Node.js 26 or later
- A domain with a Route 53 public hosted zone in the same account. The stacks only add records under it (for example `csms.dev.example.com`) and never change existing ones.

## Quick start

### 1. Configure the environment

Settings shared by everyone live in `config/<env>.yaml`. Values specific to your account go in `config/<env>.local.yaml`, which git ignores and which is merged on top:

```bash
git clone https://github.com/EVtivity/evtivity-csms-cdk.git
cd evtivity-csms-cdk
npm ci
cp config/dev.local.yaml.example config/dev.local.yaml
```

```yaml
# config/dev.local.yaml
account: '123456789012'
domain:
  apex: example.com
  hostedZoneId: Z0123456789ABCDEFGHIJ
initialAdmin:
  email: you@example.com
observability:
  grafana:
    allowedCidrs: ['203.0.113.10/32'] # who can open Grafana
```

Hostnames are `<service>.<subdomain>.<apex>`. With `domain.subdomain: dev` the dashboard is `csms.dev.example.com`. An empty subdomain gives `csms.example.com`. Every option is documented in [`lib/config/schema.ts`](lib/config/schema.ts). Common ones:

| Option                                      | What it does                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------ |
| `image.tag`                                 | The CSMS release to run, for example `0.1.22`                                        |
| `services.<name>.enabled`                   | Turn a service off (for example the simulator in prod)                               |
| `services.<name>.hostname`                  | Rename a service's hostname                                                          |
| `seedDemo.enabled`                          | Load demo sites, stations, and sessions once (not allowed in prod)                   |
| `payments.allowSimulatedProvider`           | Allow the simulated payment provider (required with `seedDemo`, not allowed in prod) |
| `paymentTerminals.allowSimulatedProvider`   | Allow the simulated payment terminal provider (not allowed in prod)                  |
| `loadManagement.allowSimulatedEnergyAssets` | Allow simulated battery and solar readings in load management (not allowed in prod)  |
| `octt.ocspResponder`                        | Run the OCSP tests of dashboard conformance runs (one worker task)                   |
| `sizing`                                    | `prod` copies the sizing and topology of `config/prod.yaml` (dev and qa only)        |
| `monitoring.alarmEmail`                     | Email address that receives alerts                                                   |
| `rotation.databaseDays`                     | How often database credentials rotate                                                |

When reCAPTCHA refuses every sign-in, set `RECAPTCHA_DISABLED: 'true'` under `services.api.env` and deploy: it switches reCAPTCHA off (CSMS 0.1.57 or later). Correct the keys in the CSMS under Settings > Security > reCAPTCHA, then remove the line.

### 2. Deploy

```bash
npm run typecheck && npm run lint && npm test                      # optional checks

npx cdk bootstrap aws://<account>/us-east-1 --profile <name>      # once per account and region
npm run synth -- --context env=dev                                 # preview the templates
npm run deploy -- --context env=dev --all --profile <name>
```

The first deploy takes about 30 minutes, mostly for the database and cache. During the deploy a one-time task applies database migrations, creates the application database user, creates the first admin, and writes settings. Services start only after it succeeds. If it fails, the deploy rolls back and the error names the log stream to read.

### 3. Sign in

The deploy prints each service URL. To list them again:

```bash
aws cloudformation describe-stacks --stack-name Evtivity-Dev-App --profile <name> \
  --query "Stacks[0].Outputs[?starts_with(OutputKey,'Url')].[OutputKey,OutputValue]" --output table
```

| Service         | URL (dev)                                              |
| --------------- | ------------------------------------------------------ |
| Dashboard       | https://csms.dev.example.com                           |
| Driver portal   | https://portal.dev.example.com                         |
| API             | https://api.dev.example.com (health: `/v1/health`)     |
| OCPP (stations) | wss://ocpp.dev.example.com/<stationId>                 |
| OCPI            | https://ocpi.dev.example.com                           |
| Grafana         | https://grafana.dev.example.com (allowlisted IPs only) |

Initial sign-ins. Replace `dev` with the environment:

| Service              | User                                                     | Password                                              | Notes                                                          |
| -------------------- | -------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------- |
| Dashboard (csms)     | `initialAdmin.email` from the config                     | `password` field of `evtivity/dev/initial-admin`      | Asks for a new password at first sign-in                       |
| Driver portal        | none by default                                          | none                                                  | Drivers register on the portal. With demo data, see below.     |
| Grafana              | `admin`                                                  | `evtivity/dev/grafana-admin` (the whole secret value) | Only from allowlisted addresses                                |
| Demo operators       | `operator1@evtivity.local` to `operator9@evtivity.local` | `evtivity/dev/demo-password` (the whole secret value) | Only with `seedDemo.enabled`. Must change it at first sign-in. |
| Demo driver (portal) | `driver@evtivity.local`                                  | `evtivity/dev/demo-password`                          | Only with `seedDemo.enabled`                                   |

```bash
# Dashboard admin: prints {"email": "...", "password": "..."}
aws secretsmanager get-secret-value --secret-id evtivity/dev/initial-admin \
  --query SecretString --output text --profile <name>

# Grafana admin password
aws secretsmanager get-secret-value --secret-id evtivity/dev/grafana-admin \
  --query SecretString --output text --profile <name>

# Demo operator and driver password (seedDemo only)
aws secretsmanager get-secret-value --secret-id evtivity/dev/demo-password \
  --query SecretString --output text --profile <name>
```

The admin keeps the password you set after the first sign-in. The secret is not updated, so it only works until then. Loading the demo data resets the admin to the secret's password.

Grafana answers only to allowlisted addresses. Change the list at any time without a deploy:

```bash
AWS_PROFILE=<name> ./scripts/grafana-access.sh dev add me     # also: list, remove <cidr>
```

## Charging station connections

Stations reach the OCPP server through up to three entry points, one per OCPP security profile group. `<zone>` is `<subdomain>.<apex>`, for example `dev.example.com`.

| Security profile | Station URL                              | Setting                                          | Default       | The station needs                                                                                               |
| ---------------- | ---------------------------------------- | ------------------------------------------------ | ------------- | --------------------------------------------------------------------------------------------------------------- |
| 0 and 1          | `ws://ocpp.<zone>/<stationId>`           | `alb.ocppPlainWs: true`                          | Off (dev: on) | Profile 1: its Basic Auth password. No TLS.                                                                     |
| 2                | `wss://ocpp.<zone>/<stationId>`          | None, on with the `ocpp` service                 | On            | Its Basic Auth password and the Amazon root CAs (the ALB certificate comes from ACM)                            |
| 3 (mutual TLS)   | `wss://ocpp-tls.<zone>:8443/<stationId>` | `ocppTls.enabled: true` and `ocppTls.secretName` | Off (dev: on) | A client certificate: from the CSMS, or signed by the secret's `ca`. And the CA that signed the secret's `cert` |

`config/dev.yaml` turns on all three so dev tests every entry point. qa and prod turn on only profile 2 until you set the options in `config/<env>.local.yaml` or `config/<env>.yaml`.

Profiles 0 and 1 (`alb.ocppPlainWs: true`) add one rule on the ALB port 80 listener that forwards the OCPP hostname to the OCPP service. Every other host still redirects to HTTPS. Station passwords then cross the internet unencrypted. Read [EXC-007](docs/compliance-exceptions.md#exc-007-plain-websocket-listener-for-ocpp) first.

Profile 3 (`ocppTls.enabled: true`) adds a network load balancer on port 8443 with TCP passthrough, so the OCPP server terminates TLS and checks the client certificate. Create the secret before the deploy. It holds PEM strings: `cert` (the server certificate, which names `ocpp-tls.<zone>` exactly, with no wildcard), `key` (its private key) and `ca` (the CA of client certificates you sign yourself; leave it out with `clientCa: false` when the CSMS signs all of them):

```bash
aws secretsmanager create-secret --name evtivity/dev/ocpp-tls --profile <name> --secret-string "$(jq -n \
  --arg cert "$(cat tls.crt)" --arg key "$(cat tls.key)" --arg ca "$(cat ca.crt)" \
  '{cert:$cert, key:$key, ca:$ca}')"
```

```yaml
ocppTls:
  enabled: true
  secretName: evtivity/dev/ocpp-tls
  # For certificates from the CSMS (Settings > Security > Charger Certificates):
  # chargers it moves to TLS connect to this load balancer, not to the ALB.
  forStations: true
```

Stations reject a wildcard certificate unless `AllowCSMSTLSWildcards` (2.1) or `AllowCentralSystemTLSWildcards` (1.6) is true, and both default to false. The port is open to the internet: read [EXC-006](docs/compliance-exceptions.md#exc-006-ocpp-tls-port-open-to-the-internet). The [deployment guide](docs/deployment.md#charging-station-connections) has the details.

## Operating

### Upgrade to a new CSMS release

Set `image.tag` to the new [CSMS release](https://github.com/EVtivity/evtivity-csms/releases) and run the deploy command again. Migrations run before any service updates. Each tagged release of this repository sets `image.tag` to the matching CSMS version.

### Settings

`appSettings` sets only deployment settings: the mobile app builds, the webhook allowed private hosts, the guest rate limits and the update check (the stack adds the S3 bucket and region). Every other setting is set in the CSMS Settings, and a dashboard edit survives every deploy. A key for a dashboard setting in `appSettings` is ignored with a synth warning that names it, and the config refuses it from v0.2.0; values earlier deploys wrote stay in the database. See [Settings in `appSettings`](docs/deployment.md#settings-in-appsettings).

### Logs, status, and shell access

```bash
# Service logs (api, ocpp, ocpi, csms, portal, worker, css, db-job, grafana, prometheus)
aws logs tail /evtivity/dev/api --follow --profile <name>

# Running tasks and deployment state
aws ecs describe-services --cluster evtivity-dev --services evtivity-dev-api \
  --query 'services[0].[runningCount,desiredCount,deployments[0].rolloutState]' --profile <name>

# Open a shell in a task (on in dev and qa, needs the Session Manager plugin)
aws ecs execute-command --cluster evtivity-dev --task <task-id> --container app \
  --interactive --command sh --profile <name>
```

Shell sessions keep the read-only filesystem, so only `/tmp` is writable, and every session is logged to `/evtivity/<env>/ecs-exec`. The observability containers are named `grafana` and `prometheus` instead of `app`.

Grafana's EVtivity folder has dashboards for system metrics, business metrics, logs, and alerts.

### Database storage

Aurora storage grows with the data and is billed by the amount stored. Every OCPP message is a row in `ocpp_message_logs`, heartbeats included, and every meter reading is a row in `meter_values`. On a test network of about 2,000 simulated stations that stayed connected, the database reached 90 GB: 57 GB in `ocpp_message_logs` and 32 GB in `meter_values`. The simulator in chaos mode and the demo data (`seedDemo`, 2,000 stations) produce this kind of volume.

Set shorter retention for these tables in the CSMS under **Settings > Data Retention** (defaults 30 days for OCPP messages and 90 for meter values). `appSettings` refuses the data retention keys (`logs.*.retentionDays`, `audit.retentionDays`, `refreshTokens.retentionDays`, `sim.sessions.retentionDays`, `ai.conversationRetentionDays`, `aiInsights.retentionDays`). The CDK config keeps only the AWS retention: CloudWatch logs (`logs.retentionDays`), database backups (`aurora.backupRetentionDays`) and cache snapshots (`valkey.snapshotRetentionDays`). See [Data Retention](https://evtivity.com/docs/configuration/data-retention) for every retention setting.

### WAF

qa and prod run the web application firewall. [docs/security.md](docs/security.md#waf-rules) lists every rule and why it exists. The bus depot WebSocket path (`/vdv463`) skips the country rule only. Stripe webhooks (`/v1/webhooks/payments/stripe`) pass through an IP set that must follow Stripe's published addresses. The Adyen webhook (`/v1/webhooks/payments/adyen`) skips the country rule and has its own rate limit:

```bash
AWS_PROFILE=<name> ./scripts/stripe-webhook-ips.sh prod diff   # also: sync, list
```

### Pause or remove an environment

- **Pause:** set `desiredCount: 0` on every service (with autoscaling, set `autoscaling.min` to 0 as well) and deploy. Compute stops billing and the database pauses when idle.
- **Remove:** `npm run destroy -- --context env=dev --all --profile <name>`. dev deletes all data. qa keeps a final database snapshot. prod keeps a final database snapshot, its buckets, logs, and secrets.

## Documentation

- [Deployment guide](docs/deployment.md): every configuration option, credential rotation, observability, OCPP TLS, demo data, GitHub Actions
- [Observability](docs/observability.md): Grafana, metrics and logs, CloudWatch dashboards, alerts
- [Security](docs/security.md): controls, credentials, network, WAF rules, and tagging
- [Compliance exceptions](docs/compliance-exceptions.md): the few AWS best-practice checks that are not met, and why
- [Cost report](docs/cost-report.md): estimated monthly cost per environment

## Contributing

Run `npm run typecheck && npm run lint && npm test` before opening a pull request. The tests synthesize every environment and check the security controls. Commit messages follow [Conventional Commits](https://www.conventionalcommits.org).

## License

[BSL 1.1](LICENSE.md). The Change License is Apache 2.0, effective four years after each release.
