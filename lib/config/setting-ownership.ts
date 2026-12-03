// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { AppSettingValue } from './schema.js';

// Which appSettings keys the settings job writes: deployment settings only, the rule
// of scripts/lib/setting-ownership.mjs in the CSMS (change both together). Every
// other key is a CSMS Settings value. The database is its only home, so the stack
// leaves it out of SETTINGS_JSON and the synth warns about it; from v0.2.0 the
// config refuses it.

const DEPLOYMENT_SETTING_KEYS: ReadonlySet<string> = new Set([
  'notifications.webhookAllowedPrivateHosts',
  'guest.startsPerIpPerHour',
  'guest.declinesPerIpPerHour',
  'system.updateCheckEnabled',
]);

const DEPLOYMENT_SETTING_PREFIXES = ['s3.', 'mobile.'] as const;

/** Settings removed in v0.1.53 because nothing read them: ignored like the dashboard settings. */
export const REMOVED_UNUSED_SETTING_KEYS: ReadonlySet<string> = new Set([
  'system.name',
  'notifications.emailEnabled',
  'ocpp.commandRetryMaxAttempts',
  'ocpp.commandRetryBaseDelayMs',
  'ocpp.commandRetryMaxDelayMs',
]);

export function isDeploymentSetting(key: string): boolean {
  if (key.endsWith('Enc')) return true;
  if (DEPLOYMENT_SETTING_KEYS.has(key)) return true;
  return DEPLOYMENT_SETTING_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** The appSettings the settings job writes. */
export function deploymentAppSettings(
  appSettings: Record<string, AppSettingValue>,
): Record<string, AppSettingValue> {
  return Object.fromEntries(
    Object.entries(appSettings).filter(([key]) => isDeploymentSetting(key)),
  );
}

/** The appSettings keys the CSMS Settings own, sorted: ignored, refused from v0.2.0. */
export function movedAppSettings(appSettings: Record<string, AppSettingValue>): string[] {
  return Object.keys(appSettings)
    .filter((key) => !isDeploymentSetting(key))
    .sort();
}

/** The synth warning for keys the CSMS Settings own. Key names only, never a value. */
export function movedSettingsWarning(keys: readonly string[]): string | null {
  if (keys.length === 0) return null;
  const removed = keys.filter((key) => REMOVED_UNUSED_SETTING_KEYS.has(key));
  const note =
    removed.length === 0
      ? ''
      : ` ${removed.join(', ')} ${removed.length === 1 ? 'was' : 'were'} removed in v0.1.53: nothing read ${removed.length === 1 ? 'it' : 'them'}.`;
  return (
    `Ignored ${String(keys.length)} appSettings set in the config: ${keys.join(', ')}. ` +
    'Set them in the CSMS Settings; the config refuses them from v0.2.0. ' +
    'Values written by earlier deploys stay in the database.' +
    note
  );
}
