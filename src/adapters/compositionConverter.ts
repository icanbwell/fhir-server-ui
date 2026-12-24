// The only module that runs the converter. The compare page depends on this app-owned function, so
// upgrading or swapping the converter touches one file.
import {
    CompositionResourceMapper,
    type FhirResource,
    type MappingReport,
} from '@icanbwell/fhir-composition-converter';

export type ConversionResult = { resources: FhirResource[]; report: MappingReport };

/**
 * Rebuilds the standalone resources a summary Composition describes.
 * @param composition a summary Composition; its type code selects the converter's domain mapping
 * @param originals the resources the Composition's sections reference, read with the caller's own token.
 *   The converter overlays the Composition on them and takes their ids.
 * @returns the rebuilt resources and the converter's report of what was skipped or guessed
 */
export function convertComposition(
    composition: FhirResource,
    originals: readonly FhirResource[] = []
): ConversionResult {
    return new CompositionResourceMapper().mapComposition(composition, { originals });
}
