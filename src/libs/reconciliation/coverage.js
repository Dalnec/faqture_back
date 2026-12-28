const SAMPLE_SIZE = 20;

/** Junta lo leído de una fuente: comprobantes que entran a la conciliación y qué no se pudo leer. */
const collectNormalized = (results, { excludedDemo = 0 } = {}) => {
    const documents = results.filter((result) => result.document).map((result) => result.document);
    const rejected = results.filter((result) => result.rejected).map((result) => result.rejected);
    return {
        documents,
        coverage: {
            received: results.length + excludedDemo,
            documents: documents.length,
            excludedDemo,
            rejected: rejected.length,
            rejectedSamples: rejected.slice(0, SAMPLE_SIZE),
        },
    };
};

const mergeCollected = (parts) => {
    const sum = (field) => parts.reduce((total, part) => total + part.coverage[field], 0);
    return {
        documents: parts.flatMap((part) => part.documents),
        coverage: {
            received: sum('received'),
            documents: sum('documents'),
            excludedDemo: sum('excludedDemo'),
            rejected: sum('rejected'),
            rejectedSamples: parts.flatMap((part) => part.coverage.rejectedSamples).slice(0, SAMPLE_SIZE),
        },
    };
};

/**
 * Quita lo que se registró mientras se leía la fuente anterior y que por eso no está en ella: aún no se
 * sabe si falta. Se reconoce por su id, mayor que el último que había al empezar (sin depender de relojes).
 */
const withoutInFlight = (collected, lastId, knownKeys) => {
    const documents = collected.documents.filter(({ key, sourceId }) => Number(sourceId) <= lastId || knownKeys.has(key));
    const duringRun = collected.documents.length - documents.length;
    return { documents, coverage: { ...collected.coverage, documents: documents.length, duringRun } };
};

module.exports = { collectNormalized, mergeCollected, withoutInFlight };
