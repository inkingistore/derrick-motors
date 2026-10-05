import type {
  ChargingProviderAdapter,
  ProviderSnapshot,
} from '../types';

/**
 * Kabisa adapter (Rwanda) - NOT YET CONNECTIBLE.
 *
 * Investigation result: Kabisa Electric Ltd. does not publish an OCPI endpoint,
 * a public REST API, a developer portal or a self-service API key. Their
 * consumer app and CPMS are private, and their use of OCPI is bilateral roaming
 * between named partners for charge-data-record billing, not a public data
 * feed. Their charger-to-CPMS protocol is OCPP 1.6, which is a different thing
 * and does not expose station data to us.
 *
 * This adapter therefore does nothing and must never scrape gokabisa.com or
 * copy their frontend. It exists so that the moment Derrick Motors is granted
 * partner access, the work is a credential change plus a mapper rather than a
 * redesign.
 *
 * Authorized routes to request access (from Kabisa's own published details):
 *   - info@gokabisa.com / support@gokabisa.com
 *   - Tel 6420 / +250 793 897 974
 *   - Kabisa EV House, 1 KN 77 St, Kiyovu, Kigali, Rwanda
 *   - Kabisa Electric Ltd., Company ID 120732779
 *   - Partner onboarding: their "Host a Charger" route
 */

export const AUTHORIZATION_REQUIRED =
  'Kabisa integration requires an authorized agreement from Kabisa Electric Ltd. ' +
  'No public OCPI endpoint or developer API is published. Request partner/data ' +
  'access via info@gokabisa.com or +250 793 897 974, then set the OCPI ' +
  'CHARGING_OCPI_* variables. Scraping gokabisa.com is not permitted and is not implemented.';

export const kabisaAdapter: ChargingProviderAdapter = {
  key: 'kabisa',
  displayName: 'Kabisa (pending authorization)',
  kind: 'ocpi',

  accessNote: AUTHORIZATION_REQUIRED,

  capabilities: {
    authorizedApi: false,
    note: 'Contact info@gokabisa.com or +250 793 897 974 to request data/roaming access.',
  },

  isConfigured(): boolean {
    // Never "configured" until Kabisa grants access and an OCPI endpoint exists.
    return false;
  },

  async fetchSnapshot(): Promise<ProviderSnapshot> {
    throw new Error(AUTHORIZATION_REQUIRED);
  },
};
