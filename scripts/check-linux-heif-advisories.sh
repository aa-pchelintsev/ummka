#!/bin/sh
set -eu

version=$(jq -er '.version | select(test("^[0-9]+[.][0-9]+[.][0-9]+$"))' vendor/libheif/release.json)
report=$(mktemp)
trap 'rm -f "$report"' EXIT
curl -fsSL --retry 3 --retry-connrefused --max-time 40 --get https://services.nvd.nist.gov/rest/json/cves/2.0 \
    --data-urlencode "cpeName=cpe:2.3:a:struktur:libheif:$version:*:*:*:*:*:*:*" \
    --data-urlencode isVulnerable --output "$report"
# Reject incomplete responses. NVD returns up to 2,000 matches on the first page.
jq -e '.format == "NVD_CVE" and .startIndex == 0 and (.vulnerabilities | type == "array") and .totalResults == (.vulnerabilities | length)' "$report" >/dev/null
echo "Checking NVD advisories for bundled libheif $version"
jq -r '.vulnerabilities[].cve | [.id, ([.metrics[][]?.cvssData.baseScore] | max // "unrated")] | @tsv' "$report"
jq -e 'all(.vulnerabilities[].cve.metrics[][]?; .cvssData.baseScore < 7)' "$report" >/dev/null
