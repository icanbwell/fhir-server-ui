// The only module that imports @icanbwell/fhir-composition-converter. The compare page depends on this
// app-owned surface, so upgrading or swapping the converter touches one file. Both types below are
// declared here, not re-exported: `convertComposition` returns the converter's result as-is, so the
// compiler fails this file if the converter's report ever stops being assignable to `ConversionReport`.
import { CompositionResourceMapper } from '@icanbwell/fhir-composition-converter';
import type { FhirResource } from '../utils/compositionCompare';

/** A row of a Composition, identified by resource type and row title; never its value. */
export type RowIssue = { resourceType: string; title: string };

/** What the converter skipped or had to guess. Titles and types only, never row values. */
export type ConversionReport = {
    skippedCompositionTypes: string[];
    unmappedResourceTypes: string[];
    unknownRows: RowIssue[];
    unparsedRows: RowIssue[];
    missingRequired: { resourceType: string; field: string }[];
    defaultedRequired: { resourceType: string; field: string }[];
    mergeIssues: { resourceType: string; field: string; rule: string }[];
};

export type ConversionResult = { resources: FhirResource[]; report: ConversionReport };

/**
 * Rebuilds the standalone resources a summary Composition describes.
 * @param composition a summary Composition; its type code selects the converter's domain mapping
 * @returns the rebuilt resources and the converter's report of what was skipped or guessed
 */
export function convertComposition(composition: FhirResource): ConversionResult {
    return new CompositionResourceMapper().mapComposition(composition);
}
