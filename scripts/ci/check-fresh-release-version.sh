#!/usr/bin/env bash
set -euo pipefail

version="$1"
number='(0|[1-9][0-9]*)'
base_pattern="$number\.$number\.$number"
source_version="$(awk -F '"' '/^version = "/ { print $2; exit }' apps/desktop-gpui/Cargo.toml)"

if [[ "$version" =~ ^($base_pattern)-preview\.([1-9][0-9]*)$ ]]; then
  base_version="${BASH_REMATCH[1]}"
  upstream_tag="$(gh api repos/CapSoftware/Cap/releases/latest --jq .tag_name)"
  if [[ ! "$upstream_tag" =~ ^cap-v$base_pattern$ ]]; then
    echo "::error::Could not identify the latest stable upstream Cap version."
    exit 1
  fi
  latest_version="${upstream_tag#cap-v}"
  IFS=. read -r latest_major latest_minor latest_patch <<< "$latest_version"
  IFS=. read -r base_major base_minor base_patch <<< "$base_version"
  if [[ "$base_version" != "$source_version" ]] ||
    (( base_major < latest_major ||
      (base_major == latest_major && base_minor < latest_minor) ||
      (base_major == latest_major && base_minor == latest_minor && base_patch <= latest_patch) )); then
    echo "::error::The preview must match the desktop source and be newer than upstream $latest_version."
    exit 1
  fi
  exit 0
fi

if [[ ! "$version" =~ ^$base_pattern$ ]]; then
  echo "::error::Use an upstream stable version or a newer source-version preview such as 0.7.0-preview.1."
  exit 1
fi

if [[ "$version" != "$source_version" ]]; then
  echo "::error::The requested version $version does not match the desktop source version $source_version."
  exit 1
fi

tag="cap-v$version"
if ! published_tag="$(gh api "repos/CapSoftware/Cap/releases/tags/$tag" \
  --jq 'select(.draft == false and .prerelease == false and .published_at != null) | .tag_name')" ||
  [[ "$published_tag" != "$tag" ]]; then
  echo "::error::CapSoftware/Cap must publish stable release $tag first."
  exit 1
fi

git fetch --no-tags https://github.com/CapSoftware/Cap.git "refs/tags/$tag"
if ! git merge-base --is-ancestor 'FETCH_HEAD^{commit}' HEAD; then
  echo "::error::The Fresh Cap source does not include upstream release $tag."
  exit 1
fi
