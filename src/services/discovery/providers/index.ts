import type { DiscoverySourceAdapter, SearchCapability } from '../types';
import { PAGE_SOURCES } from './page-sources';
import { partnerFeedAdapter } from './partner-feed';
import { manualScrapeAdapter } from './manual-scrape';

/**
 * Source registry.
 *
 * Adding a source means adding an adapter here and a row in `discovery_sources`.
 * Nothing else in the application changes.
 *
 * Read the `accessNote` on each entry before enabling it — several are
 * registered precisely so an administrator can see *why* they are unavailable,
 * rather than finding a source missing and assuming the integration is broken.
 */
export const DISCOVERY_PROVIDERS: DiscoverySourceAdapter[] = [
  ...PAGE_SOURCES,
  partnerFeedAdapter,
  manualScrapeAdapter,
];

export function getProvider(key: string): DiscoverySourceAdapter | null {
  return DISCOVERY_PROVIDERS.find((p) => p.key === key) ?? null;
}

/** The adapters that can actually run on this deployment. */
export function runnableProviders(): DiscoverySourceAdapter[] {
  return DISCOVERY_PROVIDERS.filter((p) => p.isConfigured());
}

export function providerKeys(): string[] {
  return DISCOVERY_PROVIDERS.map((p) => p.key);
}

/**
 * The search capability of an adapter, with a safe default.
 *
 * An adapter that declares nothing is `none`: a newly added source must opt in
 * to being searchable, so the UI can never label a source "searchable" merely
 * because it exists in the registry.
 */
export function searchCapabilityOf(adapter: DiscoverySourceAdapter): SearchCapability {
  return (
    adapter.search ?? {
      mode: 'none',
      verifiedOn: null,
      verificationNote: 'This source has no search capability declared.',
    }
  );
}

/**
 * Test seams.
 *
 * The charging registry has the same pair, so a route test can drive discovery
 * end to end with a deterministic adapter and no network access at all.
 */
export function __registerProvider(adapter: DiscoverySourceAdapter): void {
  __unregisterProvider(adapter.key);
  DISCOVERY_PROVIDERS.push(adapter);
}

export function __unregisterProvider(key: string): void {
  const index = DISCOVERY_PROVIDERS.findIndex((p) => p.key === key);
  if (index >= 0) DISCOVERY_PROVIDERS.splice(index, 1);
}
