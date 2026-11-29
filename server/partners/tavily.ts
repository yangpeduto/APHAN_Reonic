import type { NormCitation } from '../../src/pipeline/types.ts';
import { getDefaultCitation, type NormTopic } from '../../src/pipeline/risk-radar.ts';
import { getServerConfig } from '../env.ts';

const TOPIC_QUERIES: Record<NormTopic, string> = {
  asbestos: 'TRGS 519 Photovoltaik Wellfaserzement Asbest Dach Überdeckungsverbot',
  meter_cabinet: 'VDE-AR-N 4100 Zählerschrank Umbau Schraubsicherungen SLS Photovoltaik Wärmepumpe',
  hak_tab: 'TAB Niederspannung Hausanschlusskasten Hauptsicherung Photovoltaik Wärmepumpe',
  main_fuse_diversity:
    'VDE-AR-N 4100 § 14a EnWG 35A Hausanschlusskasten Wärmepumpe 11kW Wallbox Dauerbetrieb 63A',
  scaffolding: 'TRBS 2121 Photovoltaik Gerüst Wintergarten Überbauung Absturzsicherung',
  beaver_tail: 'ZVDH Photovoltaik Biberschwanz Doppeldeckung Blechziegel Montageaufwand',
  heat_pump_noise: 'TA Lärm Wärmepumpe Abstand Nachbar 3 Meter R290 Schutzbereich',
  hot_water_tank: 'VDI 4645 Wärmepumpe Trinkwarmwasserspeicher statt Durchlauferhitzer',
  inconsistency: 'Photovoltaik Wärmepumpe Baustellenaufnahme Widerspruch Nachtrag Angebot VOB',
  heritage_protection: '§ 2 EEG Photovoltaik Denkmalschutz Ensembleschutz Genehmigung Auflagen',
  narrow_access: 'VDI 4645 Wärmepumpe Innengerät Einbringung Türbreite Kellertreppe Mindestmaß',
  solar_thermal: 'Photovoltaik bestehende Solarthermie Rückbau oder Einbindung Wärmepumpe',
  existing_pv: 'VDE-AR-N 4105 Balkonkraftwerk Steckersolargerät neue PV Anlage MaStR Anmeldung',
};

const normCache = new Map<NormTopic, NormCitation>();
const normInFlight = new Map<NormTopic, Promise<NormCitation>>();

export async function lookupNormViaTavily(topic: NormTopic): Promise<NormCitation> {
  const cached = normCache.get(topic);
  if (cached) return cached;

  const inflight = normInFlight.get(topic);
  if (inflight) return inflight;

  const cfg = getServerConfig();
  const fallback = getDefaultCitation(topic);
  if (!cfg.tavilyKey) {
    return fallback;
  }

  const promise = (async (): Promise<NormCitation> => {
    try {
      const res = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.tavilyKey}`,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(3200),
        body: JSON.stringify({
          query: TOPIC_QUERIES[topic],
          search_depth: 'basic',
          max_results: 2,
        }),
      });

      if (!res.ok) return fallback;
      const data = (await res.json()) as {
        results?: { title?: string; url?: string; content?: string }[];
      };
      const hit = data.results?.[0];
      if (!hit?.url || !hit?.title) return fallback;

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(hit.url);
      } catch {
        return fallback;
      }
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        return fallback;
      }

      const cleanSnippetText = (s: string) =>
        s
          .replace(/\s+/g, ' ')
          .replace(/^\s*-\s+/, '')
          .replace(/\s+[—–]\s+|—/g, ': ')
          .replace(/\s+-\s+(?=[A-ZÄÖÜa-zäöüß])/g, '; ')
          .trim();

      const live: NormCitation = {
        normCode: fallback.normCode,
        title: cleanSnippetText(hit.title).slice(0, 140),
        url: parsedUrl.toString(),
        snippet: cleanSnippetText(hit.content ?? fallback.snippet).slice(0, 240),
        source: 'tavily-live',
      };
      normCache.set(topic, live);
      return live;
    } catch {
      return fallback;
    } finally {
      normInFlight.delete(topic);
    }
  })();

  normInFlight.set(topic, promise);
  return promise;
}
