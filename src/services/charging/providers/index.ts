import { kabisaAdapter } from './kabisa';
import { ocpiAdapter } from './ocpi';
import { openChargeMapAdapter } from './openchargemap';
import type { ChargingProviderAdapter } from '../types';

/**
 * Provider registry.
 *
 * Adding a network means adding an adapter here and a row in
 * `charging_data_sources`. Nothing else in the app needs to change.
 */
export const CHARGING_PROVIDERS: ChargingProviderAdapter[] = [
  ocpiAdapter,
  openChargeMapAdapter,
  kabisaAdapter,
];

export function getProvider(key: string): ChargingProviderAdapter | undefined {
  return CHARGING_PROVIDERS.find((provider) => provider.key === key);
}

/** Test seams: register and remove throwaway adapters. */
export function __registerProvider(adapter: ChargingProviderAdapter): void {
  const index = CHARGING_PROVIDERS.findIndex((provider) => provider.key === adapter.key);
  if (index >= 0) CHARGING_PROVIDERS[index] = adapter;
  else CHARGING_PROVIDERS.push(adapter);
}

export function __unregisterProvider(key: string): void {
  const index = CHARGING_PROVIDERS.findIndex((provider) => provider.key === key);
  if (index >= 0) CHARGING_PROVIDERS.splice(index, 1);
}

export { kabisaAdapter, ocpiAdapter, openChargeMapAdapter };
