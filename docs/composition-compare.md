# Composition Compare Page

Shows, for one `Composition`, how each resource the converter builds from it lines up with the source resource
it came from. This doc explains how those three are matched, for anyone extending or debugging the page.

Route: `/composition-compare/4_0_0/Composition/:id`

| Concern | File |
|---|---|
| Page (fetch, pairing, verdicts, rendering) | `src/pages/CompositionComparePage.tsx` |
| Matching and diff logic | `src/utils/compositionCompare.ts` |
| Composition-row vs converted-resource cross-check | `src/utils/compositionCrossCheck.ts` |
| Converter (runs in the browser) | `src/adapters/compositionConverter.ts` |

## The three things being matched

| Role | Where it comes from |
|---|---|
| Composition | Fetched from the URL id. |
| Source resources ("originals") | Fetched from the references listed in the Composition's sections. |
| Converted resources | Output of `mapComposition` run on the Composition in the browser. |

Matching is by reference, not by position. The only exceptions are the two fallbacks in step 3.

## Matching steps

### 1. Composition to source resources

`collectSectionReferences` walks `section[].entry[].reference`, including nested sections.

- A reference that is already a plain `Type/id` of a type in the `FETCHABLE_TYPES` allowlist is fetched, up to
  `MAX_ORIGINALS`. The rest are marked "not loaded" rather than fetched. A `Type/id` whose type is not in the
  allowlist is skipped like any other reference.
- Anything else (absolute URL, `/_history/n`, `$everything`, `$export` and similar paths) is skipped and counted in
  a notice. It is never normalized, because normalizing would silently fetch a different resource than the one
  named.
- Contained references (`#id`) are ignored.

### 2. Composition to converted resources

`mapComposition` produces the converted resources and a report of what it skipped or guessed. Nothing is matched
here.

### 3. Converted resource to its source references

`getSourceReferences` reads the link the converter left on each converted resource. The link depends on the type:

| Converted resource | Source link |
|---|---|
| `Observation` | Each `derivedFrom` entry that is also listed in the Composition's sections. Any other `derivedFrom` entry is a real link carried over from the original and is ignored. |
| `MedicationStatement` | None. It reuses the section entry's id, so it pairs with the original that has the same id. Its `derivedFrom` holds unrelated links. |
| Everything else | Each `composition-source-resource` extension (`https://fhir.icanbwell.com/4_0_0/StructureDefinition/composition-source-resource`), one per source. |
| Any type, no source link found | Fallback: the original with the same `Type/id` as the converted resource. |

References are normalized to `Type/id` before lookup, so `Type/id`, `Type/id/_history/v` and absolute URLs ending in
`Type/id` all match.

### 4. Pairing

`pairConvertedWithOriginals` looks each source reference up among the fetched originals.

- One converted resource can pair with several originals. A section that lists several entries builds one merged
  resource that lists them all.
- A source reference with no fetched original is recorded in `unmatchedReferences`.
- Originals that no converted resource claims appear under "produced no converted resource" (the mapper may have
  dropped them). Originals that were never fetched are excluded, because they are not evidence of a dropped entry.

`classifyOriginalUsage` then labels each original `used` (claimed by a resource that has only that source),
`merged` or `not-used` (claimed by none). An original is `merged` when a resource that claims it has several
sources, or has a source reference that was not fetched. Two single-source resources that cite the same original
are both `used`: each is compared against it on its own. A field diff against a merged original is not
meaningful, so such pairs are reported as not compared.

### 5. Pair to Composition sections

`findSectionsForReferences` finds the sections whose `entry[]` lists any of the pair's original or source
references. A merged resource can match more than one section, and one section can feed more than one resource.

Those sections supply the narrative rows shown between the original and the converted resource. `crossCheck`
compares the rows with the converted resource and flags a row the converted resource does not contain as a
converter suspect.

## What each card shows

Cards are sorted with problems first (converter suspects or differences), then not-compared, then converted-only,
then clean matches last. Every card starts collapsed. Its details mount only when opened, so a large Composition does not render
hundreds of JSON trees at once.

Expected differences (new id, source link) are hidden unless "Show expected differences" is switched on.
