# Scanned patent rendering golden

This directory locks the real page-4 figure regression reported for
`S003_US20040267698A1.pdf`.

## Provenance

- Source PDF: `benchmarks/fixtures/scanned-patent/S003_US20040267698A1.pdf`
- Source SHA-256: `54F3EB3B4D37BFA2567FC7EF3D9524A2DD9DBBE47BF642767C75ED2642BF9031`
- Source page: 4, rendered at 144 DPI (`1229 x 1584` pixels)
- Raw crop: left `0`, top `155`, width `1229`, height `1271`
- Normalization: rotate clockwise 90 degrees to an upright `1271 x 1229` region
- Source-region SHA-256: `EC4BB4BE803FD7F74F5547CD92D1F61F5ACDAC453BADAF4208C5C5B65A3CADE7`
- Approved translated golden SHA-256: `39AE7CB58988D2F920281DC8D44B317DE4500C670435C315911074F20B50DCEC`

## Acceptance contract

`documents-layout-image.test.ts` reconstructs the translated figure from the
real source crop and verifies all of the following:

1. The output stays within the approved pixel-difference budget.
2. Every one of the 17 translated label cells materially replaces its source.
3. Pixels outside those cells remain stable, protecting callout numbers and
   diagram lines from accidental erasure.
4. The normalized output dimensions remain exactly `1271 x 1229`.

Do not regenerate the golden merely to make a test pass. Update it only after
visual review confirms upright orientation, complete source-text coverage,
non-overlapping translated text, and preserved diagram geometry.
