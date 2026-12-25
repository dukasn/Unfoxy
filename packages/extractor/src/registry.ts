import type { EngineRegistry, ExtractionEngine } from './types.js';

/** Deterministic registry: engines are checked in registration order. */
export function createEngineRegistry(engines: ExtractionEngine[]): EngineRegistry {
  const ordered = [...engines];

  return {
    list: () => ordered,
    async resolve(pageUrl) {
      for (const engine of ordered) {
        if (engine.availability === 'unavailable') continue;
        if (await engine.supports(pageUrl)) return engine;
      }
      return undefined;
    },
  };
}
